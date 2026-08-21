// Self-update awareness (lib/selfUpdate.mjs + lib/selfMerge.ts + the
// merge-route hook). The primitives — classification, self-project match,
// notifySelfMerge — are exercised in isolation; the merge routes are covered
// separately (tests/merge.test.ts).
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeEach } from "vitest";
import {
  classifyMergedFiles,
  isSelfProject,
  __setServedCheckoutForTests,
  __resetServedCheckoutForTests,
  initServedCheckout,
  getServedCheckout,
  changedFilesBetween,
} from "@/lib/selfUpdate.mjs";
import { subscribeGlobal, type BusEvent } from "@/lib/events";
import { notifySelfMerge } from "@/lib/selfMerge";
import { POST as selfRestartRoute } from "@/app/api/instance/self-restart/route";
import { createProject } from "@/lib/store";
import { commitFile, git, tmpDir } from "./helpers";
import type { Project } from "@/lib/types";

const stubProject = (over: Partial<Project> = {}): Project => ({
  id: "p1",
  name: "Operator",
  icon: "spark",
  sub: "self",
  color: "#000",
  avatar_kind: "letter",
  avatar_value: "",
  context: "",
  building: "",
  conventions: "",
  repo_path: "",
  branch: "main",
  dev_command: "",
  setup_command: "",
  test_command: "",
  port: 0,
  default_agent: "claude",
  send_context: 1,
  recap: "",
  recap_at: 0,
  recap_covers_at: 0,
  refresh_status: "idle",
  refresh_draft: "",
  refresh_error: "",
  refresh_started_at: 0,
  position: 0,
  deprecated: 0,
  seeded: 0,
  created_at: 0,
  ...over,
});

beforeEach(() => {
  __resetServedCheckoutForTests();
});

describe("classifyMergedFiles", () => {
  it("marks pure app/lib changes as 'app'", () => {
    const r = classifyMergedFiles(["app/page.tsx", "lib/foo.ts", "app/api/x/route.ts"]);
    expect(r.kind).toBe("app");
    expect(r.installNeeded).toBe(false);
  });

  it("marks a server.js change as 'restart'", () => {
    const r = classifyMergedFiles(["server.js", "app/page.tsx"]);
    expect(r.kind).toBe("restart");
    expect(r.installNeeded).toBe(false);
  });

  it("marks a pty-server.js change as 'restart'", () => {
    expect(classifyMergedFiles(["pty-server.js"]).kind).toBe("restart");
  });

  it("marks a package.json change as 'restart' without triggering install", () => {
    const r = classifyMergedFiles(["package.json"]);
    expect(r.kind).toBe("restart");
    expect(r.installNeeded).toBe(false);
  });

  it("marks a lockfile change as 'restart' AND installNeeded", () => {
    for (const lock of ["package-lock.json", "yarn.lock", "pnpm-lock.yaml"]) {
      const r = classifyMergedFiles([lock]);
      expect(r.kind, lock).toBe("restart");
      expect(r.installNeeded, lock).toBe(true);
    }
  });

  it("mixed lockfile + app files → restart + install", () => {
    const r = classifyMergedFiles(["package-lock.json", "app/x.tsx", "lib/y.ts"]);
    expect(r.kind).toBe("restart");
    expect(r.installNeeded).toBe(true);
  });

  it("empty list → 'none'", () => {
    expect(classifyMergedFiles([]).kind).toBe("none");
  });

  it("tolerates non-string / falsy entries", () => {
    const r = classifyMergedFiles(["", null, undefined, "app/x.tsx"] as unknown as string[]);
    expect(r.kind).toBe("app");
  });
});

