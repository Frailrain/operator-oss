import { NextResponse } from "next/server";
import { resolveFeatures } from "@/lib/features";
import { scanFolder } from "@/lib/folderImport";
import { IMPORT_ROOT } from "@/lib/config";
import { jsonGuard } from "@/lib/apiGuard";

export const dynamic = "force-dynamic";

// Folder-import scanner. Flag-gated: 404 when ORCH_FEATURE_FOLDER_IMPORT is
// off, so the feature is invisible to instances that haven't opted in.
export async function POST(req: Request) {
  return jsonGuard("projects/scan", async () => {
    if (!resolveFeatures().folderImport) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    const body = await req.json().catch(() => null);
    const root = typeof body?.root === "string" && body.root.trim() ? body.root.trim() : IMPORT_ROOT;
    if (!root) {
      return NextResponse.json({ error: "root (string) required" }, { status: 400 });
    }
    try {
      return NextResponse.json(await scanFolder(root));
    } catch (e) {
      return NextResponse.json(
        { error: e instanceof Error ? e.message : "scan failed" },
        { status: 400 },
      );
    }
  });
}
