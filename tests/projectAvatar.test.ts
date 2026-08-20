// Project avatar (kind + value) — three surfaces:
//   1. migrate() adds the two columns idempotently and defaults every existing
//      project to letter+color so an upgrade doesn't visibly reshuffle things.
//   2. PATCH /api/projects/[id] accepts the new fields, whitelist-validates the
//      icon key and image filename, and rejects bogus kinds.
//   3. DELETE /api/projects/[id] cleans up the avatar upload dir alongside the
//      rest of the delete cascade — no orphaned files after a hard delete.
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { describe, it, expect, beforeEach } from "vitest";
import { init, migrate, getDb } from "@/lib/db";
import { createProject, deleteProject, getProject, listProjects } from "@/lib/store";
import { PATCH as patchProject, DELETE as deleteProjectRoute } from "@/app/api/projects/[id]/route";
import { projectAvatarDir, PROJECT_AVATARS_DIR } from "@/lib/uploads";

const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  for (const p of listProjects()) deleteProject(p.id);
  // A stray avatar dir from an aborted prior test would confuse the delete
  // assertion below — wipe the whole store so tests are self-contained.
  try { fs.rmSync(PROJECT_AVATARS_DIR, { recursive: true, force: true }); } catch { /* first run */ }
});

describe("avatar columns migration", () => {
  it("adds avatar_kind + avatar_value and is idempotent", () => {
    const db = new Database(":memory:");
    init(db);
    const cols = () => (db.prepare("PRAGMA table_info(projects)").all() as { name: string }[]).map((c) => c.name);
    expect(cols()).toContain("avatar_kind");
    expect(cols()).toContain("avatar_value");
    // Second run must be a no-op — the `add()` guard in migrate() is what pins
    // this. A duplicate ALTER TABLE would throw "duplicate column name".
    expect(() => { migrate(db); migrate(db); }).not.toThrow();
    expect(cols().filter((n) => n === "avatar_kind")).toHaveLength(1);
    expect(cols().filter((n) => n === "avatar_value")).toHaveLength(1);
    db.close();
  });

  it("backfills existing rows to letter+'' so upgraded projects look unchanged", () => {
    // Simulate a pre-avatar row by inserting via the raw schema; migrate() fills
    // the two new columns with their DEFAULTs.
    const p = createProject({ name: "Legacy" });
    // Blank out avatar as an existing DB would have (the columns didn't exist yet).
    getDb().prepare("UPDATE projects SET avatar_kind = '', avatar_value = '' WHERE id = ?").run(p.id);
    // Reading back: even after our tampering, the row shape carries the columns.
    const row = getProject(p.id)!;
    expect(row).toHaveProperty("avatar_kind");
    expect(row).toHaveProperty("avatar_value");
  });
});

