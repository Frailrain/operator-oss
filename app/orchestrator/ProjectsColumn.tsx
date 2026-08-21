"use client";

import { useMemo, useState } from "react";
import { Icon } from "../icons";
import { bucketProjectsByActivity, fmtCost, relTime, sortProjects } from "./format";
import { PROJECT_SORT_LABELS, SEARCH_MIN, type AgentInfo, type ProjectRow, type ProjectSort } from "./types";
import { Popover, ProjectAvatar, SearchBar } from "./shared";

// Footer line under "Your workspace": the real auth state per connected agent,
// from GET /api/agents (which reports the EFFECTIVE billing credential — an
// active API key outranks a stored subscription login; see issue #4).
function agentAuthLine(agents: AgentInfo[]): string {
  const parts = agents
    .filter((a) => a.authenticated)
    .map((a) =>
      a.account?.method === "bedrock"
        ? `${a.label} · Amazon Bedrock`
        : a.account?.method === "api_key" ? `${a.label} · API key` : `${a.label} · ${a.account?.plan ? `${a.account.plan} login` : "subscription"}`,
    );
  return parts.length ? parts.join(", ") : "No agent connected";
}

export function ProjectsColumn({ projects, deprecated, agents, selId, running, width, sort, onSetSort, onSelect, onEdit, onNew, onReorder, onRestore, onCollapse, settingsActive, onOpenSettings, mobile }: {
  projects: ProjectRow[]; deprecated: ProjectRow[]; agents: AgentInfo[]; selId: string | null; running: Set<string>; width: number;
  sort: ProjectSort; onSetSort: (s: ProjectSort) => void;
  onSelect: (id: string) => void; onEdit: (id: string) => void; onNew: () => void;
  onReorder: (ids: string[]) => void; onRestore: (id: string) => void; onCollapse: () => void;
  settingsActive: boolean; onOpenSettings: () => void; mobile?: boolean;
}) {
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [showDeprecated, setShowDeprecated] = useState(false);
  const [query, setQuery] = useState("");
  const [sortOpen, setSortOpen] = useState(false);
  const q = query.trim().toLowerCase();
  // Client-side sort is layered on top of the server's position-ASC list; the
  // sortProjects helper is pure so it's unit-tested against the same shapes.
  const ordered = useMemo(() => sortProjects(projects, sort), [projects, sort]);
  const shown = q ? ordered.filter((p) => p.name.toLowerCase().includes(q) || (p.sub ?? "").toLowerCase().includes(q)) : ordered;
  // Drag-to-reorder only makes sense in manual mode — any other ordering is a
  // derived view over the server's position, so a drop would silently no-op.
  // Disable the draggable attribute AND the drop handlers so nothing wiggles.
  const canDrag = sort === "manual";
  // Recency section headers only render when the active sort asked for them
  // (and we're not showing filtered search hits — search flattens the list).
  const sections = useMemo(
    () => (sort === "activity" && !q ? bucketProjectsByActivity(shown) : null),
    [sort, q, shown],
  );

  const drop = (targetId: string) => {
    if (dragId && dragId !== targetId) {
      const ids = projects.map((p) => p.id);
      const from = ids.indexOf(dragId);
      const to = ids.indexOf(targetId);
      if (from !== -1 && to !== -1) {
        ids.splice(to, 0, ids.splice(from, 1)[0]);
        onReorder(ids);
      }
    }
    setDragId(null);
    setOverId(null);
  };

  const projRow = (p: ProjectRow) => (
    <button
      key={p.id}
      className={`proj ${p.id === selId ? "sel" : ""} ${dragId === p.id ? "dragging" : ""} ${overId === p.id && dragId && dragId !== p.id ? "drag-over" : ""}`}
      onClick={() => onSelect(p.id)}
      onContextMenu={(e) => { e.preventDefault(); onEdit(p.id); }}
      draggable={canDrag}
      onDragStart={canDrag ? (e) => { setDragId(p.id); e.dataTransfer.effectAllowed = "move"; } : undefined}
      onDragOver={canDrag ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (dragId) setOverId(p.id); } : undefined}
      onDrop={canDrag ? (e) => { e.preventDefault(); drop(p.id); } : undefined}
      onDragEnd={canDrag ? () => { setDragId(null); setOverId(null); } : undefined}
      title={canDrag ? "Drag to reorder" : undefined}
    >
      <div className="pic" style={{ background: p.color }}>
        <ProjectAvatar project={p} />
        {p.awaiting_count > 0 && (
          <span className="proj-await" title={`${p.awaiting_count} task${p.awaiting_count !== 1 ? "s" : ""} waiting on your input`}>{p.awaiting_count}</span>
        )}
      </div>
      <div className="pmeta">
        <div className="pname">{p.name}</div>
        <div className="psub">
          {p.task_count} task{p.task_count !== 1 ? "s" : ""}{p.sub ? ` · ${p.sub}` : ""}
          {p.cost_usd > 0 && <span className="psub-cost" title="Total spend across this project's tasks"> · {fmtCost(p.cost_usd)}</span>}
        </div>
      </div>
      <div className="pcount" title={p.last_activity ? `Last touched ${relTime(p.last_activity)}` : "Never touched"}>
        {p.last_activity ? relTime(p.last_activity) : "never"}
      </div>
    </button>
  );

  return (
    <div className="col col-projects" style={{ flexBasis: width }}>
      <div className="col-head">
        <span className="ch-title">Projects</span>
        <span className="spacer" />
        <span style={{ position: "relative", display: "inline-flex" }}>
          <button
            className="icon-btn"
            title={`Sort: ${PROJECT_SORT_LABELS[sort]}`}
            onClick={(e) => { e.stopPropagation(); setSortOpen((s) => !s); }}
          >
            {Icon.sort()}
          </button>
          {sortOpen && (
            <Popover onClose={() => setSortOpen(false)}>
              <div className="pop-sec">Sort by</div>
              {(["manual", "alpha", "needs", "activity"] as ProjectSort[]).map((m) => (
                <div
                  key={m}
                  className="pop-item"
                  onClick={() => { onSetSort(m); setSortOpen(false); }}
                >
                  {PROJECT_SORT_LABELS[m]}
                  {sort === m && <span className="pi-check">{Icon.check()}</span>}
                </div>
              ))}
            </Popover>
          )}
        </span>
        <button className="icon-btn" title="New project" onClick={onNew}>{Icon.plus()}</button>
        {!mobile && <button className="icon-btn" title="Hide projects panel" onClick={onCollapse}>{Icon.chevRight({ style: { transform: "rotate(180deg)" } })}</button>}
      </div>
      {projects.length >= SEARCH_MIN && <SearchBar value={query} onChange={setQuery} placeholder="Search projects…" />}
      <div className="scroll">
        <div className="proj-list">
          {sections
            ? sections.map((sec) => (
                <div key={sec.key} className="proj-sec">
                  <div className="proj-sec-head">{sec.label}</div>
                  {sec.projects.map(projRow)}
                </div>
              ))
            : shown.map(projRow)}
          {q && shown.length === 0 && <div className="search-empty">No projects match “{query.trim()}”.</div>}
          {!q && (
          <button className="proj" style={{ color: "var(--ink-3)" }} onClick={onNew}>
            <div className="pic" style={{ background: "var(--surface-2)", color: "var(--ink-3)", boxShadow: "inset 0 0 0 1px var(--line-2)" }}>{Icon.plus()}</div>
            <div className="pmeta"><div className="pname" style={{ fontWeight: 600, color: "var(--ink-3)" }}>New project</div></div>
          </button>
          )}

          {!q && deprecated.length > 0 && (
            <div className="dep-area">
              <button className="dep-head" onClick={() => setShowDeprecated((s) => !s)} title="Projects you've set aside. Restore one to build on it again.">
                <span className={`dep-chev ${showDeprecated ? "open" : ""}`}>{Icon.chevRight()}</span>
                {Icon.archive()}
                <span className="dep-title">Deprecated</span>
                <span className="dep-count">{deprecated.length}</span>
              </button>
              {showDeprecated && deprecated.map((p) => (
                <div key={p.id} className="proj dep" title={`${p.name} — deprecated. Restore to continue building on it.`}>
                  <div className="pic" style={{ background: p.color }}><ProjectAvatar project={p} /></div>
                  <div className="pmeta">
                    <div className="pname">{p.name}</div>
                    <div className="psub">{p.task_count} task{p.task_count !== 1 ? "s" : ""}{p.sub ? ` · ${p.sub}` : ""}</div>
                  </div>
                  <button className="icon-btn" title={`Restore ${p.name}`} onClick={() => onRestore(p.id)}>{Icon.restore()}</button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="proj-foot">
        <button className={`nav-item${settingsActive ? " active" : ""}`} onClick={onOpenSettings} title="App settings">
          {Icon.gear()} Settings
        </button>
        <div className="user-chip">
          <div className="av">{Icon.bolt()}</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="un">Your workspace</div>
            <div className="ue">{agentAuthLine(agents)}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
