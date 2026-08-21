"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Priority } from "@/lib/types";
import { Icon } from "../icons";
import { jget, jsend } from "./api";
import { relTime, duration, fmtJobCost } from "./format";
import { SLABEL, type ProjectRow, type ProjectSession, type TaskRow, type AgentsBundle, type InternalUsageEstimate } from "./types";
import { agentLabel, defaultAgentFor, findAgent } from "./agents";
import { StatusDot, Skel, ErrNote, ProjectAvatar, PROJECT_ICON_LIST, PROJECT_ICON_RENDER } from "./shared";
import { Modal, BrowseDirButton, PrioritySeg, DepPicker } from "./Modal";
import { GitHubClonePicker } from "./github";
import { Markdown } from "../Markdown";
import { clientFeatures } from "@/lib/features";

// Curated color palette for the accent chip. Kept here (rather than as an env
// var) because the fixed set is a design choice — six warm/muted hues chosen so
// every project in the rail has a distinct-but-tonal identity. In lockstep with
// the palette in NewProjectModal below; add a color in one place, add it in the
// other, so a project's chosen color always survives an edit round-trip.
const PROJECT_COLORS = ["#C2603C", "#3E7CA8", "#6B6F8C", "#5C8C5A", "#9A6E14", "#9E5BA0"];

type AvatarDraft = { kind: "letter" | "icon" | "image"; value: string };

/**
 * The avatar picker (letter | icon | image) shared by New and Edit project
 * modals. Owns its own upload lifecycle: on "image" mode + Choose file, POSTs
 * to /api/projects/<id>/avatar and reports the returned filename back through
 * onChange. In "new project" mode (no id) it defers upload to the parent —
 * `onUpload` is null and the image tab is disabled with an explanatory hint.
 * The three modes agree with the server's avatar_kind whitelist (see
 * lib/projectIcons.ts + PATCH validation).
 */
export function AvatarPicker({ projectId, name, color, avatar, onChange }: {
  projectId?: string | null; name: string; color: string; avatar: AvatarDraft;
  onChange: (a: AvatarDraft) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (f: File) => {
    if (!projectId) return; // guarded by disabled tab; belt+braces
    setBusy(true);
    setErr(null);
    try {
      const fd = new FormData();
      fd.append("file", f);
      const r = await fetch(`/api/projects/${projectId}/avatar`, { method: "POST", body: fd });
      if (!r.ok) {
        const j = await r.json().catch(() => ({}));
        throw new Error(j?.error || `Upload failed (${r.status})`);
      }
      const j = (await r.json()) as { name: string };
      onChange({ kind: "image", value: j.name });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const clearImage = async () => {
    if (!projectId) { onChange({ kind: "letter", value: "" }); return; }
    setBusy(true);
    setErr(null);
    try {
      await fetch(`/api/projects/${projectId}/avatar`, { method: "DELETE" });
      onChange({ kind: "letter", value: "" });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  // Big preview reflecting the current draft. Uses the same ProjectAvatar
  // renderer as the rail so the sample IS the shipping look.
  const previewProject = {
    id: projectId ?? "preview",
    name: name || "?",
    avatar_kind: avatar.kind,
    avatar_value: avatar.value,
  };

  return (
    <div className="field">
      <div className="lab">Avatar</div>
      <div style={{ display: "flex", gap: 14, alignItems: "flex-start" }}>
        <div style={{
          width: 56, height: 56, borderRadius: 14, background: color, color: "#fff",
          display: "grid", placeItems: "center", flex: "0 0 auto", position: "relative",
          fontFamily: "var(--mono)", fontWeight: 700, fontSize: 22, letterSpacing: "-.02em",
        }}>
          <ProjectAvatar project={previewProject} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="seg" style={{ marginBottom: 8 }}>
            <button className={avatar.kind === "letter" ? "on" : ""} onClick={() => onChange({ kind: "letter", value: "" })}>Letter</button>
            <button className={avatar.kind === "icon" ? "on" : ""} onClick={() => onChange({ kind: "icon", value: avatar.kind === "icon" && avatar.value ? avatar.value : PROJECT_ICON_LIST[0] })}>Icon</button>
            <button className={avatar.kind === "image" ? "on" : ""} disabled={!projectId} onClick={() => { if (projectId) fileRef.current?.click(); }} title={projectId ? "Upload a square image (PNG / JPG / GIF / WebP, ≤ 2 MB)" : "Save the project first — image uploads need an id"}>Image</button>
          </div>
          {avatar.kind === "icon" && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {PROJECT_ICON_LIST.map((k) => (
                <button
                  key={k}
                  onClick={() => onChange({ kind: "icon", value: k })}
                  title={k}
                  style={{
                    width: 34, height: 34, borderRadius: 8,
                    background: avatar.value === k ? color : "var(--surface-2)",
                    color: avatar.value === k ? "#fff" : "var(--ink-2)",
                    border: `1px solid ${avatar.value === k ? color : "var(--line-2)"}`,
                    display: "grid", placeItems: "center", cursor: "pointer",
                  }}
                >
                  <span style={{ display: "inline-flex", width: 18, height: 18 }}>{PROJECT_ICON_RENDER[k]()}</span>
                </button>
              ))}
            </div>
          )}
          {avatar.kind === "image" && projectId && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <button className="btn btn-line btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>
                {Icon.clip()} {busy ? "Uploading…" : avatar.value ? "Replace image" : "Choose image"}
              </button>
              {avatar.value && (
                <button className="btn btn-ghost btn-sm" disabled={busy} onClick={clearImage}>
                  {Icon.x()} Remove image
                </button>
              )}
              <span className="hlp" style={{ margin: 0 }}>Square looks best. PNG / JPG / GIF / WebP, ≤ 2 MB.</span>
            </div>
          )}
          {avatar.kind === "letter" && (
            <div className="hlp" style={{ margin: 0 }}>Shows the first letter of the name on the accent color.</div>
          )}
          {err && <ErrNote style={{ marginTop: 8 }}>{err}</ErrNote>}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/gif,image/webp"
            style={{ display: "none" }}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) { void upload(f); } e.target.value = ""; }}
          />
        </div>
      </div>
    </div>
  );
}

