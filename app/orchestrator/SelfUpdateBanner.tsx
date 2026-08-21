"use client";

import { useCallback, useEffect, useRef } from "react";
import { Icon } from "../icons";

// State pushed into the banner from useOrchestrator.
export type SelfUpdateState = {
  // The served branch name, when it isn't the base branch of the merge.
  // Persistent-until-dismissed: the running tree can't have moved (git only
  // updated main), so refresh/restart would be useless — we tell the user
  // that instead.
  mismatch: string | null;
  // Pending action for the "normal" case (running app is on the merged
  // branch). "app" = client refresh will pick up new chunks after HMR has
  // already recompiled server-side; "restart" = the process needs replacing.
  action: "refresh" | "restart" | null;
  installNeeded: boolean;
  // Restart round-trip UI: idle → "restarting…" → "back — refresh" once the
  // liveness probe answers again.
  restartStatus: "idle" | "restarting" | "ready";
};

/**
 * The "Operator was updated" strip, sitting under the titlebar next to (or
 * instead of) the agent-auth banner. Every UI copy string is deliberately
 * plain and generic — the brief calls this out as a hard constraint.
 *
 * This is the app's first generic notification surface. If we grow more
 * transient signals later, the pattern to copy is: a horizontal strip
 * inserted between the titlebar and `.body`, styled `.su-banner`, always
 * accompanied by a single action button. Toasts that need to stack should
 * introduce a container that renders these strips vertically.
 */
export function SelfUpdateBanner({
  state,
  onDismissMismatch,
  onRefresh,
  onRestart,
}: {
  state: SelfUpdateState;
  onDismissMismatch: () => void;
  onRefresh: () => void;
  onRestart: () => void;
}) {
  // Nothing to show.
  if (!state.mismatch && !state.action) return null;

  // Mismatch wins over refresh/restart — if the tree the running app is
  // watching didn't change, refresh/restart would be a lie.
  if (state.mismatch) {
    return (
      <div className="su-banner su-warn" role="status">
        <span className="su-ic">{Icon.bolt()}</span>
        <span className="su-msg">
          A merge landed on <b>main</b>, but this app is serving <b>{state.mismatch}</b>. Changes won&apos;t appear here until this checkout switches to <b>main</b>.
        </span>
        <span className="su-spacer" />
        <button className="btn btn-sm btn-line" onClick={onDismissMismatch}>Dismiss</button>
      </div>
    );
  }

  if (state.action === "restart") {
    if (state.restartStatus === "restarting") {
      return (
        <div className="su-banner" role="status">
          <span className="su-ic"><span className="wiz-spin" /></span>
          <span className="su-msg">Restarting the app…</span>
        </div>
      );
    }
    if (state.restartStatus === "ready") {
      return (
        <div className="su-banner su-ok" role="status">
          <span className="su-ic">{Icon.check()}</span>
          <span className="su-msg">The app is back. Refresh to load the new version.</span>
          <span className="su-spacer" />
          <button className="btn btn-sm btn-accent" onClick={onRefresh}>Refresh</button>
        </div>
      );
    }
    return (
      <div className="su-banner" role="status">
        <span className="su-ic">{Icon.bolt()}</span>
        <span className="su-msg">
          Operator was updated — a restart is needed{state.installNeeded ? " (dependencies changed)" : ""}.
        </span>
        <span className="su-spacer" />
        <button className="btn btn-sm btn-accent" onClick={onRestart}>Restart</button>
      </div>
    );
  }

  // action === "refresh"
  return (
    <div className="su-banner" role="status">
      <span className="su-ic">{Icon.bolt()}</span>
      <span className="su-msg">Operator was updated — refresh to load the new version.</span>
      <span className="su-spacer" />
      <button className="btn btn-sm btn-accent" onClick={onRefresh}>Refresh</button>
    </div>
  );
}

/**
 * Encapsulated hook for the restart round-trip: fires the restart, flips the
 * banner to "restarting", polls a cheap liveness endpoint until the process
 * answers again, then flips to "ready". Kept out of useOrchestrator so it can
 * own its polling lifecycle (start/stop/timeout) locally.
 */
export function useSelfRestart(opts: {
  installNeeded: boolean;
  onRestarting: () => void;
  onReady: () => void;
  onFailed: (msg: string) => void;
}) {
  const { installNeeded, onRestarting, onReady, onFailed } = opts;
  const cancelledRef = useRef(false);
  useEffect(() => () => { cancelledRef.current = true; }, []);

  return useCallback(async () => {
    try {
      const r = await fetch("/api/instance/self-restart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ install: installNeeded }),
      });
      if (!r.ok) {
        const body = await r.json().catch(() => ({}));
        onFailed(body?.error ?? `restart failed (${r.status})`);
        return;
      }
      onRestarting();
      // Poll a lightweight GET while the process is down. /api/version is a
      // static route that answers cheaply — a 200 means Next is up.
      // Timeout after 60s: if nothing is coming back, tell the user rather
      // than spinning silently.
      const start = Date.now();
      const poll = async () => {
        if (cancelledRef.current) return;
        // Give the process time to die before we start probing.
        await new Promise((r) => setTimeout(r, 800));
        while (!cancelledRef.current && Date.now() - start < 60_000) {
          try {
            const res = await fetch("/api/version", { cache: "no-store" });
            if (res.ok) { onReady(); return; }
          } catch { /* expected while the process is down */ }
          await new Promise((r) => setTimeout(r, 700));
        }
        if (!cancelledRef.current) onFailed("didn't come back within 60s");
      };
      void poll();
    } catch (e) {
      onFailed(e instanceof Error ? e.message : String(e));
    }
  }, [installNeeded, onRestarting, onReady, onFailed]);
}