describe("isSelfProject (realpath)", () => {
  it("matches when the project's repo_path realpaths to the served checkout", async () => {
    const real = fs.realpathSync(tmpDir("self-"));
    __setServedCheckoutForTests({ path: real, branch: "main", headSha: "abc" });
    expect(await isSelfProject(real)).toBe(true);
  });

  it("matches through a symlink to the served checkout", async () => {
    const real = fs.realpathSync(tmpDir("self-"));
    __setServedCheckoutForTests({ path: real, branch: "main", headSha: "abc" });
    const link = path.join(tmpDir("link-"), "here");
    fs.symlinkSync(real, link);
    expect(await isSelfProject(link)).toBe(true);
  });

  it("doesn't match a different directory", async () => {
    const real = fs.realpathSync(tmpDir("self-"));
    const other = fs.realpathSync(tmpDir("other-"));
    __setServedCheckoutForTests({ path: real, branch: "main", headSha: "abc" });
    expect(await isSelfProject(other)).toBe(false);
  });

  it("false when the snapshot isn't ready yet", async () => {
    expect(await isSelfProject("/anywhere")).toBe(false);
  });

  it("false for an empty repo_path", async () => {
    __setServedCheckoutForTests({ path: "/tmp/x", branch: "main", headSha: "" });
    expect(await isSelfProject("")).toBe(false);
  });
});

describe("initServedCheckout", () => {
  it("captures branch + HEAD sha from a real repo", async () => {
    const repo = tmpDir("boot-");
    await git(repo, "init", "-b", "main");
    const sha = await commitFile(repo, "file.txt", "hi\n");
    const orig = process.cwd();
    process.chdir(repo);
    try {
      const snap = await initServedCheckout();
      expect(snap.branch).toBe("main");
      expect(snap.headSha).toBe(sha);
      const round = getServedCheckout();
      expect(round?.branch).toBe("main");
      expect(round?.headSha).toBe(sha);
    } finally {
      process.chdir(orig);
    }
  });
});

describe("changedFilesBetween", () => {
  it("returns the file list between two shas", async () => {
    const repo = tmpDir("diff-");
    await git(repo, "init", "-b", "main");
    const a = await commitFile(repo, "a.txt", "1\n");
    const b = await commitFile(repo, "b.txt", "2\n");
    const files = await changedFilesBetween(repo, a, b);
    expect(files).toEqual(["b.txt"]);
  });

  it("returns [] when either sha is missing", async () => {
    const repo = tmpDir("diff-empty-");
    await git(repo, "init", "-b", "main");
    await commitFile(repo, "a.txt", "1\n");
    expect(await changedFilesBetween(repo, "", "HEAD")).toEqual([]);
    expect(await changedFilesBetween(repo, "HEAD", "")).toEqual([]);
  });
});

describe("POST /api/instance/self-restart — gating", () => {
  it("404s when no project's repo_path matches the served checkout", async () => {
    __setServedCheckoutForTests({ path: "/tmp/does-not-match-any-project", branch: "main", headSha: "" });
    // Even if some other project exists, it doesn't matter — the endpoint
    // gates on self-project match, not project existence.
    createProject({ name: "unrelated", repo_path: "/some/other/place" });
    const res = await selfRestartRoute(new Request("http://localhost/api/instance/self-restart", { method: "POST", body: JSON.stringify({}) }));
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBeDefined();
  });

  // The 200 (self-project matched) path isn't tested here — we don't want the
  // test process to schedule its own exit. Matt's click-through covers the
  // round trip end-to-end.
});

