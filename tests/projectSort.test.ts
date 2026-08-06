// Pure client-side sort helper behind the projects rail's "Sort by" control.
// The control itself is verified in-browser (per repo convention); this pins
// the ordering logic across the three modes so the "Needs review" sort agrees
// with the server-side awaiting_since derivation without a UI harness.
import { describe, it, expect } from "vitest";
import { activityBucket, bucketProjectsByActivity, sortProjects } from "@/app/orchestrator/format";

type Row = { id: string; name: string; awaiting_since: number; last_activity: number };
const P = (id: string, name: string, awaiting_since = 0, last_activity = 0): Row =>
  ({ id, name, awaiting_since, last_activity });

describe("sortProjects", () => {
  it("manual mode preserves the server's (position ASC) order", () => {
    const list = [P("a", "Zeta"), P("b", "Alpha"), P("c", "mango")];
    expect(sortProjects(list, "manual").map((p) => p.id)).toEqual(["a", "b", "c"]);
    // And returns a fresh array — callers must be able to keep the original.
    const src = [P("a", "A")];
    expect(sortProjects(src, "manual")).not.toBe(src);
  });

  it("alpha mode sorts case-insensitively by name", () => {
    const list = [P("a", "Zeta"), P("b", "alpha"), P("c", "Mango"), P("d", "banana")];
    expect(sortProjects(list, "alpha").map((p) => p.name)).toEqual(["alpha", "banana", "Mango", "Zeta"]);
  });

  it("needs mode: awaiting projects first (most recent activity), then the rest by last_activity", () => {
    const list = [
      P("stale-none", "None old", 0, 100),
      P("await-old", "Await old", 5, 999),
      P("fresh-none", "None fresh", 0, 200),
      P("await-new", "Await new", 10, 50),
    ];
    // await-new (10) > await-old (5) — awaiting_since wins in the top bucket;
    // then non-awaiting by last_activity DESC (fresh-none=200 > stale-none=100).
    expect(sortProjects(list, "needs").map((p) => p.id)).toEqual([
      "await-new", "await-old", "fresh-none", "stale-none",
    ]);
  });

  it("needs mode: an awaiting project drops down the order once its awaiting_since is cleared", () => {
    const before = [
      P("a", "A", 100, 0),
      P("b", "B", 50, 0),
      P("c", "C", 0, 10),
    ];
    expect(sortProjects(before, "needs").map((p) => p.id)).toEqual(["a", "b", "c"]);
    // Viewing A's only awaiting task drops awaiting_since to 0 — it falls to
    // the non-awaiting bucket (ordered by last_activity DESC), so B leads.
    const after = [
      { ...before[0], awaiting_since: 0, last_activity: 5 },
      before[1],
      before[2],
    ];
    expect(sortProjects(after, "needs").map((p) => p.id)).toEqual(["b", "c", "a"]);
  });

  // Recency-bucket mode. `now` is threaded in so the boundaries are testable
  // without freezing the clock — sortProjects passes it through to activityBucket.
  const NOW = 1_700_000_000_000;
  const H = 3_600_000;
  const D = 24 * H;

  it("activity mode: 24h boundary — 23h ago is Current, 25h ago falls to This week", () => {
    // Alpha names chosen so their in-bucket order can't rescue a misfiled row —
    // if the boundary logic were wrong, "Zeta" (25h) would sort ahead of "Alpha"
    // (23h) instead of the other way around.
    const list = [
      P("late", "Zeta", 0, NOW - 23 * H),
      P("early", "Alpha", 0, NOW - 25 * H),
    ];
    expect(sortProjects(list, "activity", NOW).map((p) => p.id)).toEqual(["late", "early"]);
    expect(activityBucket(NOW - 23 * H, NOW)).toBe(0);
    expect(activityBucket(NOW - 25 * H, NOW)).toBe(1);
  });

  it("activity mode: 60d boundary — 59d ago is Older, 61d ago is Backburner", () => {
    const list = [
      P("back", "Alpha", 0, NOW - 61 * D),
      P("older", "Zeta", 0, NOW - 59 * D),
    ];
    // Older (bucket 3) comes ahead of Backburner (bucket 4) regardless of name.
    expect(sortProjects(list, "activity", NOW).map((p) => p.id)).toEqual(["older", "back"]);
    expect(activityBucket(NOW - 59 * D, NOW)).toBe(3);
    expect(activityBucket(NOW - 61 * D, NOW)).toBe(4);
  });

  it("activity mode: intra-bucket order is case-insensitive alpha by name", () => {
    // All within the past 24h → same bucket ("Current"), so the sort key is
    // purely name; mixed-case entries interleave properly.
    const list = [
      P("z", "Zeta", 0, NOW - 1 * H),
      P("b", "banana", 0, NOW - 2 * H),
      P("a", "Alpha", 0, NOW - 3 * H),
      P("m", "Mango", 0, NOW - 4 * H),
    ];
    expect(sortProjects(list, "activity", NOW).map((p) => p.name)).toEqual([
      "Alpha", "banana", "Mango", "Zeta",
    ]);
  });

  it("activity mode: never-touched projects land in Backburner", () => {
    const list = [
      P("touched", "Zeta", 0, NOW - 2 * H),
      P("never", "Alpha", 0, 0),
    ];
    // "Zeta" sits in Current so it leads despite Alpha's name; Alpha (never
    // touched) falls to Backburner.
    expect(sortProjects(list, "activity", NOW).map((p) => p.id)).toEqual(["touched", "never"]);
    expect(activityBucket(0, NOW)).toBe(4);
  });
});

describe("bucketProjectsByActivity", () => {
  const NOW = 1_700_000_000_000;
  const H = 3_600_000;
  const D = 24 * H;
  const P = (id: string, name: string, last_activity: number) => ({ id, name, last_activity });

  it("splits at bucket boundaries and drops empty buckets", () => {
    // Only Current and Backburner are populated — the middle three buckets have
    // nothing, so the rail wouldn't render their headers.
    const list = [
      P("a", "A", NOW - 2 * H),   // Current
      P("b", "B", NOW - 90 * D),  // Backburner
    ];
    const secs = bucketProjectsByActivity(list, NOW);
    expect(secs.map((s) => s.label)).toEqual(["Current", "Backburner"]);
    expect(secs[0].projects.map((p) => p.id)).toEqual(["a"]);
    expect(secs[1].projects.map((p) => p.id)).toEqual(["b"]);
  });

  it("preserves the caller-provided ordering inside each bucket", () => {
    // Callers pre-sort with sortProjects("activity"), so items arrive already
    // alpha-ordered within their bucket. The helper must not re-sort.
    const list = [
      P("a", "Alpha", NOW - 2 * H),
      P("m", "Mango", NOW - 3 * H),
      P("z", "Zeta", NOW - 4 * H),
    ];
    const secs = bucketProjectsByActivity(list, NOW);
    expect(secs).toHaveLength(1);
    expect(secs[0].projects.map((p) => p.name)).toEqual(["Alpha", "Mango", "Zeta"]);
  });
});
