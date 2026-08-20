import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AUTO_PRUNE_DEFAULT_DAYS,
  computeAutoPruneList,
  getAutoPruneConfig,
  runAutoPrune,
  sweepAutoPrune,
} from "@/lib/autoPrune";
import { branchForTask, ensureWorktree } from "@/lib/git";
import {
  clearTaskWorktreePath,
  createProject,
  createTask,
  getTask,
  setSetting,
  setTaskStatus,
  updateTask,
} from "@/lib/store";
import { commitFile, git, makeRepo, uid, writeFile } from "./helpers";
import { getDb } from "@/lib/db";
import { claimTurn, unregisterTurn } from "@/lib/abort";

const DAY = 86_400_000;

// Backdate every activity source projectLastActivity() looks at, so a project's
// eligibility can be tested without waiting real time. Anything the store might
// touch on our behalf gets pushed the same amount.
function agedProject(projectId: string, days: number) {
  const ts = Date.now() - days * DAY;
  const db = getDb();
  db.prepare("UPDATE tasks SET updated_at = ? WHERE project_id = ?").run(ts, projectId);
  db.prepare("UPDATE messages SET created_at = ? WHERE task_id IN (SELECT id FROM tasks WHERE project_id = ?)").run(ts, projectId);
  db.prepare("UPDATE sessions SET started_at = ?, ended_at = ? WHERE project_id = ?").run(ts, ts, projectId);
}

async function makeProjectWithTask(opts: { agent?: string } = {}) {
  const repo = await makeRepo();
  const project = createProject({ name: `p-${uid()}`, repo_path: repo });
  const task = createTask({ project_id: project.id, title: `t-${uid()}`, description: "d", agent: opts.agent });
  const wt = await ensureWorktree(repo, task.id);
  if (!wt) throw new Error("ensureWorktree returned null");
  updateTask(task.id, { worktree_path: wt.path, work_branch: wt.branch, base_sha: wt.baseSha, started: 1 });
  return { repo, project, task, wt };
}

// A fully clean tabletop each test: the settings and rows tests write live in
// the shared per-run DB (isolated in tests/setup.ts) and get scrubbed between
// cases so eligibility assertions aren't polluted by prior fixtures.
async function resetWorld() {
  const db = getDb();
  db.prepare("DELETE FROM task_dependencies").run();
  db.prepare("DELETE FROM pending_messages").run();
  db.prepare("DELETE FROM messages").run();
  db.prepare("DELETE FROM summaries").run();
  db.prepare("DELETE FROM sessions").run();
  db.prepare("DELETE FROM task_usage").run();
  db.prepare("DELETE FROM task_merges").run();
  db.prepare("DELETE FROM tasks").run();
  db.prepare("DELETE FROM projects").run();
  db.prepare("DELETE FROM services").run();
  db.prepare("DELETE FROM settings WHERE key LIKE 'auto_prune_%'").run();
}

beforeEach(async () => { await resetWorld(); });
afterEach(async () => { await resetWorld(); });

describe("getAutoPruneConfig", () => {
  it("returns the built-in defaults when nothing is set", () => {
    const cfg = getAutoPruneConfig();
    expect(cfg.enabled).toBe(true);
    expect(cfg.days).toBe(AUTO_PRUNE_DEFAULT_DAYS);
  });

  it("honors persisted values", () => {
    setSetting("auto_prune_enabled", "0");
    setSetting("auto_prune_days", "7");
    const cfg = getAutoPruneConfig();
    expect(cfg.enabled).toBe(false);
    expect(cfg.days).toBe(7);
  });

  it("ignores garbage days values and falls back to the default", () => {
    setSetting("auto_prune_days", "not-a-number");
    expect(getAutoPruneConfig().days).toBe(AUTO_PRUNE_DEFAULT_DAYS);
    setSetting("auto_prune_days", "0");
    expect(getAutoPruneConfig().days).toBe(AUTO_PRUNE_DEFAULT_DAYS);
    setSetting("auto_prune_days", "-5");
    expect(getAutoPruneConfig().days).toBe(AUTO_PRUNE_DEFAULT_DAYS);
  });
});

