// Pure client-side sort helper behind the projects rail's "Sort by" control.
// The control itself is verified in-browser (per repo convention); this pins
// the ordering logic across the three modes so the "Needs review" sort agrees
// with the server-side awaiting_since derivation without a UI harness.
import { describe, it, expect } from "vitest";
import { sortProjects } from "@/app/orchestrator/format";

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
});
