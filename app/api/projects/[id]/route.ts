import { NextResponse } from "next/server";
import { getProject, updateProject, deleteProject } from "@/lib/store";
import { listTasks } from "@/lib/store";
import { removeWorktree } from "@/lib/git";
import { removeTaskUploads, removeProjectAvatars, pruneProjectAvatars, projectAvatarDir } from "@/lib/uploads";
import fs from "node:fs";
import path from "node:path";
import { abortTurn } from "@/lib/abort";
import { removeProjectServices } from "@/lib/services";
import { PROJECT_ICON_KEYS } from "@/lib/projectIcons";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "not found" }, { status: 404 });
  return NextResponse.json({ ...project, tasks: listTasks(id) });
}

// Only these fields are patchable — the rest of the projects row (created_at,
// port, refresh_* job state, recap columns) is server-managed and would be
// clobbered by a naive body spread. Whitelist so a rogue field can't sneak in.
const PATCHABLE = new Set([
  "name", "sub", "color", "icon", "context", "repo_path", "branch",
  "dev_command", "setup_command", "test_command", "default_agent",
  "avatar_kind", "avatar_value", "deprecated",
]);

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const raw = await req.json().catch(() => null);
  if (!raw || typeof raw !== "object") return NextResponse.json({ error: "invalid body" }, { status: 400 });
  const cur = getProject(id);
  if (!cur) return NextResponse.json({ error: "not found" }, { status: 404 });

  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) if (PATCHABLE.has(k)) patch[k] = v;

  // Avatar validation: kind must be one of the three we support; icon values
  // must be in the curated set; image values must be a real file we already
  // stored (i.e. through POST /avatar) — never a filename the client made up.
  const nextKind = (patch.avatar_kind ?? cur.avatar_kind) as string;
  const nextValue = (patch.avatar_value ?? (patch.avatar_kind ? "" : cur.avatar_value)) as string;
  if (patch.avatar_kind !== undefined || patch.avatar_value !== undefined) {
    if (nextKind !== "letter" && nextKind !== "icon" && nextKind !== "image") {
      return NextResponse.json({ error: "invalid avatar_kind" }, { status: 400 });
    }
    if (nextKind === "icon") {
      if (!PROJECT_ICON_KEYS.has(String(nextValue))) {
        return NextResponse.json({ error: "unknown icon" }, { status: 400 });
      }
    } else if (nextKind === "image") {
      // The upload route is the ONLY path that writes an image + points the
      // project at it; a PATCH can only re-affirm the existing filename.
      if (!/^[A-Za-z0-9_-]+\.(png|jpg|gif|webp)$/.test(String(nextValue))) {
        return NextResponse.json({ error: "invalid avatar filename" }, { status: 400 });
      }
      if (!fs.existsSync(path.join(projectAvatarDir(id), String(nextValue)))) {
        return NextResponse.json({ error: "avatar file missing" }, { status: 400 });
      }
    }
    patch.avatar_kind = nextKind;
    patch.avatar_value = nextKind === "letter" ? "" : String(nextValue);
  }

  const project = updateProject(id, patch);
  if (!project) return NextResponse.json({ error: "not found" }, { status: 404 });

  // If the project moved off 'image', or swapped to a different image, drop
  // the now-orphaned file(s) so the disk mirrors the DB.
  if (project.avatar_kind !== "image") {
    removeProjectAvatars(id);
  } else if (cur.avatar_kind === "image" && cur.avatar_value && cur.avatar_value !== project.avatar_value) {
    pruneProjectAvatars(id, project.avatar_value);
  }

  return NextResponse.json(project);
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "not found" }, { status: 404 });
  const tasks = listTasks(id);
  // Stop any in-flight turns BEFORE the cascade drops their task rows. A live
  // turn keeps writing to SQLite (addMessage, updateTask); once its row is gone
  // those writes hit a FOREIGN KEY error, and the second such throw (from the
  // error handler re-persisting) escapes the runner and, unhandled, would take
  // down the whole server process — killing every other tenant's turn. Mirror
  // the task DELETE handler, which aborts before teardown for the same reason.
  for (const t of tasks) abortTurn(t.id);
  // Tear down each task's worktree + uploaded chat images before the DB
  // cascade drops the rows.
  for (const t of tasks) {
    if (project.repo_path && t.worktree_path) await removeWorktree(project.repo_path, t.worktree_path, t.work_branch);
    removeTaskUploads(t.id);
  }
  // Kill this project's managed dev-server processes and drop their live registry
  // entries BEFORE the cascade drops the services rows — otherwise the detached
  // children leak (holding the project's port) and the public <slug>--<host>
  // router keeps routing to a now-deleted project until the server restarts.
  removeProjectServices(id);
  // Sweep the project's avatar upload dir. Same lifetime as the project row —
  // hard delete only, matching the rest of the delete cascade.
  removeProjectAvatars(id);
  deleteProject(id);
  return NextResponse.json({ ok: true });
}
