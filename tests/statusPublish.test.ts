// A status PATCH must fan out on the lifecycle bus so any tab viewing the same
// project can drop the "blocked by …" chip on dependents the moment their
// blocker is marked done — without a page reload. The bus event goes through
// coarse() → GlobalTaskEvent(event:"status_changed") in app/api/events, then
// updates the tasks map in useGlobalEvents, which recomputes blockedBy.

import { describe, expect, it } from "vitest";
import { createProject, createTask } from "../lib/store";
import { subscribeGlobal } from "../lib/events";
import { PATCH } from "../app/api/tasks/[id]/route";
import type { TaskStreamEvent } from "../lib/types";

function patchReq(body: unknown): Request {
  return new Request("http://localhost/api/tasks/x", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/tasks/[id] status publish", () => {
  it("publishes a status_changed event when status is patched", async () => {
    const project = createProject({ name: "PubStatus" });
    const task = createTask({ project_id: project.id, title: "T", description: "" });

    const seen: [string, TaskStreamEvent][] = [];
    const unsub = subscribeGlobal((taskId, ev) => seen.push([taskId, ev]));
    try {
      const res = await PATCH(patchReq({ status: "done" }), { params: Promise.resolve({ id: task.id }) });
      expect(res.status).toBe(200);
      const changes = seen.filter(([id, ev]) => id === task.id && ev.type === "status_changed");
      expect(changes).toHaveLength(1);
      expect(changes[0][1]).toEqual({ type: "status_changed", status: "done" });
    } finally {
      unsub();
    }
  });

  it("does not publish on a non-status edit", async () => {
    const project = createProject({ name: "PubStatusNoop" });
    const task = createTask({ project_id: project.id, title: "T", description: "" });

    const seen: [string, TaskStreamEvent][] = [];
    const unsub = subscribeGlobal((taskId, ev) => seen.push([taskId, ev]));
    try {
      const res = await PATCH(patchReq({ priority: "hi" }), { params: Promise.resolve({ id: task.id }) });
      expect(res.status).toBe(200);
      expect(seen.filter(([id]) => id === task.id)).toEqual([]);
    } finally {
      unsub();
    }
  });
});
