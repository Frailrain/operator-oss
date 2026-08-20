import {
  clearTaskWorktreePath,
  getProject,
  getSetting,
  listTasksWithWorktrees,
  projectLastActivity,
} from "./store";
import { removeWorktree, worktreeDiskUsage, worktreePruneSafety } from "./git";
import { removeTaskUploads } from "./uploads";
import { hasTurn } from "./abort";

// Auto-prune reclaims disk from task worktrees whose owning PROJECT has sat
// idle for N days. Only the on-disk worktree is removed — the branch is kept
// (diff base for reopening), and the task DB row (transcripts, insights, usage)
// is untouched. Safety mirrors the manual "Prune merged worktrees" cleanup:
// a running turn, uncommitted edits, or commits ahead of the base branch all
// skip the task (dirty tree = someone's work; we never yank).

export const AUTO_PRUNE_DEFAULT_DAYS = 30;
export const AUTO_PRUNE_DEFAULT_ENABLED = true;
export const AUTO_PRUNE_MIN_DAYS = 1;

const DAY_MS = 86_400_000;

export interface AutoPruneConfig {
  enabled: boolean;
  days: number;
}

export function getAutoPruneConfig(): AutoPruneConfig {
  const enabledRaw = getSetting("auto_prune_enabled");
  const daysRaw = getSetting("auto_prune_days");
  const enabled = enabledRaw == null ? AUTO_PRUNE_DEFAULT_ENABLED : enabledRaw === "1";
  const parsed = daysRaw == null ? NaN : parseInt(daysRaw, 10);
  const days = Number.isFinite(parsed) && parsed >= AUTO_PRUNE_MIN_DAYS ? parsed : AUTO_PRUNE_DEFAULT_DAYS;
  return { enabled, days };
}

export interface AutoPruneCandidate {
  taskId: string;
  title: string;
  projectId: string;
  projectName: string;
  workBranch: string;
  worktreePath: string;
  sizeBytes: number;
  projectLastActivity: number;
  daysIdle: number;
}
export interface AutoPruneSkip {
  taskId: string;
  title: string;
  projectName: string;
  reason: string;
}
export interface AutoPruneList {
  enabled: boolean;
  days: number;
  candidates: AutoPruneCandidate[];
  skipped: AutoPruneSkip[];
  totalBytes: number;
}
export interface AutoPruneResult {
  pruned: { taskId: string; title: string; projectName: string; bytes: number }[];
  skipped: AutoPruneSkip[];
  reclaimedBytes: number;
  days: number;
}

// The single source of truth for eligibility — same query the sweep executes
// against and the manual "Prune now" button previews. Days override lets the UI
// preview at a different threshold than the persisted setting.
export async function computeAutoPruneList(daysOverride?: number): Promise<AutoPruneList> {
  const cfg = getAutoPruneConfig();
  const days = Math.max(AUTO_PRUNE_MIN_DAYS, Math.floor(daysOverride ?? cfg.days));
  const cutoff = Date.now() - days * DAY_MS;

  const candidates: AutoPruneCandidate[] = [];
  const skipped: AutoPruneSkip[] = [];
  const lastActivityByProject = new Map<string, number>();

  for (const row of listTasksWithWorktrees()) {
    let lastActivity = lastActivityByProject.get(row.project_id);
    if (lastActivity === undefined) {
      lastActivity = projectLastActivity(row.project_id);
      lastActivityByProject.set(row.project_id, lastActivity);
    }
    // A project with no activity signal at all (never opened) still shouldn't
    // hold on to worktrees indefinitely — treat 0 as "idle forever".
    const isIdle = lastActivity === 0 || lastActivity <= cutoff;
    if (!isIdle) continue;

    // Running turn: never yank a worktree out from under a live session.
    if (hasTurn(row.id)) {
      skipped.push({ taskId: row.id, title: row.title, projectName: row.project_name, reason: "turn running" });
      continue;
    }
    const sizeBytes = await worktreeDiskUsage(row.worktree_path);
    // Directory gone from disk (pruned out-of-band); heal the pointer next time
    // the sweep executes so this stops showing up. Nothing to reclaim, so skip.
    if (sizeBytes <= 0) {
      skipped.push({ taskId: row.id, title: row.title, projectName: row.project_name, reason: "worktree already gone" });
      continue;
    }
    const safety = await worktreePruneSafety({
      repoPath: row.repo_path,
      worktreePath: row.worktree_path,
      workBranch: row.work_branch,
      baseBranch: row.base_branch,
    });
    if (!safety.safe) {
      skipped.push({
        taskId: row.id,
        title: row.title,
        projectName: row.project_name,
        reason: safety.reason ?? "has unmerged work",
      });
      continue;
    }
    const daysIdle = lastActivity === 0 ? Infinity : Math.floor((Date.now() - lastActivity) / DAY_MS);
    candidates.push({
      taskId: row.id,
      title: row.title,
      projectId: row.project_id,
      projectName: row.project_name,
      workBranch: row.work_branch,
      worktreePath: row.worktree_path,
      sizeBytes,
      projectLastActivity: lastActivity,
      daysIdle,
    });
  }

  candidates.sort((a, b) => b.sizeBytes - a.sizeBytes);
  const totalBytes = candidates.reduce((n, c) => n + c.sizeBytes, 0);
  return { enabled: cfg.enabled, days, candidates, skipped, totalBytes };
}

