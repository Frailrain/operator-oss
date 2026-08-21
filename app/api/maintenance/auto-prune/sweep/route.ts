import { NextResponse } from "next/server";
import { sweepAutoPrune } from "@/lib/autoPrune";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// Runs the scheduled auto-prune sweep. Called by the client on load and on a
// daily interval (mirrors the recaps sweep pattern). Cheap no-op when the
// feature is disabled or another sweep is already in flight.
export async function POST() {
  const summary = await sweepAutoPrune();
  return NextResponse.json(summary);
}