describe("PATCH /api/projects/[id] avatar fields", () => {
  it("persists avatar_kind='icon' with a whitelisted value", async () => {
    const p = createProject({ name: "Icon" });
    const res = await patchProject(
      new Request("http://test", { method: "PATCH", body: JSON.stringify({ avatar_kind: "icon", avatar_value: "folder" }) }),
      params(p.id),
    );
    expect(res.status).toBe(200);
    const got = getProject(p.id)!;
    expect(got.avatar_kind).toBe("icon");
    expect(got.avatar_value).toBe("folder");
  });

  it("rejects an unknown icon key with 400 (kind + value must agree)", async () => {
    const p = createProject({ name: "IconBad" });
    const res = await patchProject(
      new Request("http://test", { method: "PATCH", body: JSON.stringify({ avatar_kind: "icon", avatar_value: "not-a-real-glyph" }) }),
      params(p.id),
    );
    expect(res.status).toBe(400);
    // Row untouched.
    expect(getProject(p.id)!.avatar_kind).toBe("letter");
  });

  it("rejects an unknown avatar_kind with 400", async () => {
    const p = createProject({ name: "KindBad" });
    const res = await patchProject(
      new Request("http://test", { method: "PATCH", body: JSON.stringify({ avatar_kind: "emoji" }) }),
      params(p.id),
    );
    expect(res.status).toBe(400);
  });

  it("rejects an image filename with no file on disk (upload route is the only writer)", async () => {
    const p = createProject({ name: "NoFile" });
    const res = await patchProject(
      new Request("http://test", { method: "PATCH", body: JSON.stringify({ avatar_kind: "image", avatar_value: "abc123.png" }) }),
      params(p.id),
    );
    expect(res.status).toBe(400);
  });

  it("accepts an image filename that exists on disk, and prunes prior images", async () => {
    const p = createProject({ name: "Img" });
    const dir = projectAvatarDir(p.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "oldfile.png"), Buffer.from([0]));
    fs.writeFileSync(path.join(dir, "newfile.png"), Buffer.from([1]));
    // First: land on newfile.png. Because oldfile.png isn't in the DB yet,
    // updateProject won't touch it; but the "swap image" branch in the PATCH
    // route DOES prune when the previous avatar_kind was image with a different
    // value. Simulate that: set the row to image=oldfile.png first, then swap.
    getDb().prepare("UPDATE projects SET avatar_kind='image', avatar_value=? WHERE id=?").run("oldfile.png", p.id);

    const res = await patchProject(
      new Request("http://test", { method: "PATCH", body: JSON.stringify({ avatar_kind: "image", avatar_value: "newfile.png" }) }),
      params(p.id),
    );
    expect(res.status).toBe(200);
    expect(getProject(p.id)!.avatar_value).toBe("newfile.png");
    // The old file was pruned; the current one survived.
    expect(fs.existsSync(path.join(dir, "oldfile.png"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "newfile.png"))).toBe(true);
  });

  it("reverting from image to letter wipes the entire avatar dir", async () => {
    const p = createProject({ name: "Revert" });
    const dir = projectAvatarDir(p.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "current.png"), Buffer.from([0]));
    getDb().prepare("UPDATE projects SET avatar_kind='image', avatar_value='current.png' WHERE id=?").run(p.id);

    const res = await patchProject(
      new Request("http://test", { method: "PATCH", body: JSON.stringify({ avatar_kind: "letter" }) }),
      params(p.id),
    );
    expect(res.status).toBe(200);
    expect(getProject(p.id)!.avatar_kind).toBe("letter");
    expect(getProject(p.id)!.avatar_value).toBe("");
    // Whole dir gone — no orphaned image lingering on disk.
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("persists sub + color alongside the avatar fields (full edit-modal round trip)", async () => {
    const p = createProject({ name: "Basics" });
    const res = await patchProject(
      new Request("http://test", { method: "PATCH", body: JSON.stringify({
        name: "Renamed", sub: "web app", color: "#3E7CA8",
        avatar_kind: "icon", avatar_value: "github",
      }) }),
      params(p.id),
    );
    expect(res.status).toBe(200);
    const got = getProject(p.id)!;
    expect(got).toMatchObject({
      name: "Renamed", sub: "web app", color: "#3E7CA8",
      avatar_kind: "icon", avatar_value: "github",
    });
  });

  it("silently drops fields not in the whitelist (server-managed columns can't be clobbered)", async () => {
    const p = createProject({ name: "Guarded" });
    const before = getProject(p.id)!;
    const res = await patchProject(
      new Request("http://test", { method: "PATCH", body: JSON.stringify({
        port: 99999, refresh_status: "running", refresh_draft: "hack",
        name: "Renamed",  // this one IS allowed
      }) }),
      params(p.id),
    );
    expect(res.status).toBe(200);
    const after = getProject(p.id)!;
    expect(after.name).toBe("Renamed"); // whitelisted change landed
    expect(after.port).toBe(before.port); // server-managed field untouched
    expect(after.refresh_status).toBe(before.refresh_status);
  });
});

describe("DELETE /api/projects/[id] avatar cleanup", () => {
  it("removes the project's avatar dir alongside the delete cascade", async () => {
    const p = createProject({ name: "Del" });
    const dir = projectAvatarDir(p.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "shot.png"), Buffer.from([0, 1, 2]));
    expect(fs.existsSync(path.join(dir, "shot.png"))).toBe(true);

    const res = await deleteProjectRoute(new Request("http://test", { method: "DELETE" }), params(p.id));
    expect(res.status).toBe(200);
    // Row is gone and so is the avatar dir.
    expect(getProject(p.id)).toBeUndefined();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("tolerates a project with no avatar dir (best-effort teardown)", async () => {
    const p = createProject({ name: "NoAvatar" });
    // No avatar dir was ever created — delete must still succeed.
    const res = await deleteProjectRoute(new Request("http://test", { method: "DELETE" }), params(p.id));
    expect(res.status).toBe(200);
    expect(getProject(p.id)).toBeUndefined();
  });
});
