import { NextResponse } from "next/server";
import { computeAutoPruneList, runAutoPrune } from "@/lib/autoPrune";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// GET: dry-run. Shows what auto-prune would reclaim right now, given the
// persisted threshold (or a ?days= override for a live preview from Settings).
// The scheduled sweep and the "Prune now" button both drive off this same list.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const daysRaw = url.searchParams.get("days");
  const daysOverride = daysRaw != null && daysRaw !== "" ? Math.max(1, Math.floor(Number(daysRaw))) : undefined;
  const list = await computeAutoPruneList(daysOverride);
  return NextResponse.json(list);
}

// POST: execute. Manual "Prune now" from Settings — same eligibility path as
// the sweep, but runs regardless of the enabled toggle (an explicit click is a
// stronger signal than a background setting). Optional ?days= for a targeted
// run at a different threshold.
export async function POST(req: Request) {
  const url = new URL(req.url);
  const daysRaw = url.searchParams.get("days");
  const daysOverride = daysRaw != null && daysRaw !== "" ? Math.max(1, Math.floor(Number(daysRaw))) : undefined;
  const result = await runAutoPrune(daysOverride);
  return NextResponse.json(result);
}
