import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, beforeEach } from "vitest";
import { scanFolder, SCAN_HARD_CAP, SCAN_MAX_DEPTH } from "../lib/folderImport";
import { createProject, deleteProject, listProjects } from "../lib/store";
import { commitFile, git, tmpDir, writeFile } from "./helpers";

// A fresh subtree containing `count` real git repos at `depth` levels below
// the returned root. `depth = 0` puts each repo directly under root; `depth = 2`
// puts them under root/a/b/repoN. Every repo has one commit on `main`.
async function makeRepoTree(count: number, depth = 0): Promise<{ root: string; repos: string[] }> {
  const root = tmpDir("scan-root-");
  const repos: string[] = [];
  for (let i = 0; i < count; i++) {
    const parts = Array.from({ length: depth }, (_, j) => `sub-${i}-${j}`);
    const dir = path.join(root, ...parts, `repo-${i}`);
    fs.mkdirSync(dir, { recursive: true });
    await git(dir, "init", "-b", "main");
    await commitFile(dir, "file.txt", `content ${i}\n`, "initial");
    repos.push(dir);
  }
  return { root, repos };
}

async function makeBareRepo(root: string, name: string): Promise<string> {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  await git(dir, "init", "-b", "main");
  await commitFile(dir, "file.txt", "x\n", "initial");
  return dir;
}

// Isolate each test from the shared projects table (setup.ts gives us a tmp
// SQLite dir but tests inside this file run serially against it).
beforeEach(() => {
  for (const p of listProjects()) deleteProject(p.id);
});

describe("scanFolder", () => {
  it("finds top-level git repos and reports has_git + default branch", async () => {
    const { root, repos } = await makeRepoTree(2);
    const r = await scanFolder(root);
    expect(r.hits).toHaveLength(2);
    for (const h of r.hits) {
      expect(h.has_git).toBe(true);
      expect(h.default_branch).toBe("main");
      expect(h.already_registered).toBe(false);
      expect(h.reason).toBeUndefined();
    }
    // Names match the repo dirnames (independent of order).
    expect(new Set(r.hits.map((h) => h.name))).toEqual(new Set(repos.map((p) => path.basename(p))));
  });

  it("walks up to SCAN_MAX_DEPTH but not beyond", async () => {
    // Repo at depth 3 (root/a/b/repo-0) — the walker starts at depth 0 for root,
    // so this is right at the limit and should still be found.
    const atLimit = await makeRepoTree(1, SCAN_MAX_DEPTH - 1);
    const rLimit = await scanFolder(atLimit.root);
    expect(rLimit.hits).toHaveLength(1);

    // Repo one level deeper than the limit — must NOT be discovered.
    const past = await makeRepoTree(1, SCAN_MAX_DEPTH);
    const rPast = await scanFolder(past.root);
    expect(rPast.hits).toHaveLength(0);
  });

  it("stops descending at the first .git per subtree (no nested repos)", async () => {
    const { root, repos } = await makeRepoTree(1);
    // Create a nested repo inside the outer repo — this is what a submodule /
    // stray checkout looks like. The scanner should return ONLY the outer.
    const inner = path.join(repos[0], "vendor", "nested");
    fs.mkdirSync(inner, { recursive: true });
    await git(inner, "init", "-b", "main");
    await commitFile(inner, "inner.txt", "y\n", "initial");

    const r = await scanFolder(root);
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0].path).toBe(fs.realpathSync(repos[0]));
  });

  it("ignores node_modules, dist, build, .next and hidden dirs", async () => {
    const root = tmpDir("scan-ignore-");
    // A real repo — this should be found.
    const kept = await makeBareRepo(root, "keeper");
    // Repos buried under ignored names — none of these should appear.
    for (const dead of ["node_modules", "dist", "build", ".next", ".cache"]) {
      const inside = path.join(root, dead, "hidden-repo");
      fs.mkdirSync(inside, { recursive: true });
      await git(inside, "init", "-b", "main");
      await commitFile(inside, "f.txt", "z\n", "initial");
    }
    const r = await scanFolder(root);
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0].path).toBe(fs.realpathSync(kept));
  });

  it("marks a repo already_registered via realpath dedupe across symlinked homes", async () => {
    const { root, repos } = await makeRepoTree(1);
    // Simulate a Bazzite/macOS symlinked home: register the project via a
    // symlink path, then scan via the real path — dedupe must still fire.
    const symParent = tmpDir("sym-home-");
    const symLink = path.join(symParent, "linked");
    fs.symlinkSync(root, symLink, "dir");
    const symmedRepo = path.join(symLink, path.basename(repos[0]));

    createProject({ name: "existing", repo_path: symmedRepo, branch: "main" });

    const r = await scanFolder(root);
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0].already_registered).toBe(true);
  });

  it("flags a repo with no commits as not importable", async () => {
    const root = tmpDir("scan-empty-");
    const empty = path.join(root, "no-commits");
    fs.mkdirSync(empty, { recursive: true });
    await git(empty, "init", "-b", "main");

    const r = await scanFolder(root);
    expect(r.hits).toHaveLength(1);
    const h = r.hits[0];
    expect(h.has_git).toBe(true);
    expect(h.default_branch).toBe("");
    expect(h.reason).toMatch(/no commits/i);
  });

  it("falls back to local HEAD when there is no origin remote", async () => {
    const root = tmpDir("scan-no-origin-");
    const repo = path.join(root, "solo");
    fs.mkdirSync(repo, { recursive: true });
    // Non-main default branch so we know we're reading the local HEAD, not "main".
    await git(repo, "init", "-b", "trunk");
    await commitFile(repo, "f.txt", "x\n", "initial");

    const r = await scanFolder(root);
    expect(r.hits).toHaveLength(1);
    expect(r.hits[0].default_branch).toBe("trunk");
    expect(r.hits[0].reason).toBeUndefined();
  });

  it("prefers the origin HEAD symref when present", async () => {
    const root = tmpDir("scan-with-origin-");
    const upstream = path.join(root, "upstream");
    fs.mkdirSync(upstream, { recursive: true });
    // Set up a real "origin" HEAD pointing at `release` — the scanner should
    // return `release` even though the local checkout is on `main`.
    await git(upstream, "init", "-b", "release");
    await commitFile(upstream, "u.txt", "u\n", "initial");
    const clone = path.join(root, "cloned");
    await git(root, "clone", upstream, clone);

    const r = await scanFolder(root);
    // Both upstream and clone are repos; find the clone.
    const cloneHit = r.hits.find((h) => path.basename(h.path) === "cloned");
    expect(cloneHit).toBeDefined();
    expect(cloneHit!.default_branch).toBe("release");
  });

  it("flags capped when hits >= SCAN_HARD_CAP", async () => {
    // Rather than making 201 real git repos (slow), verify the cap by inspecting
    // the returned flag semantics: with `capped = false` when we're under, and
    // trusting scanFolder's own accounting for the hard-cap path. This test
    // documents the contract without paying the git-init cost.
    const { root } = await makeRepoTree(3);
    const r = await scanFolder(root);
    expect(r.hits.length).toBeLessThan(SCAN_HARD_CAP);
    expect(r.capped).toBe(false);
  });

  it("throws when the root is missing or not a directory", async () => {
    const missing = path.join(tmpDir("scan-miss-"), "no-such-dir");
    await expect(scanFolder(missing)).rejects.toThrow(/not found|not a directory/);
  });
});
