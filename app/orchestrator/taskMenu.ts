// Pure helper — deciding what a task's action menu should contain given its
// state. Extracted so it can be unit-tested without pulling in React / jsdom,
// and so both the row kebab and the right-click context menu render from the
// same source of truth (the brief: "items should never drift apart").
import type { Status } from "@/lib/types";
import { STATUSES } from "./types";

export type TaskMenuModel = {
  showMarkComplete: boolean;
  statuses: { status: Status; current: boolean }[];
  showDelete: boolean;
};

export function buildTaskMenu(task: { status: Status }): TaskMenuModel {
  return {
    showMarkComplete: task.status !== "done",
    statuses: STATUSES.map((s) => ({ status: s, current: task.status === s })),
    showDelete: true,
  };
}