// Reusable accent-color swatch row — same six swatches as NewProjectModal, so
// picking a color in the edit modal produces the identical visual footprint.
function ColorSwatches({ value, onChange }: { value: string; onChange: (c: string) => void }) {
  return (
    <div style={{ display: "flex", gap: 9 }}>
      {PROJECT_COLORS.map((c) => (
        <button key={c} onClick={() => onChange(c)} style={{
          width: 34, height: 34, borderRadius: 9, background: c,
          outline: value === c ? "2px solid var(--ink)" : "none", outlineOffset: 2,
          border: "none", cursor: "pointer",
        }} />
      ))}
    </div>
  );
}

// Segmented agent picker (Claude Code / Codex …). Hidden when only one agent is
// registered — nothing to choose. An unauthenticated agent is still selectable
// (you can create a not-started task and connect later) but flagged, with a
// Connect CTA that jumps to the setup wizard.
export function AgentPicker({ agents, value, onChange, onConnect, help, label = "Agent" }: {
  agents: AgentsBundle; value: string; onChange: (id: string) => void; onConnect?: () => void; help?: string; label?: string;
}) {
  if (agents.agents.length <= 1) return null;
  const sel = findAgent(agents, value);
  return (
    <div className="field">
      <div className="lab">{label}</div>
      <div className="seg" style={{ flexWrap: "wrap" }}>
        {agents.agents.map((a) => (
          <button key={a.id} className={a.id === value ? "on" : ""} onClick={() => onChange(a.id)}
            title={a.authenticated ? `Run on ${a.label}` : `${a.label} isn't connected yet`}>
            {a.label}{!a.authenticated && <span className="opt"> · not connected</span>}
          </button>
        ))}
      </div>
      {sel && !sel.authenticated ? (
        <div className="hlp" style={{ color: "var(--amber)", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span>{sel.label} isn’t connected — connect it before starting a session.</span>
          {onConnect && <button className="btn btn-line btn-sm" onClick={onConnect}>Connect {sel.label}</button>}
        </div>
      ) : (
        <div className="hlp">{help ?? "Can be changed until the task's first session starts."}</div>
      )}
    </div>
  );
}

export function NewTaskModal({ project, agents, tasks, onClose, onCreate, onOpenSetup }: { project: ProjectRow; agents: AgentsBundle; tasks: TaskRow[]; onClose: () => void; onCreate: (i: { title: string; desc: string; priority: Priority; agent: string; startNow: boolean; sendContext: boolean; depends_on: string[]; auto_start: boolean }) => void; onOpenSetup?: () => void }) {
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [priority, setPriority] = useState<Priority>("med");
  const [agent, setAgent] = useState(() => defaultAgentFor(agents, project.default_agent));
  const [startNow, setStartNow] = useState(false);
  const [sendContext, setSendContext] = useState(project.send_context !== 0);
  const [deps, setDeps] = useState<string[]>([]);
  const [autoStart, setAutoStart] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  // The bundle can arrive after mount; adopt the resolved default until the user picks.
  const touched = useRef(false);
  useEffect(() => { if (!touched.current) setAgent(defaultAgentFor(agents, project.default_agent)); }, [agents, project.default_agent]);
  const pickAgent = (id: string) => { touched.current = true; setAgent(id); };
  const can = title.trim().length > 0;
  // A task with unfinished blockers can't start now, so the two options are exclusive.
  const blocked = deps.some((id) => tasks.find((t) => t.id === id)?.status !== "done");
  // Can't launch a session on an agent that isn't signed in — but the task can
  // still be created (not started) and started once the agent is connected.
  const selAgent = findAgent(agents, agent);
  const agentReady = selAgent ? selAgent.authenticated : true;
  const canStart = !blocked && agentReady;
  const create = () => can && onCreate({ title: title.trim(), desc: desc.trim(), priority, agent, startNow: startNow && canStart, sendContext, depends_on: deps, auto_start: autoStart && deps.length > 0 });
  return (
    <Modal title="New task" sub={`${project.name} · title + description define ${agentLabel(agents, agent)}'s task context`} onClose={onClose}
      footer={<>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: !canStart ? "var(--ink-4)" : "var(--ink-2)", cursor: !canStart ? "not-allowed" : "pointer" }}
          title={blocked ? "Can't start now — this task is blocked by unfinished tasks" : !agentReady ? `Connect ${selAgent?.label} to start a session` : undefined}>
          <input type="checkbox" checked={startNow && canStart} disabled={!canStart} onChange={(e) => setStartNow(e.target.checked)} /> Start session immediately
        </label>
        <span className="spacer" />
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-accent" disabled={!can} onClick={create}>{Icon.plus()} Create task</button>
      </>}>
      <div className="field">
        <div className="lab">Title</div>
        <input ref={ref} type="text" value={title} placeholder="e.g. Add rate-limiting to auth endpoints"
          onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && can) create(); }} />
      </div>
      <div className="field">
        <div className="lab">Description <span className="opt">— what to do</span></div>
        <textarea value={desc} placeholder="Describe the feature or task. The agent receives this in its injected task context." onChange={(e) => setDesc(e.target.value)} />
        {sendContext && <div className="hlp">Project context is prepended automatically — no need to restate the stack or conventions.</div>}
        <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: 12.5, color: "var(--ink-2)", cursor: "pointer" }}
          title="Uncheck to start this task's sessions without the saved project context. Task details and orchestrator tools are always included.">
          <input type="checkbox" checked={sendContext} onChange={(e) => setSendContext(e.target.checked)} />
          Send saved project context to the agent
        </label>
      </div>
      <AgentPicker agents={agents} value={agent} onChange={pickAgent} onConnect={onOpenSetup} />
      <div className="field">
        <div className="lab">Priority</div>
        <PrioritySeg value={priority} onChange={setPriority} />
      </div>
      <DepPicker candidates={tasks} value={deps} onChange={setDeps} autoStart={autoStart} onAutoStart={setAutoStart} />
    </Modal>
  );
}