// Execute the prune against a freshly-computed candidate list — dry-run and
// execute share this same eligibility path, so a "Prune now" click reclaims
// exactly what the preview showed (modulo tasks that raced into a live turn).
// Re-checks safety at execution time in case the list is stale.
export async function runAutoPrune(daysOverride?: number): Promise<AutoPruneResult> {
  const list = await computeAutoPruneList(daysOverride);
  const pruned: AutoPruneResult["pruned"] = [];
  const skipped: AutoPruneSkip[] = [...list.skipped];
  let reclaimedBytes = 0;

  for (const c of list.candidates) {
    if (hasTurn(c.taskId)) {
      skipped.push({ taskId: c.taskId, title: c.title, projectName: c.projectName, reason: "turn running" });
      continue;
    }
    const project = getProject(c.projectId);
    if (!project?.repo_path) {
      skipped.push({ taskId: c.taskId, title: c.title, projectName: c.projectName, reason: "project has no repo" });
      continue;
    }
    const safety = await worktreePruneSafety({
      repoPath: project.repo_path,
      worktreePath: c.worktreePath,
      workBranch: c.workBranch,
      baseBranch: project.branch,
    });
    if (!safety.safe) {
      skipped.push({ taskId: c.taskId, title: c.title, projectName: c.projectName, reason: safety.reason ?? "has unmerged work" });
      continue;
    }
    const bytes = await worktreeDiskUsage(c.worktreePath);
    await removeWorktree(project.repo_path, c.worktreePath, c.workBranch, { keepBranch: true });
    removeTaskUploads(c.taskId);
    clearTaskWorktreePath(c.taskId);
    reclaimedBytes += bytes;
    pruned.push({ taskId: c.taskId, title: c.title, projectName: c.projectName, bytes });
  }

  return { pruned, skipped, reclaimedBytes, days: list.days };
}

// In-flight guard so the boot fire and the daily interval can't overlap and
// try to prune the same worktree twice. Module-level = per server process.
let sweepInFlight = false;

// Scheduled sweep. Cheap no-op when disabled, so the client can call
// unconditionally on mount + interval and let the server decide.
export async function sweepAutoPrune(): Promise<{
  ran: boolean;
  reason?: string;
  pruned: number;
  reclaimedBytes: number;
  skipped: number;
}> {
  const cfg = getAutoPruneConfig();
  if (!cfg.enabled) return { ran: false, reason: "disabled", pruned: 0, reclaimedBytes: 0, skipped: 0 };
  if (sweepInFlight) return { ran: false, reason: "already running", pruned: 0, reclaimedBytes: 0, skipped: 0 };
  sweepInFlight = true;
  try {
    const result = await runAutoPrune();
    if (result.pruned.length > 0 || result.skipped.length > 0) {
      const kb = Math.round(result.reclaimedBytes / 1024);
      console.log(
        `[auto-prune] swept: pruned ${result.pruned.length} worktree(s), reclaimed ${kb} KB, skipped ${result.skipped.length} (threshold ${cfg.days}d)`
      );
      for (const p of result.pruned) {
        console.log(`[auto-prune]   ✓ ${p.projectName} / ${p.title || "(untitled)"} — ${Math.round(p.bytes / 1024)} KB`);
      }
      for (const s of result.skipped) {
        console.log(`[auto-prune]   · skipped ${s.projectName} / ${s.title || "(untitled)"} — ${s.reason}`);
      }
    }
    return {
      ran: true,
      pruned: result.pruned.length,
      reclaimedBytes: result.reclaimedBytes,
      skipped: result.skipped.length,
    };
  } finally {
    sweepInFlight = false;
  }
}