describe("computeAutoPruneList — eligibility matrix", () => {
  it("skips a task on an active project (recent activity)", async () => {
    const { project, task } = await makeProjectWithTask();
    // Fresh project: recent updated_at from createTask — should not be eligible.
    agedProject(project.id, 1);
    const list = await computeAutoPruneList(30);
    expect(list.candidates.find((c) => c.taskId === task.id)).toBeUndefined();
  });

  it("includes a done task on a stale project", async () => {
    const { project, task } = await makeProjectWithTask();
    setTaskStatus(task.id, "done");
    agedProject(project.id, 45);
    const list = await computeAutoPruneList(30);
    expect(list.candidates.map((c) => c.taskId)).toContain(task.id);
  });

  it("includes a cancelled task on a stale project", async () => {
    const { project, task } = await makeProjectWithTask();
    setTaskStatus(task.id, "cancelled");
    agedProject(project.id, 45);
    const list = await computeAutoPruneList(30);
    expect(list.candidates.map((c) => c.taskId)).toContain(task.id);
  });

  it("includes an in-progress task whose project is stale (the brief's key case)", async () => {
    const { project, task } = await makeProjectWithTask();
    setTaskStatus(task.id, "in_progress");
    agedProject(project.id, 45);
    const list = await computeAutoPruneList(30);
    expect(list.candidates.map((c) => c.taskId)).toContain(task.id);
  });

  it("skips a task whose worktree is dirty (uncommitted work)", async () => {
    const { project, task, wt } = await makeProjectWithTask();
    writeFile(wt.path, "scratch.txt", "unsaved\n");
    agedProject(project.id, 45);
    const list = await computeAutoPruneList(30);
    expect(list.candidates.find((c) => c.taskId === task.id)).toBeUndefined();
    expect(list.skipped.find((s) => s.taskId === task.id)?.reason).toMatch(/uncommitted/);
  });

  it("skips a task whose branch is ahead of base (un-merged commits)", async () => {
    const { project, task, wt } = await makeProjectWithTask();
    await commitFile(wt.path, "new.txt", "hello\n", "add new");
    agedProject(project.id, 45);
    const list = await computeAutoPruneList(30);
    expect(list.candidates.find((c) => c.taskId === task.id)).toBeUndefined();
    expect(list.skipped.find((s) => s.taskId === task.id)?.reason).toMatch(/not yet in/);
  });

  it("skips a task that currently has a running turn", async () => {
    const { project, task } = await makeProjectWithTask();
    agedProject(project.id, 45);
    const controller = claimTurn(task.id);
    expect(controller).not.toBeNull();
    try {
      const list = await computeAutoPruneList(30);
      expect(list.candidates.find((c) => c.taskId === task.id)).toBeUndefined();
      expect(list.skipped.find((s) => s.taskId === task.id)?.reason).toBe("turn running");
    } finally {
      unregisterTurn(task.id, controller!);
    }
  });

  it("skips a task whose worktree directory has already been removed on disk", async () => {
    const { project, task, wt } = await makeProjectWithTask();
    fs.rmSync(wt.path, { recursive: true, force: true });
    agedProject(project.id, 45);
    const list = await computeAutoPruneList(30);
    expect(list.candidates.find((c) => c.taskId === task.id)).toBeUndefined();
    expect(list.skipped.find((s) => s.taskId === task.id)?.reason).toMatch(/already gone/);
  });

  it("honors the threshold — a 20-day-idle project doesn't qualify at 30 days but does at 15", async () => {
    const { project, task } = await makeProjectWithTask();
    agedProject(project.id, 20);
    let list = await computeAutoPruneList(30);
    expect(list.candidates.find((c) => c.taskId === task.id)).toBeUndefined();
    list = await computeAutoPruneList(15);
    expect(list.candidates.map((c) => c.taskId)).toContain(task.id);
  });
});