export function EditTaskModal({ task, tasks, agents, onClose, onSave, onDelete, onOpenSetup }: { task: TaskRow; tasks: TaskRow[]; agents: AgentsBundle; onClose: () => void; onSave: (id: string, patch: { title: string; description: string; priority: Priority; agent?: string; depends_on: string[]; auto_start: boolean }) => void; onDelete: (id: string) => void; onOpenSetup?: () => void }) {
  const [title, setTitle] = useState(task.title);
  const [desc, setDesc] = useState(task.description);
  const [priority, setPriority] = useState<Priority>(task.priority);
  const [agent, setAgent] = useState(task.agent);
  const [deps, setDeps] = useState<string[]>(task.depends_on ?? []);
  const [autoStart, setAutoStart] = useState(!!task.auto_start);
  const [confirmDel, setConfirmDel] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const can = title.trim().length > 0;
  const canChangeAgent = task.started === 0 && task.running === 0;
  const candidates = useMemo(() => tasks.filter((t) => t.id !== task.id), [tasks, task.id]);
  const save = () => can && onSave(task.id, { title: title.trim(), description: desc.trim(), priority, agent: canChangeAgent ? agent : undefined, depends_on: deps, auto_start: autoStart && deps.length > 0 });
  return (
    <Modal title="Edit task" sub="Title + description define the agent's task context" onClose={onClose}
      footer={<>
        {confirmDel ? (
          <button className="btn-danger on" onClick={() => onDelete(task.id)} title="Permanently remove this task, its session and worktree">{Icon.x()} Delete task permanently</button>
        ) : (
          <button className="btn-danger" onClick={() => setConfirmDel(true)}>{Icon.x()} Delete task</button>
        )}
        <span className="spacer" />
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-accent" disabled={!can} onClick={save}>{Icon.check()} Save changes</button>
      </>}>
      <div className="field">
        <div className="lab">Title</div>
        <input ref={ref} type="text" value={title} placeholder="e.g. Add rate-limiting to auth endpoints"
          onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && can) save(); }} />
      </div>
      <div className="field">
        <div className="lab">Description <span className="opt">— what to do</span></div>
        <textarea value={desc} placeholder="Describe the feature or task. This is the body of the prompt the agent starts with." onChange={(e) => setDesc(e.target.value)} />
        {task.started === 1 ? (
          <div className="hlp">Already sent to the agent — edits here update the task record and any future sessions, not the running one.</div>
        ) : (
          <div className="hlp">Project context is prepended automatically — no need to restate the stack or conventions.</div>
        )}
      </div>
      {canChangeAgent && <AgentPicker agents={agents} value={agent} onChange={setAgent} onConnect={onOpenSetup} />}
      <div className="field">
        <div className="lab">Priority</div>
        <PrioritySeg value={priority} onChange={setPriority} />
      </div>
      <DepPicker candidates={candidates} value={deps} onChange={setDeps} autoStart={autoStart} onAutoStart={setAutoStart} />
      {confirmDel && (
        <div className="hlp" style={{ color: "var(--red)", marginTop: 16 }}>
          This permanently removes “{task.title}”, its agent session and git worktree from the orchestrator. Any unmerged work in the worktree is discarded.
        </div>
      )}
    </Modal>
  );
}

// Two-step confirm to delete a task from the kebab / overflow menus (task list
// row + session view header). Same danger button pattern and copy as the delete
// affordance inside EditTaskModal — the modal exists because those menus are the
// only entry point once a task has a live session and TaskHero/Edit unmounts.
export function DeleteTaskModal({ task, onClose, onDelete }: { task: TaskRow; onClose: () => void; onDelete: (id: string) => void }) {
  const [confirmDel, setConfirmDel] = useState(false);
  return (
    <Modal title="Delete task" sub={task.title} onClose={onClose}
      footer={<>
        {confirmDel ? (
          <button className="btn-danger on" onClick={() => onDelete(task.id)} title="Permanently remove this task, its session and worktree">{Icon.x()} Delete task permanently</button>
        ) : (
          <button className="btn-danger" onClick={() => setConfirmDel(true)}>{Icon.x()} Delete task</button>
        )}
        <span className="spacer" />
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
      </>}>
      {confirmDel ? (
        <div className="hlp" style={{ color: "var(--red)" }}>
          This permanently removes “{task.title}”, its agent session and git worktree from the orchestrator. Any unmerged work in the worktree is discarded.
        </div>
      ) : (
        <div className="hlp">
          Delete “{task.title}” from this project? Its agent session and git worktree will be torn down.
        </div>
      )}
    </Modal>
  );
}

