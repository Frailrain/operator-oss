/*
 * Self-update awareness.
 *
 * Operator can manage its own working directory as a project. Merging a task's
 * branch into main then mutates the running app underneath itself — dev-mode
 * HMR silently picks up app/lib changes, but deeper edits (server.js,
 * pty-server.js, package.json, the lockfile) need a process restart nothing
 * performs. Result: the merged feature appears absent and gets debugged as a
 * bug. This module supplies the primitives — a boot-time snapshot of the
 * served checkout, a self-project detector, and a merged-file classifier —
 * that the merge routes use to warn the user (or to restart) instead.
 *
 * Written as .mjs so plain-Node server.js and TS routes can both import from
 * it (server.js sets the snapshot at boot; routes read it during merges).
 * COPY it into the runtime image alongside the other lib/*.mjs files.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

// The served checkout snapshot: realpath of process.cwd() plus the git branch
// and HEAD sha it was on at boot. Snapshot lives on globalThis so it survives
// HMR module reloads (same pattern as lib/events.ts / lib/idle.ts). Null while
// initServedCheckout() is still resolving on a fresh boot.
function shared() {
  if (!globalThis.__orchServedCheckout) globalThis.__orchServedCheckout = { ready: false, path: null, branch: null, headSha: null };
  return globalThis.__orchServedCheckout;
}

function execGit(cwd, args) {
  return new Promise((resolve) => {
    const p = spawn("git", ["-C", cwd, ...args], { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => { out += d.toString("utf8"); });
    p.on("error", () => resolve(""));
    p.on("close", (code) => resolve(code === 0 ? out.trim() : ""));
  });
}

// Snapshot the served checkout: realpath of the process's cwd (git canonicalizes
// paths, so callers must do the same to compare), plus the branch name and HEAD
// sha it was on at boot. Called once from server.js after `app.prepare()`.
export async function initServedCheckout() {
  const cwd = process.cwd();
  let real = cwd;
  try { real = await fs.realpath(cwd); } catch {}
  // "HEAD" when detached — the mismatch guard treats that as not-main.
  const branch = await execGit(real, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const headSha = await execGit(real, ["rev-parse", "HEAD"]);
  const s = shared();
  s.ready = true;
  s.path = real;
  s.branch = branch || null;
  s.headSha = headSha || null;
  return { path: s.path, branch: s.branch, headSha: s.headSha };
}

/** The served checkout snapshot. Null before init has completed. */
export function getServedCheckout() {
  const s = shared();
  if (!s.ready) return null;
  return { path: s.path, branch: s.branch, headSha: s.headSha };
}

/** Force-set the snapshot (tests only). */
export function __setServedCheckoutForTests(snap) {
  const s = shared();
  s.ready = true;
  s.path = snap?.path ?? null;
  s.branch = snap?.branch ?? null;
  s.headSha = snap?.headSha ?? null;
}

/** Clear the snapshot (tests only). */
export function __resetServedCheckoutForTests() {
  globalThis.__orchServedCheckout = undefined;
}

// True when `repoPath` (a project's `repo_path` field) canonicalizes to the
// served checkout's realpath. Bulletproof against symlinks and trailing
// slashes — git reports realpaths, and users type paths with either shape.
export async function isSelfProject(repoPath) {
  const s = getServedCheckout();
  if (!s?.path || !repoPath) return false;
  let real;
  try { real = await fs.realpath(repoPath); } catch { return false; }
  return path.resolve(real) === path.resolve(s.path);
}

// Restart-sensitive paths — files Next's dev-mode HMR can't hot-reload, so
// merging one of them means the running process is stale until it's replaced.
// - server.js / pty-server.js: the two Node entrypoints, only loaded at boot.
// - package.json: engine constraints, scripts, sideEffects; a change may
//   silently invalidate the build cache.
// - lockfile: an install is needed before the process can start with the new
//   dependency tree (see classifyMergedFiles.installNeeded).
const LOCKFILES = new Set(["package-lock.json", "yarn.lock", "pnpm-lock.yaml"]);
function isRestartPath(p) {
  const n = p.replace(/^\.\//, "");
  if (n === "server.js" || n === "pty-server.js" || n === "package.json") return true;
  return LOCKFILES.has(n);
}
function isLockfilePath(p) {
  return LOCKFILES.has(p.replace(/^\.\//, ""));
}

/**
 * Classify a list of file paths (relative, forward-slash) that just landed on
 * main by a self-project merge.
 *
 * - `kind === "none"`: nothing recognized — no toast to show (rare; usually a
 *   docs-only or config-only path list that doesn't need action either way,
 *   but we still surface "app" so the user knows something moved).
 * - `kind === "app"`: only Next-watched paths (app/, lib/, etc.). HMR handles
 *   the server-side; the browser needs a refresh to load new client chunks.
 * - `kind === "restart"`: at least one entrypoint or manifest file changed —
 *   the process must be replaced. `installNeeded` = the lockfile was among
 *   them, so an `npm install` is required BEFORE the restart.
 */
export function classifyMergedFiles(files) {
  const list = (Array.isArray(files) ? files : []).filter((f) => typeof f === "string" && f.length > 0);
  if (list.length === 0) return { kind: "none", installNeeded: false, files: [] };
  let restart = false;
  let installNeeded = false;
  for (const f of list) {
    if (isRestartPath(f)) restart = true;
    if (isLockfilePath(f)) installNeeded = true;
  }
  return { kind: restart ? "restart" : "app", installNeeded, files: list };
}

/**
 * Best-effort list of files changed between two commits in `repoPath`. Used by
 * the merge routes to feed classifyMergedFiles. Never throws — an empty list
 * on failure just means "classify as nothing"; the toast is suppressed rather
 * than shown incorrectly.
 */
export async function changedFilesBetween(repoPath, fromSha, toSha) {
  if (!repoPath || !fromSha || !toSha || fromSha === toSha) return [];
  const out = await execGit(repoPath, ["diff", "--name-only", fromSha, toSha]);
  if (!out) return [];
  return out.split("\n").map((s) => s.trim()).filter(Boolean);
}