describe("runAutoPrune — execute path", () => {
  it("removes the worktree, KEEPS the branch, clears worktree_path, keeps DB row", async () => {
    const { project, task, wt } = await makeProjectWithTask();
    agedProject(project.id, 45);

    const result = await runAutoPrune(30);
    expect(result.pruned.map((p) => p.taskId)).toContain(task.id);
    expect(result.reclaimedBytes).toBeGreaterThan(0);

    // Worktree dir is gone.
    expect(fs.existsSync(wt.path)).toBe(false);
    // Branch survives (keepBranch semantics).
    const branches = await git(project.repo_path, "branch", "--list", branchForTask(task.id));
    expect(branches).toContain(branchForTask(task.id));
    // Task row survives; worktree_path cleared.
    const after = getTask(task.id);
    expect(after).toBeDefined();
    expect(after!.worktree_path).toBe("");
    expect(after!.work_branch).toBe(branchForTask(task.id));
  });

  it("dry-run and execute agree — every candidate in the dry-run gets pruned", async () => {
    // Two eligible tasks on the same stale project + one on an active project.
    const repo1 = await makeRepo();
    const p1 = createProject({ name: `p1-${uid()}`, repo_path: repo1 });
    const t1 = createTask({ project_id: p1.id, title: "a", description: "" });
    const wt1 = await ensureWorktree(repo1, t1.id);
    updateTask(t1.id, { worktree_path: wt1!.path, work_branch: wt1!.branch, base_sha: wt1!.baseSha });
    const t2 = createTask({ project_id: p1.id, title: "b", description: "" });
    const wt2 = await ensureWorktree(repo1, t2.id);
    updateTask(t2.id, { worktree_path: wt2!.path, work_branch: wt2!.branch, base_sha: wt2!.baseSha });
    agedProject(p1.id, 45);

    const repo2 = await makeRepo();
    const p2 = createProject({ name: `p2-${uid()}`, repo_path: repo2 });
    const t3 = createTask({ project_id: p2.id, title: "c", description: "" });
    const wt3 = await ensureWorktree(repo2, t3.id);
    updateTask(t3.id, { worktree_path: wt3!.path, work_branch: wt3!.branch, base_sha: wt3!.baseSha });
    agedProject(p2.id, 5); // active

    const dryRun = await computeAutoPruneList(30);
    const dryIds = new Set(dryRun.candidates.map((c) => c.taskId));
    expect(dryIds).toEqual(new Set([t1.id, t2.id]));

    const executed = await runAutoPrune(30);
    const prunedIds = new Set(executed.pruned.map((p) => p.taskId));
    expect(prunedIds).toEqual(dryIds);
    expect(fs.existsSync(wt1!.path)).toBe(false);
    expect(fs.existsSync(wt2!.path)).toBe(false);
    expect(fs.existsSync(wt3!.path)).toBe(true); // active project untouched
  });

  it("clearing worktree_path via the pruner does NOT bump the project's last activity", async () => {
    const { project, task } = await makeProjectWithTask();
    agedProject(project.id, 45);
    const before = getTask(task.id)!.updated_at;
    await runAutoPrune(30);
    const after = getTask(task.id)!;
    // Sanity: prune executed.
    expect(after.worktree_path).toBe("");
    // The task's updated_at did NOT move — background disk cleanup mustn't
    // masquerade as user activity, or auto-prune would keep resetting its own
    // 30-day clock and starve subsequent sweeps.
    expect(after.updated_at).toBe(before);
  });

  it("clearTaskWorktreePath alone leaves the row otherwise intact", () => {
    // Direct helper coverage — the store function the background pruner uses.
    const p = createProject({ name: `p-${uid()}`, repo_path: "" });
    const t = createTask({ project_id: p.id, title: "t", description: "" });
    updateTask(t.id, { worktree_path: "/tmp/fake", work_branch: "orch/x" });
    const before = getTask(t.id)!;
    clearTaskWorktreePath(t.id);
    const after = getTask(t.id)!;
    expect(after.worktree_path).toBe("");
    expect(after.work_branch).toBe("orch/x"); // branch retained
    expect(after.updated_at).toBe(before.updated_at); // updated_at NOT touched
  });
});

describe("sweepAutoPrune — settings-honoring scheduled path", () => {
  it("no-ops when disabled and touches nothing on disk", async () => {
    const { project, task, wt } = await makeProjectWithTask();
    agedProject(project.id, 45);
    setSetting("auto_prune_enabled", "0");

    const summary = await sweepAutoPrune();
    expect(summary.ran).toBe(false);
    expect(summary.reason).toBe("disabled");
    expect(summary.pruned).toBe(0);
    expect(fs.existsSync(wt.path)).toBe(true);
    expect(getTask(task.id)!.worktree_path).toBe(wt.path);
  });

  it("runs when enabled and reclaims the eligible worktree", async () => {
    const { project, task, wt } = await makeProjectWithTask();
    agedProject(project.id, 45);
    // Enabled is the default — leave the setting alone.

    const summary = await sweepAutoPrune();
    expect(summary.ran).toBe(true);
    expect(summary.pruned).toBe(1);
    expect(summary.reclaimedBytes).toBeGreaterThan(0);
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(getTask(task.id)!.worktree_path).toBe("");
  });

  it("honors the persisted threshold — a 20-day-idle project isn't touched at 30 days but is at 15", async () => {
    const { project: pA, task: tA, wt: wtA } = await makeProjectWithTask();
    const { project: pB, task: tB, wt: wtB } = await makeProjectWithTask();
    agedProject(pA.id, 20);
    agedProject(pB.id, 20);

    setSetting("auto_prune_days", "30");
    let summary = await sweepAutoPrune();
    expect(summary.pruned).toBe(0);
    expect(fs.existsSync(wtA.path)).toBe(true);

    setSetting("auto_prune_days", "15");
    summary = await sweepAutoPrune();
    expect(summary.pruned).toBe(2);
    expect(fs.existsSync(wtA.path)).toBe(false);
    expect(fs.existsSync(wtB.path)).toBe(false);
    expect(getTask(tA.id)!.worktree_path).toBe("");
    expect(getTask(tB.id)!.worktree_path).toBe("");
  });
});
