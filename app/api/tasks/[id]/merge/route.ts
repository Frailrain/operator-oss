import { NextResponse } from "next/server";
import { getTask, getProject, updateTask, recordTaskMerge } from "@/lib/store";
import { mergeTask } from "@/lib/git";
import { track } from "@/lib/analytics";
import { hasTurn } from "@/lib/abort";
import { withTaskLock } from "@/lib/taskLock";
import { jsonGuard } from "@/lib/apiGuard";
import { notifySelfMerge } from "@/lib/selfMerge";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // The whole check-then-commit sequence runs under the per-task lock shared
  // with the turn-launch path (messages route + queue drain), making the
  // running check atomic with the git operation: a turn can't start writing
  // into the worktree while `git add -A` + commit are staging it.
  return jsonGuard(`merge ${id}`, () => withTaskLock(id, async () => {
    const task = getTask(id);
    if (!task) return NextResponse.json({ error: "not found" }, { status: 404 });
    if (task.running || hasTurn(id))
      return NextResponse.json({ error: "task is running — wait for the session to finish before merging" }, { status: 409 });
    if (!task.worktree_path || !task.work_branch)
      return NextResponse.json({ error: "this task has no isolated branch to merge" }, { status: 400 });
    const project = getProject(task.project_id);
    if (!project) return NextResponse.json({ error: "no project" }, { status: 400 });

    const result = await mergeTask({
      repoPath: project.repo_path,
      worktreePath: task.worktree_path,
      workBranch: task.work_branch,
      baseBranch: project.branch,
      message: `${task.title} (orchestrator task ${task.id})`,
    });

    if (result.ok) {
      // Funnel: the first merge in the seeded Welcome project is the tutorial's
      // aha moment — the last onboarding step. Re-merges don't re-count.
      if (project.seeded && !task.merged_at)
        track("onboarding_step_completed", { step: "tutorial_project", task_id: task.id });
      // Capture the pre-merge diff base before updateTask overwrites it — the
      // self-update classifier needs it to compute the file list. mergedSha
      // is captured too (same reason: the base is about to be reassigned).
      const fromSha = task.base_sha;
      const toSha = result.mergedSha ?? "";
      // Record the merge and advance the diff base to the merged tip so a later
      // round in the same task shows only changes made after this merge. Status
      // is deliberately NOT changed — merging is a git action, not a declaration
      // that the task is finished. The user owns the "done" status (you may merge
      // several rounds while still iterating). They mark it done manually.
      updateTask(id, {
        merged_at: Date.now(),
        ...(result.mergedSha ? { base_sha: result.mergedSha } : {}),
      });
      // Insights: persist what this merge landed (line stats die with the
      // worktree, so merge time is the only chance). Re-merges that landed
      // nothing (alreadyMerged) don't record.
      if (!result.alreadyMerged)
        recordTaskMerge({
          project_id: project.id, task_id: id, agent: task.agent,
          additions: result.additions ?? 0, deletions: result.deletions ?? 0,
        });
      // Self-update awareness: if this project IS the running app, classify
      // what just landed and publish a workspace-level banner event. No-op on
      // every non-self merge. Fire-and-forget — the merge already succeeded,
      // and a classification failure must not turn a 200 into an error.
      if (!result.alreadyMerged)
        void notifySelfMerge({ project, taskId: id, fromSha, toSha });
    }
    return NextResponse.json(result, { status: result.ok ? 200 : 409 });
  }));
}
