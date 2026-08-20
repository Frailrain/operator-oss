"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "../icons";
import { jget, jsend } from "./api";
import { LoadNote, ErrNote } from "./shared";
import { fmtBytes } from "./format";

interface Candidate {
  taskId: string;
  title: string;
  projectId: string;
  projectName: string;
  branch: string;
  mergedAt: number;
  sizeBytes: number;
  running: boolean;
  unsafe: boolean; // has post-merge work (dirty or ahead) — removing it would lose work
  unsafeReason: string | null;
}
interface PruneList {
  candidates: Candidate[];
  totalBytes: number;
}
interface PruneResult {
  pruned: string[];
  skipped: { taskId: string; reason: string }[];
  reclaimedBytes: number;
}

interface AutoPruneCandidate {
  taskId: string;
  title: string;
  projectId: string;
  projectName: string;
  workBranch: string;
  worktreePath: string;
  sizeBytes: number;
  projectLastActivity: number;
  daysIdle: number;
}
interface AutoPruneSkip { taskId: string; title: string; projectName: string; reason: string }
interface AutoPruneList {
  enabled: boolean;
  days: number;
  candidates: AutoPruneCandidate[];
  skipped: AutoPruneSkip[];
  totalBytes: number;
}
interface AutoPruneResult {
  pruned: { taskId: string; title: string; projectName: string; bytes: number }[];
  skipped: AutoPruneSkip[];
  reclaimedBytes: number;
  days: number;
}

const AUTO_PRUNE_DEFAULT_DAYS = 30;
const AUTO_PRUNE_DEFAULT_ENABLED = true;

const DAY = 86_400_000;
const mergedDaysAgo = (mergedAt: number) => Math.floor((Date.now() - mergedAt) / DAY);
const mergedLabel = (mergedAt: number) => {
  const d = mergedDaysAgo(mergedAt);
  if (d <= 0) return "merged today";
  return `merged ${d} day${d === 1 ? "" : "s"} ago`;
};

