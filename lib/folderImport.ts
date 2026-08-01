import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { listProjects } from "./store";

const run = promisify(execFile);

// Bounded scan depth from the requested root — three levels is enough to catch
// the typical ~/dev/foo, ~/dev/scratch/foo, ~/dev/clients/acme/foo layouts
// without wandering into a colleague's node_modules the size of a small planet.
export const SCAN_MAX_DEPTH = 3;
// Hard cap on returned hits. A ~/dev with hundreds of clones shouldn't feed a
// checkbox list the browser can't reasonably render; the response flags when
// this trips so the UI can say so.
export const SCAN_HARD_CAP = 200;
// Names never worth descending into. Hidden dirs (starting with ".") are
// filtered separately — this list is for known-noisy non-hidden names.
const IGNORE_NAMES = new Set(["node_modules", ".next", "dist", "build"]);

export interface ScanHit {
  path: string;
  name: string;
  has_git: boolean;
  default_branch: string;
  already_registered: boolean;
  /** Present when has_git is true but the repo isn't importable — e.g. no
   *  commits yet, or detached HEAD without a resolvable branch. */
  reason?: string;
}

export interface ScanResult {
  root: string;
  hits: ScanHit[];
  /** True when the walk stopped at SCAN_HARD_CAP; more repos may exist under
   *  `root` that aren't in `hits`. */
  capped: boolean;
}

/** realpathSync with a safe fallback — returns the input path if resolution
 *  fails (broken symlink, permission denied). Never throws. */
function safeRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/** Build the deduped set of registered repo_paths, canonicalized via
 *  realpath so a symlinked ~/dev doesn't cause double-adds. */
function registeredRealpaths(): Set<string> {
  const out = new Set<string>();
  for (const p of listProjects()) {
    const rp = (p.repo_path || "").trim();
    if (!rp) continue;
    out.add(safeRealpath(rp));
  }
  return out;
}

/** Best-effort default branch detection. Preferred: the remote HEAD symref
 *  (matches what `git clone` set). Fallback: the local HEAD's branch name.
 *  Returns null when the repo is unusable (no commits, detached HEAD with no
 *  named branch), with a human-readable reason. */
async function detectDefaultBranch(
  repoPath: string,
): Promise<{ branch: string } | { reason: string }> {
  // symbolic-ref refs/remotes/origin/HEAD → "refs/remotes/origin/main"
  try {
    const { stdout } = await run("git", ["-C", repoPath, "symbolic-ref", "refs/remotes/origin/HEAD"], { timeout: 5_000 });
    const ref = stdout.trim();
    const short = ref.replace(/^refs\/remotes\/origin\//, "");
    if (short) return { branch: short };
  } catch {
    /* no remote, or HEAD not set — try local HEAD */
  }
  try {
    const { stdout } = await run("git", ["-C", repoPath, "rev-parse", "--abbrev-ref", "HEAD"], { timeout: 5_000 });
    const branch = stdout.trim();
    if (!branch) return { reason: "no commits yet" };
    if (branch === "HEAD") return { reason: "detached HEAD — no branch to import" };
    return { branch };
  } catch (e) {
    // rev-parse HEAD fails on a freshly-init'd repo with no commits.
    const msg = e instanceof Error ? e.message : String(e);
    if (/unknown revision|does not have any commits|ambiguous argument 'HEAD'/i.test(msg)) {
      return { reason: "no commits yet" };
    }
    return { reason: "not a usable git repo" };
  }
}

/**
 * Walk `root` up to SCAN_MAX_DEPTH deep looking for git repositories. Stops
 * descending at the first `.git` in any subtree (no repos-inside-repos),
 * skips hidden dirs and the IGNORE_NAMES set, and hard-caps the result list.
 *
 * Design notes:
 * - realpaths are computed on both the scanned entries and the existing
 *   projects.repo_path values so symlinked homes (Bazzite/macOS) don't cause
 *   the same repo to appear as both "found" and "not registered".
 * - Branch detection runs sequentially per-hit to keep the load spike bounded
 *   on a large ~/dev — a scan is interactive but not latency-critical.
 */
export async function scanFolder(root: string): Promise<ScanResult> {
  const canonRoot = safeRealpath(path.resolve(root));
  const registered = registeredRealpaths();
  const hits: { canon: string; original: string }[] = [];
  let capped = false;

  const walk = (dir: string, depth: number) => {
    if (capped) return;
    if (depth > SCAN_MAX_DEPTH) return;

    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // permission denied, ENOENT after a race, etc.
    }

    // If this dir IS a git repo, record it and stop descending — repos inside
    // repos (submodules, worktrees, junk .git dirs) are never useful imports.
    if (entries.some((e) => e.name === ".git" && (e.isDirectory() || e.isFile()))) {
      if (hits.length >= SCAN_HARD_CAP) {
        capped = true;
        return;
      }
      hits.push({ canon: safeRealpath(dir), original: dir });
      return;
    }

    for (const e of entries) {
      if (capped) return;
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      if (e.name.startsWith(".")) continue;
      if (IGNORE_NAMES.has(e.name)) continue;
      const child = path.join(dir, e.name);
      // For symlinks, only recurse when the target resolves to a real dir. A
      // dangling symlink or a symlink to a file (rare inside `~/dev`) is skipped.
      if (e.isSymbolicLink()) {
        try {
          const st = fs.statSync(child);
          if (!st.isDirectory()) continue;
        } catch {
          continue;
        }
      }
      walk(child, depth + 1);
    }
  };

  // A missing / non-directory root is a user error, not silently empty.
  const rootStat = (() => {
    try {
      return fs.statSync(canonRoot);
    } catch {
      return null;
    }
  })();
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error(`root not found or not a directory: ${root}`);
  }

  walk(canonRoot, 0);

  // Dedupe canonicalized paths — a symlink whose target is also inside the
  // scanned tree would otherwise double-count.
  const seen = new Set<string>();
  const deduped = hits.filter((h) => {
    if (seen.has(h.canon)) return false;
    seen.add(h.canon);
    return true;
  });

  const results: ScanHit[] = [];
  for (const h of deduped) {
    const already = registered.has(h.canon);
    const branchInfo = await detectDefaultBranch(h.original);
    const hit: ScanHit = {
      // Return the canonical path so what the user sees is what gets stored,
      // matching the realpath-based dedupe against the projects table.
      path: h.canon,
      name: path.basename(h.canon),
      has_git: true,
      default_branch: "branch" in branchInfo ? branchInfo.branch : "",
      already_registered: already,
    };
    if ("reason" in branchInfo) hit.reason = branchInfo.reason;
    results.push(hit);
  }

  return { root: canonRoot, hits: results, capped };
}
