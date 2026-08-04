import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import path from "node:path";
import { deleteProject, listProjects, getProject } from "@/lib/store";
import { POST as bulkPOST } from "@/app/api/projects/bulk/route";
import { POST as scanPOST } from "@/app/api/projects/scan/route";
import { commitFile, git, tmpDir } from "./helpers";

function post(handler: (req: NextRequest) => Promise<Response>, url: string, body: unknown) {
  return handler(
    new NextRequest(`http://127.0.0.1:3000${url}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

// Both endpoints check resolveFeatures() at request time, so we can flip the
// env var per test — the flag is invisible with it off and enabled with it on.
beforeEach(() => {
  for (const p of listProjects()) deleteProject(p.id);
  delete process.env.ORCH_FEATURE_FOLDER_IMPORT;
});
afterEach(() => {
  delete process.env.ORCH_FEATURE_FOLDER_IMPORT;
});

describe("POST /api/projects/bulk", () => {
  it("returns 404 when the flag is off (feature invisible)", async () => {
    const res = await post(bulkPOST, "/api/projects/bulk", { projects: [{ path: "/tmp/whatever" }] });
    expect(res.status).toBe(404);
    expect(listProjects()).toHaveLength(0);
  });

  it("creates a project per row when everything is valid", async () => {
    process.env.ORCH_FEATURE_FOLDER_IMPORT = "1";
    const repoA = tmpDir("bulk-a-");
    const repoB = tmpDir("bulk-b-");
    for (const r of [repoA, repoB]) {
      await git(r, "init", "-b", "main");
      await commitFile(r, "f.txt", "x\n", "initial");
    }
    const res = await post(bulkPOST, "/api/projects/bulk", {
      projects: [
        { path: repoA, branch: "main", name: path.basename(repoA) },
        { path: repoB, branch: "main", name: path.basename(repoB) },
      ],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: { path: string; ok: boolean; project_id?: string; error?: string }[]; created: number; attempted: number };
    expect(body.attempted).toBe(2);
    expect(body.created).toBe(2);
    expect(body.results.every((r) => r.ok)).toBe(true);
    for (const r of body.results) {
      expect(r.project_id).toBeTruthy();
      const p = getProject(r.project_id!)!;
      expect(p.repo_path).toBe(r.path);
      expect(p.branch).toBe("main");
    }
    expect(listProjects()).toHaveLength(2);
  });

  it("returns per-row success/failure and a failed row does not abort the rest", async () => {
    process.env.ORCH_FEATURE_FOLDER_IMPORT = "1";
    const good = tmpDir("bulk-good-");
    await git(good, "init", "-b", "main");
    await commitFile(good, "f.txt", "x\n", "initial");

    const res = await post(bulkPOST, "/api/projects/bulk", {
      projects: [
        { path: "" },                                        // missing path → row error
        { path: good, branch: "main", name: "good" },        // succeeds
        { path: good, branch: "main", name: "good-again" },  // succeeds (dupe allowed by store)
      ],
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { results: { path: string; ok: boolean; error?: string }[]; created: number; attempted: number };
    expect(body.attempted).toBe(3);
    // Two OK + one failed row — the empty-path failure must not abort the rest.
    expect(body.results[0].ok).toBe(false);
    expect(body.results[0].error).toMatch(/path required/);
    expect(body.results[1].ok).toBe(true);
    expect(body.results[2].ok).toBe(true);
    expect(body.created).toBe(2);
    expect(listProjects()).toHaveLength(2);
  });

  it("rejects empty or non-array `projects` with 400", async () => {
    process.env.ORCH_FEATURE_FOLDER_IMPORT = "1";
    const empty = await post(bulkPOST, "/api/projects/bulk", { projects: [] });
    expect(empty.status).toBe(400);
    const bad = await post(bulkPOST, "/api/projects/bulk", { projects: "nope" });
    expect(bad.status).toBe(400);
  });
});

describe("POST /api/projects/scan", () => {
  it("returns 404 when the flag is off", async () => {
    const res = await post(scanPOST, "/api/projects/scan", { root: "/tmp" });
    expect(res.status).toBe(404);
  });

  it("returns the scan result when the flag is on", async () => {
    process.env.ORCH_FEATURE_FOLDER_IMPORT = "1";
    const root = tmpDir("scan-http-");
    const repo = path.join(root, "one");
    await import("node:fs").then((fs) => fs.mkdirSync(repo, { recursive: true }));
    await git(repo, "init", "-b", "main");
    await commitFile(repo, "f.txt", "x\n", "initial");

    const res = await post(scanPOST, "/api/projects/scan", { root });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { hits: { path: string; name: string; default_branch: string; already_registered: boolean }[]; capped: boolean };
    expect(body.hits).toHaveLength(1);
    expect(body.hits[0].name).toBe("one");
    expect(body.hits[0].default_branch).toBe("main");
    expect(body.capped).toBe(false);
  });
});
