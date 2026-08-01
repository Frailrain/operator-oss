import { NextResponse } from "next/server";
import path from "node:path";
import { resolveFeatures } from "@/lib/features";
import { createProject } from "@/lib/store";
import { track } from "@/lib/analytics";
import { jsonGuard } from "@/lib/apiGuard";

export const dynamic = "force-dynamic";

interface BulkRow {
  path: string;
  branch?: string;
  name?: string;
}

interface BulkResult {
  path: string;
  ok: boolean;
  project_id?: string;
  error?: string;
}

// Bulk-create projects from the confirmed folder-import selection. One
// endpoint (not a client loop) so a failed row doesn't abort the rest and the
// client sees a single atomic-ish summary. Flag-gated identically to /scan.
export async function POST(req: Request) {
  return jsonGuard("projects/bulk", async () => {
    if (!resolveFeatures().folderImport) {
      return NextResponse.json({ error: "not found" }, { status: 404 });
    }
    const body = await req.json().catch(() => null);
    const rows: unknown = body?.projects;
    if (!Array.isArray(rows) || rows.length === 0) {
      return NextResponse.json({ error: "projects (non-empty array) required" }, { status: 400 });
    }

    const results: BulkResult[] = [];
    let created = 0;
    for (const raw of rows as BulkRow[]) {
      const p = typeof raw?.path === "string" ? raw.path.trim() : "";
      if (!p) {
        results.push({ path: String(raw?.path ?? ""), ok: false, error: "path required" });
        continue;
      }
      const branch = typeof raw?.branch === "string" && raw.branch.trim() ? raw.branch.trim() : "main";
      const name = typeof raw?.name === "string" && raw.name.trim() ? raw.name.trim() : path.basename(p);
      try {
        const project = createProject({ name, repo_path: p, branch });
        results.push({ path: p, ok: true, project_id: project.id });
        track("project_created", { project_id: project.id, has_repo: true });
        created++;
      } catch (e) {
        results.push({ path: p, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }

    track("projects_bulk_imported", { attempted: rows.length, created });
    return NextResponse.json({ results, created, attempted: rows.length });
  });
}