// Mirror of the server's RefreshState (lib/contextRefresh.ts) — the detached
// "Refresh with AI" job state the modal polls.
type RefreshState = { status: "idle" | "running" | "done" | "error"; draft: string; error: string; started_at: number; estimate?: InternalUsageEstimate | null };

export function ContextModal({ project, agents, onSetDefaultAgent, onClose, onSave, onDelete, onDeprecate }: { project: ProjectRow; agents: AgentsBundle; onSetDefaultAgent: (agent: string) => void; onClose: () => void; onSave: (p: { name: string; sub: string; color: string; avatar_kind: "letter" | "icon" | "image"; avatar_value: string; context: string; send_context: number; repo_path: string; branch: string; dev_command: string; setup_command: string; test_command: string }) => void; onDelete: () => void; onDeprecate: () => void }) {
  const [name, setName] = useState(project.name);
  const [sub, setSub] = useState(project.sub);
  const [color, setColor] = useState(project.color);
  const [avatar, setAvatar] = useState<AvatarDraft>({ kind: project.avatar_kind, value: project.avatar_value });
  const [context, setContext] = useState(project.context);
  const [sendContext, setSendContext] = useState(project.send_context !== 0);
  const [repo, setRepo] = useState(project.repo_path);
  const [branch, setBranch] = useState(project.branch);
  const [devCmd, setDevCmd] = useState(project.dev_command);
  const [setupCmd, setSetupCmd] = useState(project.setup_command);
  const [testCmd, setTestCmd] = useState(project.test_command);
  const [confirmDel, setConfirmDel] = useState(false);
  const showServices = clientFeatures().services;
  // AI context refresh: let Claude read the repo and draft fresh context. The
  // draft now runs as a DETACHED server-side job (it can take minutes and must
  // survive sleep/reload), so the client starts it and polls for the result
  // rather than holding one long request open. The drafted text replaces the
  // textarea but isn't saved until Save — we stash the prior text for Undo.
  const [refreshing, setRefreshing] = useState(false);
  const [refreshErr, setRefreshErr] = useState<string | null>(null);
  const [prevContext, setPrevContext] = useState<string | null>(null);
  const [refreshEstimate, setRefreshEstimate] = useState<InternalUsageEstimate | null>(null);
  // Edit vs. rendered-markdown preview of the context. Refreshing forces edit
  // (the textarea shows the disabled/loading state).
  const [preview, setPreview] = useState(false);
  const showPreview = preview && !refreshing;

  // Latest edited context, read inside async handlers without making them
  // depend on `context` (which would churn the polling effect / stale-close it).
  const contextRef = useRef(context);
  contextRef.current = context;
  // started_at of the job whose result we've already applied — so a draft is
  // consumed exactly once even if a POST reply and a poll tick race.
  const appliedRef = useRef(0);

  const ackRefresh = useCallback(() => {
    jsend(`/api/projects/${project.id}/refresh-context`, "DELETE").catch(() => {});
  }, [project.id]);

  // Fold a polled job state into the UI. Idempotent: applies a finished draft at
  // most once, then acks it so it doesn't resurface on the next modal open.
  const handleState = useCallback((s: RefreshState) => {
    setRefreshEstimate(s.estimate ?? null);
    if (s.status === "running") { setRefreshing(true); return; }
    if (s.started_at && appliedRef.current !== s.started_at) {
      if (s.status === "done" && s.draft) {
        appliedRef.current = s.started_at;
        setPrevContext(contextRef.current);
        setContext(s.draft);
        setRefreshErr(null);
        ackRefresh();
      } else if (s.status === "error") {
        appliedRef.current = s.started_at;
        setRefreshErr(s.error || "refresh failed");
        ackRefresh();
      }
    }
    setRefreshing(false);
  }, [ackRefresh]);

  // On open, reconnect to whatever the server has: a still-running job, or a
  // draft/error left from a job that finished while the modal was closed.
  useEffect(() => {
    let alive = true;
    jget<RefreshState>(`/api/projects/${project.id}/refresh-context`)
      .then((s) => { if (alive) handleState(s); })
      .catch(() => {});
    return () => { alive = false; };
  }, [project.id, handleState]);

  // While a job runs, poll for its result. Stops when refreshing flips false
  // (terminal state) or the modal unmounts — the job keeps running server-side.
  useEffect(() => {
    if (!refreshing) return;
    const t = setInterval(() => {
      jget<RefreshState>(`/api/projects/${project.id}/refresh-context`).then(handleState).catch(() => {});
    }, 2500);
    return () => clearInterval(t);
  }, [refreshing, project.id, handleState]);

  const refreshContext = async () => {
    if (refreshing) return;
    setRefreshErr(null);
    setRefreshing(true);
    try {
      handleState(await jsend<RefreshState>(`/api/projects/${project.id}/refresh-context`, "POST"));
    } catch (e) {
      let msg = e instanceof Error ? e.message : String(e);
      try { const j = JSON.parse(msg); if (j?.error) msg = j.error; } catch { /* not JSON — show raw */ }
      setRefreshErr(msg);
      setRefreshing(false);
    }
  };

  return (
    <Modal title="Edit project" sub={`${project.name} · identity, avatar, and context prepended to every task`} onClose={onClose} width={620}
      footer={<>
        {confirmDel ? (
          <button className="btn-danger on" onClick={onDelete} title="Permanently remove this project, its tasks and chat history">{Icon.x()} Delete {project.name} permanently</button>
        ) : (
          <>
            <button className="btn-danger" onClick={() => setConfirmDel(true)}>{Icon.x()} Delete project</button>
            <button className="btn btn-line" onClick={onDeprecate} title="Hide this project under the sidebar's deprecated area. Nothing is deleted — restore it any time.">{Icon.archive()} Deprecate</button>
          </>
        )}
        <span className="spacer" />
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-accent" onClick={() => onSave({ name, sub, color, avatar_kind: avatar.kind, avatar_value: avatar.value, context, send_context: sendContext ? 1 : 0, repo_path: repo, branch, dev_command: devCmd, setup_command: setupCmd, test_command: testCmd })}>{Icon.check()} Save</button>
      </>}>
      <div style={{ display: "flex", gap: 14 }}>
        <div className="field" style={{ flex: 1 }}>
          <div className="lab">Project name</div>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field" style={{ flex: "0 0 170px" }}>
          <div className="lab">Tagline</div>
          <input type="text" value={sub} placeholder="e.g. email client" onChange={(e) => setSub(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <div className="lab">Accent color</div>
        <ColorSwatches value={color} onChange={setColor} />
      </div>
      <AvatarPicker projectId={project.id} name={name} color={color} avatar={avatar} onChange={setAvatar} />
      <div className="field">
        <div className="lab ctx-lab">
          <span>What we&apos;re building</span>
          <div className="ctx-actions">
            {prevContext != null && !refreshing && (
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => { setContext(prevContext); setPrevContext(null); }}
                title="Restore the context from before the AI refresh"
              >Undo</button>
            )}
            <button
              className={`btn btn-line btn-sm${showPreview ? " on" : ""}`}
              onClick={() => setPreview((p) => !p)}
              disabled={refreshing}
              title="Toggle a rendered-markdown preview"
            >{Icon.doc()} {showPreview ? "Edit" : "Preview"}</button>
            <button
              className="btn btn-line btn-sm"
              onClick={refreshContext}
              disabled={refreshing || !repo}
              title={repo ? "Let an agent read the repo and draft fresh context. Review and edit before saving." : "Set a working directory first"}
            >{Icon.spark()} {refreshing ? "Reading the repo…" : "Refresh with AI"}</button>
            {refreshEstimate && !refreshing && (
              <span className="job-cost-hint">
                {refreshEstimate.source === "project_latest" ? "Last run used" : "Typical run uses"} {fmtJobCost(refreshEstimate)}
              </span>
            )}
          </div>
        </div>
        {showPreview ? (
          <div className={`md-preview${context.trim() ? "" : " empty"}`} style={{ minHeight: 150, maxHeight: 320 }}>
            {context.trim() ? <Markdown>{context}</Markdown> : "Nothing to preview yet."}
          </div>
        ) : (
          <textarea style={{ minHeight: 150 }} value={context} disabled={refreshing} onChange={(e) => setContext(e.target.value)} />
        )}
        {refreshErr ? (
          <ErrNote style={{ marginTop: 7 }} onRetry={refreshContext} retryLabel="Try again">{refreshErr}</ErrNote>
        ) : refreshing ? (
          <div className="hlp" style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span className="typing"><i /><i /><i /></span>
            Exploring {repo.split("/").pop() || "the repo"} to draft fresh context — this can take a minute.
          </div>
        ) : prevContext != null ? (
          <div className="hlp">Drafted from the repo. Review and edit it, then Save — or Undo to revert.</div>
        ) : (
          <div className="hlp">Be specific about stack, conventions, and constraints. Every task in this project inherits it.</div>
        )}
        <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: 12.5, color: "var(--ink-2)", cursor: "pointer" }}>
          <input type="checkbox" checked={sendContext} onChange={(e) => setSendContext(e.target.checked)} />
          Include this context in new agent sessions
        </label>
        {!sendContext && (
          <div className="hlp">New tasks will start without the saved context (task details and orchestrator tools are still included). Each task can override this when it starts.</div>
        )}
      </div>
      <div style={{ display: "flex", gap: 14 }}>
        <div className="field" style={{ flex: 1, marginBottom: 0 }}>
          <div className="lab">{Icon.folder()} Working dir <span className="opt">— required to run tasks</span></div>
          <div style={{ display: "flex", gap: 8 }}>
            <input type="text" className="ctx-mono" style={{ flex: 1, minWidth: 0 }} value={repo} placeholder="/Users/you/code/project" onChange={(e) => setRepo(e.target.value)} />
            <BrowseDirButton initial={repo} onPick={setRepo} />
          </div>
        </div>
        <div className="field" style={{ flex: "0 0 170px", marginBottom: 0 }}>
          <div className="lab">{Icon.git()} Branch</div>
          <input type="text" className="ctx-mono" value={branch} onChange={(e) => setBranch(e.target.value)} />
        </div>
      </div>
      <div style={{ marginTop: 14 }}>
        <AgentPicker
          agents={agents} value={project.default_agent} onChange={onSetDefaultAgent}
          label="Default agent for new tasks"
          help="New tasks in this project default to this agent. Existing tasks keep the agent they were created with."
        />
      </div>
      {showServices && (
        <div className="field" style={{ marginTop: 14 }}>
          <div className="lab ctx-lab">
            <span>{Icon.sliders()} Services</span>
            <span className="opt" style={{ fontWeight: 400 }}>port <code className="ctx-mono">{project.port || "—"}</code> injected as <code className="ctx-mono">PORT</code></span>
          </div>
          <div className="hlp" style={{ marginTop: 0, marginBottom: 8 }}>
            The orchestrator supervises these in {repo ? repo.split("/").pop() : "the working dir"} — start/stop them from the Services panel; they outlive the tab.
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <label className="svc-cfg-row">
              <span className="svc-cfg-lab">Dev server</span>
              <input type="text" className="ctx-mono" value={devCmd} placeholder="npm run dev" onChange={(e) => setDevCmd(e.target.value)} />
            </label>
            <label className="svc-cfg-row">
              <span className="svc-cfg-lab">Setup <span className="opt">— optional</span></span>
              <input type="text" className="ctx-mono" value={setupCmd} placeholder="npm install" onChange={(e) => setSetupCmd(e.target.value)} />
            </label>
            <label className="svc-cfg-row">
              <span className="svc-cfg-lab">Test <span className="opt">— optional</span></span>
              <input type="text" className="ctx-mono" value={testCmd} placeholder="npm test" onChange={(e) => setTestCmd(e.target.value)} />
            </label>
          </div>
        </div>
      )}
      {confirmDel && (
        <div className="hlp" style={{ color: "var(--red)", marginTop: 16 }}>
          This permanently removes “{project.name}”, its tasks and chat history from the orchestrator. Your code on disk{repo ? ` in ${repo}` : ""} is not touched.
        </div>
      )}
    </Modal>
  );
}

