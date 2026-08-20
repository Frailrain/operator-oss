import { NextResponse } from "next/server";
import { listProjects, createProject } from "@/lib/store";
import { track } from "@/lib/analytics";
import { PROJECT_ICON_KEYS } from "@/lib/projectIcons";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(listProjects());
}

export async function POST(req: Request) {
  const body = await req.json();
  if (!body?.name?.trim()) return NextResponse.json({ error: "name required" }, { status: 400 });
  // Avatar at create time is optional. Only 'letter' (the default) and 'icon'
  // are meaningful here — an 'image' avatar needs the project id to upload
  // against (POST /api/projects/:id/avatar), so the New-project modal defers
  // image uploads to the Edit surface. Icon values are whitelist-validated so
  // a stray value silently falls back to 'letter'.
  const rawKind = body.avatar_kind === "icon" ? "icon" : "letter";
  const avatar_kind = rawKind === "icon" && PROJECT_ICON_KEYS.has(String(body.avatar_value)) ? "icon" : "letter";
  const avatar_value = avatar_kind === "icon" ? String(body.avatar_value) : "";
  const project = createProject({
    name: body.name.trim(),
    icon: body.icon,
    sub: body.sub,
    color: body.color,
    context: body.context,
    repo_path: body.repo_path,
    branch: body.branch,
    avatar_kind,
    avatar_value,
  });
  track("project_created", { project_id: project.id, has_repo: !!project.repo_path });
  return NextResponse.json(project, { status: 201 });
}