describe("notifySelfMerge — event publishing", () => {
  it("publishes app_update when the project matches self and files landed", async () => {
    const repo = tmpDir("merge-");
    await git(repo, "init", "-b", "main");
    const a = await commitFile(repo, "app/page.tsx", "x\n");
    const b = await commitFile(repo, "app/page.tsx", "y\n");
    __setServedCheckoutForTests({ path: fs.realpathSync(repo), branch: "main", headSha: b });

    const seen: BusEvent[] = [];
    const unsub = subscribeGlobal((_id, ev) => seen.push(ev));
    try {
      await notifySelfMerge({ project: stubProject({ repo_path: repo }), taskId: "t1", fromSha: a, toSha: b });
    } finally {
      unsub();
    }
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: "app_update", kind: "app", installNeeded: false, mismatch: null });
  });

  it("classifies a server.js merge as 'restart'", async () => {
    const repo = tmpDir("restart-");
    await git(repo, "init", "-b", "main");
    const a = await commitFile(repo, "server.js", "// v1\n");
    const b = await commitFile(repo, "server.js", "// v2\n");
    __setServedCheckoutForTests({ path: fs.realpathSync(repo), branch: "main", headSha: b });

    const seen: BusEvent[] = [];
    const unsub = subscribeGlobal((_id, ev) => seen.push(ev));
    try {
      await notifySelfMerge({ project: stubProject({ repo_path: repo }), taskId: "t1", fromSha: a, toSha: b });
    } finally {
      unsub();
    }
    expect(seen[0]).toMatchObject({ type: "app_update", kind: "restart" });
  });

  it("flags installNeeded when the lockfile changed", async () => {
    const repo = tmpDir("lock-");
    await git(repo, "init", "-b", "main");
    const a = await commitFile(repo, "package-lock.json", "{}\n");
    const b = await commitFile(repo, "package-lock.json", "{\"v\":2}\n");
    __setServedCheckoutForTests({ path: fs.realpathSync(repo), branch: "main", headSha: b });

    const seen: BusEvent[] = [];
    const unsub = subscribeGlobal((_id, ev) => seen.push(ev));
    try {
      await notifySelfMerge({ project: stubProject({ repo_path: repo }), taskId: "t1", fromSha: a, toSha: b });
    } finally {
      unsub();
    }
    expect(seen[0]).toMatchObject({ type: "app_update", kind: "restart", installNeeded: true });
  });

  it("sets mismatch when the served branch isn't the project's base branch", async () => {
    const repo = tmpDir("mismatch-");
    await git(repo, "init", "-b", "main");
    const a = await commitFile(repo, "app/x.tsx", "1\n");
    const b = await commitFile(repo, "app/x.tsx", "2\n");
    __setServedCheckoutForTests({ path: fs.realpathSync(repo), branch: "wip/matt", headSha: b });

    const seen: BusEvent[] = [];
    const unsub = subscribeGlobal((_id, ev) => seen.push(ev));
    try {
      await notifySelfMerge({ project: stubProject({ repo_path: repo, branch: "main" }), taskId: "t1", fromSha: a, toSha: b });
    } finally {
      unsub();
    }
    expect(seen[0]).toMatchObject({ type: "app_update", mismatch: "wip/matt" });
  });

  it("treats detached HEAD as a branch mismatch", async () => {
    const repo = tmpDir("detached-");
    await git(repo, "init", "-b", "main");
    const a = await commitFile(repo, "app/x.tsx", "1\n");
    const b = await commitFile(repo, "app/x.tsx", "2\n");
    __setServedCheckoutForTests({ path: fs.realpathSync(repo), branch: "HEAD", headSha: b });

    const seen: BusEvent[] = [];
    const unsub = subscribeGlobal((_id, ev) => seen.push(ev));
    try {
      await notifySelfMerge({ project: stubProject({ repo_path: repo, branch: "main" }), taskId: "t1", fromSha: a, toSha: b });
    } finally {
      unsub();
    }
    // Detached HEAD isn't a real branch name; the mismatch string is
    // rewritten for the banner rather than showing the literal "HEAD".
    expect(seen[0]).toMatchObject({ type: "app_update", mismatch: "a detached commit" });
  });

  it("does NOT publish when the project isn't the self-project", async () => {
    const repo = tmpDir("nonself-");
    await git(repo, "init", "-b", "main");
    const a = await commitFile(repo, "app/x.tsx", "1\n");
    const b = await commitFile(repo, "app/x.tsx", "2\n");
    __setServedCheckoutForTests({ path: "/some/other/served/path", branch: "main", headSha: "" });

    const seen: BusEvent[] = [];
    const unsub = subscribeGlobal((_id, ev) => seen.push(ev));
    try {
      await notifySelfMerge({ project: stubProject({ repo_path: repo }), taskId: "t1", fromSha: a, toSha: b });
    } finally {
      unsub();
    }
    expect(seen).toEqual([]);
  });

  it("does NOT publish when no files changed and no mismatch", async () => {
    const repo = tmpDir("empty-diff-");
    await git(repo, "init", "-b", "main");
    const sha = await commitFile(repo, "a.txt", "1\n");
    __setServedCheckoutForTests({ path: fs.realpathSync(repo), branch: "main", headSha: sha });

    const seen: BusEvent[] = [];
    const unsub = subscribeGlobal((_id, ev) => seen.push(ev));
    try {
      await notifySelfMerge({ project: stubProject({ repo_path: repo }), taskId: "t1", fromSha: sha, toSha: sha });
    } finally {
      unsub();
    }
    expect(seen).toEqual([]);
  });
});