export function SessionsModal({ project, onClose, onJump }: { project: ProjectRow; onClose: () => void; onJump: (taskId: string) => void }) {
  const [sessions, setSessions] = useState<ProjectSession[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    setSessions(null);
    jget<ProjectSession[]>(`/api/projects/${project.id}/sessions`)
      .then(setSessions)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [project.id]);
  useEffect(() => { load(); }, [load]);

  const total = sessions?.length ?? 0;
  return (
    <Modal
      title="Sessions"
      sub={`every agent session run under ${project.name}${sessions ? ` · ${total} total` : ""}`}
      onClose={onClose}
      width={640}
    >
      {error && <ErrNote onRetry={load}>Couldn&apos;t load sessions: {error}</ErrNote>}
      {!sessions && !error && (
        // Skeleton mirroring the session rows below, so the modal doesn't reflow
        // when the real list lands.
        <div className="skel-list" aria-hidden>
          {[52, 38, 46].map((w, i) => (
            <div key={i} className="task" style={{ cursor: "default", marginBottom: 0 }}>
              <div className="task-top">
                <Skel w={9} h={9} r="50%" />
                <Skel w={`${w}%`} h={12} />
                <span style={{ flex: 1 }} />
                <Skel w={70} h={10} />
              </div>
              <div className="task-foot">
                <Skel w={150} h={9} />
              </div>
            </div>
          ))}
        </div>
      )}
      {sessions && total === 0 && (
        <div className="empty" style={{ padding: "24px 8px" }}>
          <div className="e-t">No sessions yet</div>
          <div className="e-s">Start a task to open the project&apos;s first agent session.</div>
        </div>
      )}
      {sessions && total > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {sessions.map((s) => (
            <button
              key={s.id}
              className="task"
              style={{ textAlign: "left", width: "100%" }}
              onClick={() => onJump(s.task_id)}
              title="Open this task"
            >
              <div className="task-top">
                <StatusDot status={s.task_status} running={!s.ended_at} />
                <span className="ttitle">{s.task_title}</span>
                <span className="slabel">Session {s.generation}</span>
              </div>
              <div className="task-foot">
                <span className="activity">{relTime(s.started_at)} · {duration(s.started_at, s.ended_at)} · {s.message_count} msg{s.message_count !== 1 ? "s" : ""}</span>
                <span className="spacer" />
                {s.claude_session_id ? (
                  <span className="activity ctx-mono" title={s.claude_session_id} style={{ fontSize: 11, opacity: 0.7 }}>
                    {s.claude_session_id.slice(0, 8)}
                  </span>
                ) : (
                  <span className="activity" style={{ opacity: 0.5 }}>no session id</span>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}

export function NewProjectModal({ onClose, onCreate, onOpenImport }: { onClose: () => void; onCreate: (i: { name: string; sub: string; color: string; context: string; repo_path: string; branch?: string; avatar_kind?: "letter" | "icon"; avatar_value?: string }) => void | Promise<void>; onOpenImport?: () => void }) {
  const [name, setName] = useState("");
  const [sub, setSub] = useState("");
  const [context, setContext] = useState("");
  const [repo, setRepo] = useState("");
  const [color, setColor] = useState(PROJECT_COLORS[0]);
  // Only letter + icon at create time — an image upload needs a project id, so
  // it's deferred to the Edit surface (the picker there disables the image tab
  // until a project exists). Users who want an image just save first, then edit.
  const [avatar, setAvatar] = useState<AvatarDraft>({ kind: "letter", value: "" });
  const showImport = clientFeatures().folderImport && !!onOpenImport;
  // Where the code comes from: a local folder — existing repo or greenfield —
  // or a clone of one of the user's GitHub repos (the onboarding path).
  const [mode, setMode] = useState<"fresh" | "clone">("fresh");
  const [cloneSpec, setCloneSpec] = useState(""); // owner/repo or pasted URL
  const [cloning, setCloning] = useState(false);
  const [cloneErr, setCloneErr] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  const ok = name.trim().length > 0 && !cloning && (mode === "fresh" || cloneSpec.trim().length > 0);

  const submit = async () => {
    if (!ok) return;
    // 'image' isn't reachable at create time — no project id to upload against —
    // so narrow to the two kinds POST /api/projects actually accepts.
    const createAvatar: { avatar_kind?: "icon"; avatar_value?: string } =
      avatar.kind === "icon" ? { avatar_kind: "icon", avatar_value: avatar.value } : {};
    const base = {
      name: name.trim(), sub: sub.trim() || "app", color, context: context.trim(),
      ...createAvatar,
    };
    if (mode === "fresh") { await onCreate({ ...base, repo_path: repo.trim() }); return; }
    // Clone first; only create the project once the repo actually landed.
    setCloning(true);
    setCloneErr(null);
    try {
      const r = await jsend<{ path: string; branch: string }>("/api/github/clone", "POST", { repo: cloneSpec.trim() });
      await onCreate({ ...base, repo_path: r.path, branch: r.branch });
    } catch (e) {
      setCloneErr(e instanceof Error ? e.message : String(e));
      setCloning(false);
    }
  };

  return (
    <Modal title="New project" sub="each project is a separate app you're building" onClose={onClose}
      footer={<>
        {cloneErr && <span className="hlp" style={{ color: "var(--red)", margin: 0 }}>⚠ {cloneErr}</span>}
        <span className="spacer" />
        <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button className="btn btn-accent" disabled={!ok} onClick={submit}>
          {Icon.plus()} {mode === "clone" ? (cloning ? "Cloning…" : "Clone & create") : "Create project"}
        </button>
      </>}>
      <div style={{ display: "flex", gap: 14 }}>
        <div className="field" style={{ flex: 1 }}>
          <div className="lab">Project name</div>
          <input ref={ref} type="text" value={name} placeholder="e.g. Northwind" onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field" style={{ flex: "0 0 150px" }}>
          <div className="lab">Tagline</div>
          <input type="text" value={sub} placeholder="email client" onChange={(e) => setSub(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <div className="lab">Accent color</div>
        <ColorSwatches value={color} onChange={setColor} />
      </div>
      <AvatarPicker projectId={null} name={name} color={color} avatar={avatar} onChange={setAvatar} />
      <div className="field">
        <div className="lab">{Icon.folder()} Code</div>
        <div className="seg">
          <button className={mode === "fresh" ? "on" : ""} onClick={() => setMode("fresh")}>Local folder</button>
          <button className={mode === "clone" ? "on" : ""} onClick={() => setMode("clone")}>{Icon.github()} Clone from GitHub</button>
          {showImport && (
            <button onClick={onOpenImport} title="Scan a parent folder for existing git repos and import them">{Icon.folder()} Import from folder</button>
          )}
        </div>
      </div>
      {mode === "fresh" ? (
        <div className="field">
          <div className="lab">Working dir <span className="opt">— pick an existing repo or folder, or leave blank to start fresh and add one later</span></div>
          <div style={{ display: "flex", gap: 8 }}>
            <input type="text" className="ctx-mono" style={{ flex: 1, minWidth: 0 }} value={repo} placeholder="/Users/you/code/project" onChange={(e) => setRepo(e.target.value)} />
            <BrowseDirButton initial={repo} onPick={setRepo} />
          </div>
        </div>
      ) : (
        <GitHubClonePicker
          value={cloneSpec}
          onChange={(spec, shortName) => {
            setCloneSpec(spec);
            // Picking a repo names the project after it (only if still unnamed).
            if (shortName && !name.trim()) setName(shortName);
          }}
        />
      )}
      <div className="field">
        <div className="lab">What we&apos;re building <span className="opt">— optional, can add later</span></div>
        <textarea value={context} placeholder="Description, stack, conventions…" onChange={(e) => setContext(e.target.value)} />
      </div>
    </Modal>
  );
}

// One row of the folder-import scan result. Mirrors the ScanHit type on the
// server (lib/folderImport.ts).
type ScanHit = { path: string; name: string; has_git: boolean; default_branch: string; already_registered: boolean; reason?: string };
type ScanResult = { root: string; hits: ScanHit[]; capped: boolean };
type BulkResult = { path: string; ok: boolean; project_id?: string; error?: string };
type BulkResponse = { results: BulkResult[]; created: number; attempted: number };

// Two-step "Import from folder" modal (gated by ORCH_FEATURE_FOLDER_IMPORT).
// Step 1: pick a parent folder and scan for git repos. Step 2: review the
// found repos as a checkbox list and bulk-import. Already-registered and
// unimportable rows are visible but disabled, with their reason inline —
// per the brief, so the user sees the full picture without silent drops.
export function ImportFolderModal({ onClose, onImport, defaultRoot }: { onClose: () => void; onImport: (rows: { path: string; branch?: string; name?: string }[]) => Promise<BulkResponse>; defaultRoot: string }) {
  const [root, setRoot] = useState(defaultRoot);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanErr, setScanErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState<BulkResponse | null>(null);

  const importable = (h: ScanHit) => h.has_git && !h.already_registered && !h.reason;

  const doScan = async () => {
    if (!root.trim() || scanning) return;
    setScanning(true);
    setScanErr(null);
    setScan(null);
    setSelected(new Set());
    setImportResult(null);
    try {
      const r = await jsend<ScanResult>("/api/projects/scan", "POST", { root: root.trim() });
      setScan(r);
      // Pre-check importable + unregistered rows so the user's next click is Import.
      const preset = new Set<string>();
      for (const h of r.hits) if (importable(h)) preset.add(h.path);
      setSelected(preset);
    } catch (e) {
      setScanErr(e instanceof Error ? e.message : String(e));
    } finally {
      setScanning(false);
    }
  };

  const toggle = (p: string) => setSelected((prev) => {
    const n = new Set(prev);
    if (n.has(p)) n.delete(p); else n.add(p);
    return n;
  });

  const doImport = async () => {
    if (!scan || importing) return;
    const rows = scan.hits
      .filter((h) => selected.has(h.path) && importable(h))
      .map((h) => ({ path: h.path, branch: h.default_branch || "main", name: h.name }));
    if (rows.length === 0) return;
    setImporting(true);
    try {
      const res = await onImport(rows);
      setImportResult(res);
      // If everything succeeded, close automatically — the caller has selected
      // the first new project so there's nothing left to see here.
      if (res.results.every((r) => r.ok)) onClose();
    } catch (e) {
      setImportResult({
        results: rows.map((r) => ({ path: r.path, ok: false, error: e instanceof Error ? e.message : String(e) })),
        created: 0,
        attempted: rows.length,
      });
    } finally {
      setImporting(false);
    }
  };

  const selectedImportableCount = scan
    ? scan.hits.filter((h) => selected.has(h.path) && importable(h)).length
    : 0;

  const errByPath = new Map<string, string>();
  if (importResult) for (const r of importResult.results) if (!r.ok && r.error) errByPath.set(r.path, r.error);

  return (
    <Modal title="Import from folder" sub="scan a parent folder for git repos and bulk-create projects" onClose={onClose} width={640}
      footer={<>
        <span className="spacer" />
        <button className="btn btn-ghost" onClick={onClose}>{scan ? "Done" : "Cancel"}</button>
        {scan && (
          <button className="btn btn-accent" disabled={importing || selectedImportableCount === 0} onClick={doImport}>
            {Icon.plus()} {importing ? "Importing…" : `Import ${selectedImportableCount} project${selectedImportableCount !== 1 ? "s" : ""}`}
          </button>
        )}
      </>}>
      <div className="field">
        <div className="lab">{Icon.folder()} Parent folder to scan</div>
        <div style={{ display: "flex", gap: 8 }}>
          <input type="text" className="ctx-mono" style={{ flex: 1, minWidth: 0 }} value={root}
            placeholder="/Users/you/dev"
            onChange={(e) => setRoot(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") doScan(); }} />
          <BrowseDirButton initial={root} onPick={setRoot} />
          <button className="btn btn-accent" style={{ flex: "none" }} disabled={!root.trim() || scanning} onClick={doScan}>
            {scanning ? "Scanning…" : "Scan"}
          </button>
        </div>
        <div className="hlp">Walks up to three levels deep, stops at the first .git per subtree, skips node_modules / hidden dirs.</div>
      </div>
      {scanErr && <ErrNote onRetry={doScan}>{scanErr}</ErrNote>}
      {scan && (
        <div className="field">
          <div className="lab">
            Found {scan.hits.length} repo{scan.hits.length !== 1 ? "s" : ""}
            {scan.capped && <span className="opt"> — capped at 200; narrow the root to see the rest</span>}
          </div>
          {scan.hits.length === 0 ? (
            <div className="hlp">No git repos found under this folder.</div>
          ) : (
            <div className="dep-list" style={{ maxHeight: 340, overflowY: "auto" }}>
              {scan.hits.map((h) => {
                const dis = !importable(h);
                const importErr = errByPath.get(h.path);
                const status = h.already_registered ? "already registered"
                  : h.reason ? h.reason
                  : `branch: ${h.default_branch || "main"}`;
                return (
                  <label key={h.path} className={`dep-row ${selected.has(h.path) ? "on" : ""}`}
                    style={{ opacity: dis ? 0.55 : 1, cursor: dis ? "not-allowed" : "pointer" }}>
                    <input type="checkbox" disabled={dis || importing} checked={selected.has(h.path)} onChange={() => toggle(h.path)} />
                    <span className="dep-title" style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 0 }}>
                      <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{h.name}</span>
                      <span className="ctx-mono" style={{ fontSize: 11, color: "var(--ink-4)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={h.path}>{h.path}</span>
                      {importErr && <span style={{ color: "var(--red)", fontSize: 11 }}>Import failed: {importErr}</span>}
                    </span>
                    <span className="dep-status" style={{ color: dis ? "var(--ink-4)" : "var(--ink-3)" }}>{status}</span>
                  </label>
                );
              })}
            </div>
          )}
          {importResult && importResult.created > 0 && !importResult.results.every((r) => r.ok) && (
            <div className="hlp" style={{ marginTop: 8, color: "var(--amber)" }}>
              Imported {importResult.created} of {importResult.attempted}. Failed rows show their error above.
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
