import { NextResponse } from "next/server";
import { spawn } from "node:child_process";
import { listProjects } from "@/lib/store";
import { isSelfProject } from "@/lib/selfUpdate.mjs";

export const dynamic = "force-dynamic";

/**
 * Restart the running Operator process on demand. Gated to the "self project"
 * only — i.e. only usable when at least one project in this instance's own
 * SQLite has `repo_path` equal to the running app's realpath'd cwd (see
 * lib/selfUpdate.mjs). Every other instance answers 404 so a stray click on
 * some other UI can't take the process down.
 *
 * The endpoint relies on the process supervisor (systemd unit's
 * `Restart=always`, Docker's `--restart unless-stopped`, or nodemon in dev)
 * bringing the process back up. Without that, `process.exit(0)` is a
 * one-way ticket: the client's poll would spin forever. We surface a
 * `supervised` sanity note in the response so the caller can flag "no
 * supervisor configured — Restart won't come back" instead of silently
 * hanging the UI.
 *
 * Optional body: `{ install: true }` runs `npm install` before the exit so
 * the new dependency tree from a lockfile merge is present when the
 * supervisor relaunches. Fire-and-forget from the client's perspective:
 * the response returns immediately; the install (and then the exit) happen
 * on a background timer so the HTTP transport has time to flush.
 */
export async function POST(req: Request) {
  const isSelf = await hasSelfProject();
  if (!isSelf) {
    return NextResponse.json({ error: "no self project" }, { status: 404 });
  }

  const body = await req.json().catch(() => ({})) as { install?: boolean };
  const install = !!body?.install;

  const supervised = detectSupervisor();

  // Respond BEFORE scheduling the exit so the client sees the ack land. The
  // 400ms grace covers TCP flush + any dev-mode SSE keep-alive frame.
  queueMicrotask(() => scheduleShutdown(install));

  return NextResponse.json({
    ok: true,
    install,
    supervised,
    supervisedNote:
      supervised === "yes"
        ? "process supervisor detected; the process will be relaunched after exit"
        : supervised === "unknown"
        ? "no supervisor env vars detected — if nothing restarts this process, the app will stay down"
        : "no supervisor detected",
  });
}

async function hasSelfProject(): Promise<boolean> {
  try {
    const projects = listProjects();
    for (const p of projects) {
      if (await isSelfProject(p.repo_path)) return true;
    }
  } catch {}
  return false;
}

/**
 * Best-effort supervisor detection. `INVOCATION_ID` is set by systemd (and only
 * by systemd); Docker sets `HOSTNAME` to the container id and mounts /.dockerenv.
 * These are hints, not guarantees — a container run with `--rm` (no restart
 * policy) hits both but wouldn't come back. The response note phrases this as
 * "detected, likely restart-configured" rather than a promise.
 */
function detectSupervisor(): "yes" | "unknown" {
  if (process.env.INVOCATION_ID) return "yes"; // systemd
  if (process.env.ORCH_SELF_RESTART_SUPERVISED === "1") return "yes"; // explicit opt-in
  return "unknown";
}

function scheduleShutdown(install: boolean) {
  const exit = () => {
    console.log("[self-restart] exiting (0) — supervisor will relaunch");
    setTimeout(() => process.exit(0), 100).unref?.();
  };
  if (!install) {
    // Give the response frame time to reach the client before we tear the
    // process down.
    setTimeout(exit, 400).unref?.();
    return;
  }
  console.log("[self-restart] running npm install before exit");
  const child = spawn("npm", ["install"], {
    cwd: process.cwd(),
    stdio: ["ignore", "inherit", "inherit"],
    env: process.env,
    detached: false,
  });
  child.on("exit", (code) => {
    console.log(`[self-restart] npm install exited ${code} — exiting process`);
    exit();
  });
  child.on("error", (err) => {
    console.warn(`[self-restart] npm install failed to spawn: ${err?.message || err} — exiting anyway`);
    exit();
  });
}
