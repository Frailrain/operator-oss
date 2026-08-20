import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { nanoid } from "nanoid";
import { getProject, updateProject } from "@/lib/store";
import {
  projectAvatarDir,
  pruneProjectAvatars,
  removeProjectAvatars,
  AVATAR_EXT_BY_MIME,
  MAX_AVATAR_BYTES,
} from "@/lib/uploads";

export const dynamic = "force-dynamic";

/**
 * Upload a project's avatar image. Stores under
 * DB_DIR/project-avatars/<id>/<nanoid>.<ext> (same layout as task uploads,
 * mirroring lib/uploads.ts), flips the project to avatar_kind='image', and
 * prunes any prior image so a project only ever holds one live avatar on disk.
 * Returns the filename + serving URL for the client to render immediately.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "not found" }, { status: 404 });

  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > MAX_AVATAR_BYTES + 4096) {
    return NextResponse.json({ error: `Avatar too large (max ${MAX_AVATAR_BYTES / 1024 / 1024} MB).` }, { status: 413 });
  }

  let entry: FormDataEntryValue | null;
  try {
    entry = (await req.formData()).get("file");
  } catch {
    return NextResponse.json({ error: "expected multipart form data" }, { status: 400 });
  }
  if (!entry || typeof entry === "string") return NextResponse.json({ error: "missing file" }, { status: 400 });
  const file = entry;
  const ext = AVATAR_EXT_BY_MIME[file.type.split(";")[0].trim()];
  if (!ext) {
    return NextResponse.json({ error: "Only PNG, JPEG, GIF or WebP images are supported." }, { status: 415 });
  }
  if (file.size > MAX_AVATAR_BYTES) {
    return NextResponse.json({ error: `Avatar too large (max ${MAX_AVATAR_BYTES / 1024 / 1024} MB).` }, { status: 413 });
  }

  const dir = projectAvatarDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${nanoid()}.${ext}`;
  const abs = path.join(dir, name);
  fs.writeFileSync(abs, Buffer.from(await file.arrayBuffer()));
  updateProject(id, { avatar_kind: "image", avatar_value: name });
  pruneProjectAvatars(id, name);
  return NextResponse.json({ ok: true, name, url: `/api/projects/${id}/avatar/${name}` });
}

/**
 * Remove the project's custom image (revert to letter+color). Wipes the whole
 * avatar dir on the way out so no orphaned upload lingers.
 */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const project = getProject(id);
  if (!project) return NextResponse.json({ error: "not found" }, { status: 404 });
  updateProject(id, { avatar_kind: "letter", avatar_value: "" });
  removeProjectAvatars(id);
  return NextResponse.json({ ok: true });
}
