"use client";

import type { Status } from "@/lib/types";
import { Icon } from "../icons";
import { StatusDot, Popover } from "./shared";
import { SLABEL, SSUB, type TaskRow } from "./types";
import { buildTaskMenu } from "./taskMenu";

// The menu itself. Rendered inside a Popover — pass `at` to open at cursor
// coordinates (right-click); omit it to anchor to the parent trigger (kebab).
export function TaskMenu({ task, at, onClose, onSetStatus, onDelete }: {
  task: TaskRow;
  at?: { x: number; y: number };
  onClose: () => void;
  onSetStatus: (id: string, s: Status) => void;
  onDelete: (id: string) => void;
}) {
  const m = buildTaskMenu(task);
  return (
    <Popover onClose={onClose} at={at}>
      {m.showMarkComplete && (
        <>
          <div className="pop-item" onClick={() => { onClose(); onSetStatus(task.id, "done"); }}>
            {Icon.checkCircle()} Mark complete
          </div>
          <div className="pop-sep" />
        </>
      )}
      <div className="pop-head">Status</div>
      {m.statuses.map(({ status, current }) => (
        <div key={status} className="pop-item" onClick={() => { onClose(); onSetStatus(task.id, status); }}>
          <StatusDot status={status} />
          <div><div>{SLABEL[status]}</div><div className="pi-sub">{SSUB[status]}</div></div>
          {current && <span className="pi-check">{Icon.check()}</span>}
        </div>
      ))}
      {m.showDelete && (
        <>
          <div className="pop-sep" />
          <div className="pop-item" onClick={() => { onClose(); onDelete(task.id); }} style={{ color: "var(--red)" }}>
            {Icon.x()} Delete task…
          </div>
        </>
      )}
    </Popover>
  );
}