// The "Prune merged worktrees" cleanup. Worktrees are only ever removed on task
// or project delete, so merged-and-forgotten ones pile up under the worktrees
// dir. This lists those candidates with the disk each would reclaim, and prunes
// the selected ones — keeping their branches by default (the branch is the diff
// base for reopening the task; only an explicit opt-in deletes it).
export function WorktreePrune({ appDefaults, setAppDefault }: {
  appDefaults: Record<string, string>;
  setAppDefault: (key: string, value: string | null) => void;
}) {
  const [list, setList] = useState<PruneList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [minDays, setMinDays] = useState(0);
  const [deleteBranch, setDeleteBranch] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PruneResult | null>(null);

  const refresh = useCallback(() => {
    setError(null);
    setResult(null);
    setConfirming(false);
    jget<PruneList>("/api/maintenance/worktrees")
      .then((d) => {
        setList(d);
        // Drop any now-stale selections (pruned elsewhere, or filtered out).
        setSelected((prev) => new Set(d.candidates.filter((c) => prev.has(c.taskId)).map((c) => c.taskId)));
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  // Candidates old enough to show, given the "merged more than N days ago" filter.
  const shown = useMemo(
    () => (list?.candidates ?? []).filter((c) => mergedDaysAgo(c.mergedAt) >= minDays),
    [list, minDays]
  );
  const selectable = useMemo(() => shown.filter((c) => !c.running && !c.unsafe), [shown]);
  const selectedList = useMemo(() => shown.filter((c) => selected.has(c.taskId)), [shown, selected]);
  const selectedBytes = selectedList.reduce((s, c) => s + c.sizeBytes, 0);
  const allSelected = selectable.length > 0 && selectable.every((c) => selected.has(c.taskId));

  const toggle = (taskId: string) => {
    setConfirming(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  };
  const toggleAll = () => {
    setConfirming(false);
    setSelected(allSelected ? new Set() : new Set(selectable.map((c) => c.taskId)));
  };

  async function prune() {
    if (selectedList.length === 0) return;
    if (!confirming) { setConfirming(true); return; }
    setBusy(true);
    setError(null);
    try {
      const res = await jsend<PruneResult>("/api/maintenance/worktrees", "POST", {
        taskIds: selectedList.map((c) => c.taskId),
        deleteBranch,
      });
      setResult(res);
      setSelected(new Set());
      setConfirming(false);
      // Reload the candidate list without wiping the just-shown result banner.
      const fresh = await jget<PruneList>("/api/maintenance/worktrees");
      setList(fresh);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="field">
        <div className="lab">{Icon.archive()} Prune merged worktrees</div>
        <div className="hlp" style={{ marginTop: 0, marginBottom: 12 }}>
          Every task runs in its own git worktree. Once a task&apos;s branch is fully merged the worktree is just disk —
          removing it reclaims that space and <strong>keeps the branch</strong> by default, so you can still reopen the
          task later (its worktree is recreated on demand). Tasks with work done <em>after</em> the merge (uncommitted
          edits or un-merged commits) are flagged and skipped — that work would be lost.
        </div>

        {error && <ErrNote style={{ marginBottom: 10 }} onRetry={refresh}>{error}</ErrNote>}
        {result && (
          <div className="hlp" style={{ marginBottom: 10 }}>
            {Icon.check()} Pruned {result.pruned.length} worktree{result.pruned.length === 1 ? "" : "s"}, reclaimed{" "}
            <strong>{fmtBytes(result.reclaimedBytes)}</strong>
            {result.skipped.length > 0 && ` · skipped ${result.skipped.length} (${result.skipped.map((s) => s.reason).join(", ")})`}
          </div>
        )}

        {list == null && !error ? (
          <LoadNote style={{ padding: 0 }}>Scanning worktrees…</LoadNote>
        ) : list == null ? null : list.candidates.length === 0 ? (
          <div className="hlp" style={{ marginTop: 0 }}>No merged worktrees to prune — nothing to reclaim. 🎉</div>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10, flexWrap: "wrap" }}>
              <label className="hlp" style={{ margin: 0, display: "flex", alignItems: "center", gap: 6 }}>
                Merged more than
                <input
                  type="number" min={0} value={minDays}
                  onChange={(e) => setMinDays(Math.max(0, Math.round(Number(e.target.value) || 0)))}
                  style={{ width: 64 }}
                />
                days ago
              </label>
              <span className="spacer" style={{ flex: 1 }} />
              <button className="btn btn-ghost btn-sm" onClick={refresh} disabled={busy}>{Icon.restore()} Rescan</button>
            </div>

            <div style={{ border: "1px solid var(--line, #2a2a2a)", borderRadius: 8, overflow: "hidden" }}>
              <label className="prune-row" style={rowStyle(true)}>
                <input type="checkbox" checked={allSelected} onChange={toggleAll} disabled={selectable.length === 0} />
                <span style={{ flex: 1, fontWeight: 600 }}>
                  {shown.length} worktree{shown.length === 1 ? "" : "s"}
                  {minDays > 0 && list.candidates.length !== shown.length ? ` (of ${list.candidates.length})` : ""}
                </span>
                <span className="hlp" style={{ margin: 0 }}>{fmtBytes(shown.reduce((s, c) => s + c.sizeBytes, 0))} total</span>
              </label>
              {shown.map((c) => (
                <label key={c.taskId} className="prune-row" style={rowStyle(false)} title={c.unsafe ? c.unsafeReason ?? undefined : c.branch}>
                  <input
                    type="checkbox"
                    checked={selected.has(c.taskId)}
                    onChange={() => toggle(c.taskId)}
                    disabled={c.running || c.unsafe}
                  />
                  <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    <span style={{ opacity: 0.6 }}>{c.projectName} · </span>
                    {c.title || "(untitled)"}
                    {c.running && <span className="hlp" style={{ margin: 0, marginLeft: 8 }}>· running, skipped</span>}
                    {!c.running && c.unsafe && (
                      <span className="hlp" style={{ margin: 0, marginLeft: 8, color: "var(--red)" }}>
                        · has unmerged work{c.unsafeReason ? ` (${c.unsafeReason})` : ""} — will be lost, skipped
                      </span>
                    )}
                  </span>
                  <span className="hlp" style={{ margin: 0, whiteSpace: "nowrap" }}>{mergedLabel(c.mergedAt)}</span>
                  <span style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", width: 72, textAlign: "right" }}>
                    {fmtBytes(c.sizeBytes)}
                  </span>
                </label>
              ))}
            </div>

            <label className="hlp" style={{ display: "flex", alignItems: "flex-start", gap: 8, marginTop: 12 }}>
              <input type="checkbox" checked={deleteBranch} onChange={(e) => { setDeleteBranch(e.target.checked); setConfirming(false); }} style={{ marginTop: 2 }} />
              <span>
                <strong>Also delete the branch</strong> (off by default). Frees a little more, but you lose the ability to
                view that task&apos;s diff against its original base. Reopening still works — it starts a fresh worktree.
              </span>
            </label>

            <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 12 }}>
              <button
                className={`btn ${confirming ? "btn-danger" : "btn-line"}`}
                onClick={prune}
                disabled={busy || selectedList.length === 0}
              >
                {Icon.archive()}{" "}
                {busy
                  ? "Pruning…"
                  : confirming
                    ? `Confirm — prune ${selectedList.length} & reclaim ${fmtBytes(selectedBytes)}${deleteBranch ? " + delete branches" : ""}`
                    : `Prune ${selectedList.length} selected · ${fmtBytes(selectedBytes)}`}
              </button>
              {confirming && !busy && (
                <button className="btn btn-ghost btn-sm" onClick={() => setConfirming(false)}>Cancel</button>
              )}
            </div>
          </>
        )}
      </div>

      <AutoPruneSection appDefaults={appDefaults} setAppDefault={setAppDefault} onExecuted={refresh} />
    </>
  );
}

// The scheduled auto-prune section. On by default at 30 days: a project that
// hasn't seen work in that long has its stale task worktrees swept (keeping
// each branch — auto-prune never touches the diff base). "Prune now" runs the
// same sweep on demand with a dry-run + confirm.
function AutoPruneSection({ appDefaults, setAppDefault, onExecuted }: {
  appDefaults: Record<string, string>;
  setAppDefault: (key: string, value: string | null) => void;
  onExecuted: () => void;
}) {
  const enabled = appDefaults.auto_prune_enabled == null
    ? AUTO_PRUNE_DEFAULT_ENABLED
    : appDefaults.auto_prune_enabled === "1";
  const persistedDays = (() => {
    const raw = appDefaults.auto_prune_days;
    const n = raw == null ? NaN : parseInt(raw, 10);
    return Number.isFinite(n) && n >= 1 ? n : AUTO_PRUNE_DEFAULT_DAYS;
  })();
  // Local input state so a half-typed value never fires a network round-trip
  // per keystroke. Committed on blur / after the input settles.
  const [daysInput, setDaysInput] = useState<number>(persistedDays);
  useEffect(() => { setDaysInput(persistedDays); }, [persistedDays]);

  const [list, setList] = useState<AutoPruneList | null>(null);
  const [listErr, setListErr] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AutoPruneResult | null>(null);
  const previewDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchPreview = useCallback((days: number) => {
    setListErr(null);
    jget<AutoPruneList>(`/api/maintenance/auto-prune?days=${days}`)
      .then((d) => { setList(d); setConfirming(false); })
      .catch((e) => setListErr(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(() => { fetchPreview(persistedDays); }, [fetchPreview, persistedDays]);

  // Persist the days setting after the value settles (debounced) — matches how
  // the /clear thresholds commit on blur without spamming the settings API.
  useEffect(() => {
    if (daysInput === persistedDays) return;
    if (previewDebounce.current) clearTimeout(previewDebounce.current);
    previewDebounce.current = setTimeout(() => {
      const clamped = Math.max(1, Math.floor(daysInput || AUTO_PRUNE_DEFAULT_DAYS));
      setAppDefault("auto_prune_days", clamped === AUTO_PRUNE_DEFAULT_DAYS ? null : String(clamped));
    }, 500);
    return () => { if (previewDebounce.current) clearTimeout(previewDebounce.current); };
  }, [daysInput, persistedDays, setAppDefault]);

  const toggle = (next: boolean) => {
    // Store "0" only when the user turns it off — "1" (the default) is left
    // as null so a Reset restores the built-in default cleanly.
    setAppDefault("auto_prune_enabled", next ? null : "0");
  };

  async function pruneNow() {
    if (!list || list.candidates.length === 0) return;
    if (!confirming) { setConfirming(true); return; }
    setBusy(true);
    setListErr(null);
    try {
      const res = await jsend<AutoPruneResult>(`/api/maintenance/auto-prune?days=${persistedDays}`, "POST");
      setResult(res);
      setConfirming(false);
      // Refresh both sides — the merged-prune list above may lose entries too
      // if some auto-pruned tasks also happened to be merged.
      fetchPreview(persistedDays);
      onExecuted();
    } catch (e) {
      setListErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const shownCandidates = list?.candidates ?? [];
  const shownBytes = list?.totalBytes ?? 0;

  return (
    <div className="field">
      <div className="lab">{Icon.clock()} Auto-prune</div>
      <div className="hlp" style={{ marginTop: 0, marginBottom: 12 }}>
        Cleans up disk on projects you haven&apos;t touched in a while. When a project has had no activity for the
        threshold below, its task worktrees are removed to reclaim space. <strong>Branches are kept</strong> and
        no DB rows are deleted — transcripts, insights, and diffs against the base branch all survive. Tasks with
        uncommitted edits or un-merged commits are skipped.
      </div>

      <label className="hlp" style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 0, marginBottom: 12 }}>
        <input type="checkbox" checked={enabled} onChange={(e) => toggle(e.target.checked)} />
        Automatically prune worktrees on projects idle for more than
        <input
          type="number"
          min={1}
          value={daysInput}
          onChange={(e) => setDaysInput(Math.max(1, Math.round(Number(e.target.value) || 0)))}
          onBlur={(e) => {
            const n = Math.max(1, Math.floor(Number(e.target.value) || AUTO_PRUNE_DEFAULT_DAYS));
            setDaysInput(n);
            setAppDefault("auto_prune_days", n === AUTO_PRUNE_DEFAULT_DAYS ? null : String(n));
          }}
          style={{ width: 64 }}
          disabled={!enabled}
        />
        days
      </label>

      {listErr && <ErrNote style={{ marginBottom: 10 }} onRetry={() => fetchPreview(persistedDays)}>{listErr}</ErrNote>}
      {result && (
        <div className="hlp" style={{ marginBottom: 10 }}>
          {Icon.check()} Pruned {result.pruned.length} worktree{result.pruned.length === 1 ? "" : "s"}, reclaimed{" "}
          <strong>{fmtBytes(result.reclaimedBytes)}</strong>
          {result.skipped.length > 0 && ` · skipped ${result.skipped.length}`}
        </div>
      )}

      {list == null && !listErr ? (
        <LoadNote style={{ padding: 0 }}>Scanning idle projects…</LoadNote>
      ) : list == null ? null : shownCandidates.length === 0 ? (
        <div className="hlp" style={{ marginTop: 0 }}>
          No idle-project worktrees eligible at {persistedDays} days — nothing to reclaim right now.
        </div>
      ) : (
        <>
          <div style={{ border: "1px solid var(--line, #2a2a2a)", borderRadius: 8, overflow: "hidden" }}>
            <div className="prune-row" style={rowStyle(true)}>
              <span style={{ flex: 1, fontWeight: 600 }}>
                {shownCandidates.length} worktree{shownCandidates.length === 1 ? "" : "s"} on idle projects
              </span>
              <span className="hlp" style={{ margin: 0 }}>{fmtBytes(shownBytes)} total</span>
            </div>
            {shownCandidates.map((c) => (
              <div key={c.taskId} className="prune-row" style={rowStyle(false)} title={c.workBranch}>
                <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  <span style={{ opacity: 0.6 }}>{c.projectName} · </span>
                  {c.title || "(untitled)"}
                </span>
                <span className="hlp" style={{ margin: 0, whiteSpace: "nowrap" }}>
                  {c.projectLastActivity === 0 ? "no activity on record" : `idle ${c.daysIdle} day${c.daysIdle === 1 ? "" : "s"}`}
                </span>
                <span style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", width: 72, textAlign: "right" }}>
                  {fmtBytes(c.sizeBytes)}
                </span>
              </div>
            ))}
          </div>

          {list.skipped.length > 0 && (
            <div className="hlp" style={{ marginTop: 8 }}>
              {list.skipped.length} skipped: {list.skipped.slice(0, 4).map((s) => `${s.projectName}/${s.title || "(untitled)"} — ${s.reason}`).join("; ")}
              {list.skipped.length > 4 ? "; …" : ""}
            </div>
          )}

          <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 12 }}>
            <button
              className={`btn ${confirming ? "btn-danger" : "btn-line"}`}
              onClick={pruneNow}
              disabled={busy || shownCandidates.length === 0}
            >
              {Icon.clock()}{" "}
              {busy
                ? "Pruning…"
                : confirming
                  ? `Confirm — prune ${shownCandidates.length} & reclaim ${fmtBytes(shownBytes)}`
                  : `Prune now · ${fmtBytes(shownBytes)}`}
            </button>
            {confirming && !busy && (
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirming(false)}>Cancel</button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const rowStyle = (header: boolean): React.CSSProperties => ({
  display: "flex",
  alignItems: "center",
  gap: 10,
  padding: "8px 12px",
  borderTop: header ? undefined : "1px solid var(--line, #2a2a2a)",
  background: header ? "var(--panel, rgba(255,255,255,0.03))" : undefined,
  cursor: "default",
});
