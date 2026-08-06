// Pure model behind the task row/right-click context menu — pins the items
// each menu should render so the row kebab and the right-click path can't
// drift apart when statuses or new actions are added.
import { describe, it, expect } from "vitest";
import { buildTaskMenu } from "@/app/orchestrator/taskMenu";
import { STATUSES } from "@/app/orchestrator/types";

describe("buildTaskMenu", () => {
  it("hides Mark complete when the task is already done", () => {
    expect(buildTaskMenu({ status: "done" }).showMarkComplete).toBe(false);
  });

  it("shows Mark complete for every non-done status", () => {
    for (const s of STATUSES) {
      if (s === "done") continue;
      expect(buildTaskMenu({ status: s }).showMarkComplete).toBe(true);
    }
  });

  it("lists every status with exactly one marked current", () => {
    for (const s of STATUSES) {
      const m = buildTaskMenu({ status: s });
      expect(m.statuses.map((x) => x.status)).toEqual(STATUSES);
      expect(m.statuses.filter((x) => x.current).map((x) => x.status)).toEqual([s]);
    }
  });

  it("always offers Delete — even when the task is done or cancelled", () => {
    expect(buildTaskMenu({ status: "done" }).showDelete).toBe(true);
    expect(buildTaskMenu({ status: "cancelled" }).showDelete).toBe(true);
    expect(buildTaskMenu({ status: "not_started" }).showDelete).toBe(true);
  });
});
