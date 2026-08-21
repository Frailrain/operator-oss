/*
 * Post-merge hook for the "self project" — the project whose repo_path is the
 * running app's own working directory. When a merge on that project lands
 * something on main, we classify the file list and publish an `app_update`
 * event so every tab can raise the refresh / restart / branch-mismatch
 * banner. See lib/selfUpdate.mjs for the primitives and app/orchestrator/
 * SelfUpdateBanner.tsx for the surfaced UI.
 *
 * The classification is DELIBERATELY best-effort: any failure — the boot
 * snapshot not yet ready, a git command hiccuping, an empty file list — is
 * treated as "nothing to notify". The alternative (a broken toast on every
 * merge) is worse than the alternative (no toast on the rare edge case).
 */

import { publishGlobal } from "./events";
import {
  changedFilesBetween,
  classifyMergedFiles,
  getServedCheckout,
  isSelfProject,
} from "./selfUpdate.mjs";
import type { Project } from "./types";

/**
 * Called from every merge route after a successful merge. `fromSha` is the
 * diff base the merge advanced from (i.e. the task's `base_sha` before the
 * merge); `toSha` is the work-branch tip that was landed (the route's
 * `mergedSha`). Both are needed to compute the file list — the task's own
 * `base_sha` gets rewritten on the same route as part of persisting the
 * merge, so it can't be re-read after the fact.
 */
export async function notifySelfMerge(input: {
  project: Project;
  taskId: string;
  fromSha: string | null | undefined;
  toSha: string | null | undefined;
}): Promise<void> {
  try {
    const { project, taskId, fromSha, toSha } = input;
    if (!(await isSelfProject(project.repo_path))) return;

    // The merged-branch tip is the diff endpoint (whether the merge was a
    // fast-forward or produced a merge commit, the set of files it introduces
    // to main is the same set). fromSha may be empty on a task whose base
    // wasn't recorded — treat as "unknown, don't classify" rather than diffing
    // against the whole history.
    const files = await changedFilesBetween(project.repo_path, fromSha ?? "", toSha ?? "");
    const cls = classifyMergedFiles(files);

    // Branch mismatch: the merge landed on the project's base branch (main),
    // but the running app is serving something else. Detached HEAD counts as
    // mismatch — the served tree can't have moved. `git rev-parse
    // --abbrev-ref HEAD` reports the literal "HEAD" for a detached checkout,
    // which reads oddly in the banner ("serving HEAD"); replace with a plain
    // "a detached commit" for display, but treat it as mismatch either way.
    const snap = getServedCheckout();
    const servedBranch = snap?.branch ?? null;
    const target = project.branch || "main";
    const mismatch =
      servedBranch && servedBranch !== target
        ? (servedBranch === "HEAD" ? "a detached commit" : servedBranch)
        : null;

    // No app changes and no mismatch → nothing to notify. Merges that landed
    // only docs/tests/etc. don't need a banner.
    if (cls.kind === "none" && !mismatch) return;

    publishGlobal(taskId, {
      type: "app_update",
      kind: cls.kind === "restart" ? "restart" : "app",
      installNeeded: cls.installNeeded,
      mismatch,
    });
  } catch {
    // Notification is a UX aid, not a correctness path — never let it fail a
    // successful merge (which is what the caller already committed to on
    // success). Swallowed on purpose.
  }
}
