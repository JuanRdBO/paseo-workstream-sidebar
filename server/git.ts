/// <reference types="node" />
// Read-only git check before archiving. The client sends only a workspace ID; the folder comes
// from Paseo's own workspaces.json, and git runs through execFile (no shell) with a timeout.
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface WorkspaceGitStatus {
  dirtyCount: number;
  aheadCount: number;
  branch: string | null;
  baseBranch: string | null;
  isWorktree: boolean;
}

interface WorkspaceRecord {
  workspaceId?: unknown;
  cwd?: unknown;
  kind?: unknown;
  baseBranch?: unknown;
  isPaseoOwnedWorktree?: unknown;
}

const TIMEOUT_MS = 3000;
// Plain branch names only: no leading "-", no "..", no "@{", no spaces or other git syntax.
const REF = /^(?!-)(?!.*\.\.)(?!.*@\{)[A-Za-z0-9._/-]{1,200}$/;

export function isSafeRef(ref: string): boolean {
  return REF.test(ref) && !ref.endsWith("/") && !ref.endsWith(".lock");
}

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      // Never run a repo-configured fsmonitor command, and never take optional locks.
      ["-c", "core.fsmonitor=false", "--no-optional-locks", ...args],
      {
        cwd,
        timeout: TIMEOUT_MS,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
}

async function findWorkspace(workspaceId: string, home: string): Promise<WorkspaceRecord | null> {
  try {
    const list: unknown = JSON.parse(await readFile(join(home, "projects", "workspaces.json"), "utf8"));
    if (!Array.isArray(list)) return null;
    const match = list.find(
      (w): w is WorkspaceRecord => !!w && typeof w === "object" && (w as WorkspaceRecord).workspaceId === workspaceId,
    );
    return match ?? null;
  } catch {
    return null;
  }
}

/** First candidate that names a commit; saved base first (remote copy before local), then defaults. */
async function resolveBase(cwd: string, saved: string | null): Promise<string | null> {
  // Paseo saves either "main" or "refs/remotes/origin/main"; use the short name.
  const short = saved?.replace(/^refs\/(remotes|heads)\//, "") ?? null;
  const candidates = [
    ...(short && isSafeRef(short) ? (short.startsWith("origin/") ? [short] : [`origin/${short}`, short]) : []),
    "origin/main",
    "main",
    "origin/master",
    "master",
  ];
  for (const ref of candidates) {
    try {
      await git(cwd, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
      return ref;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

export async function readWorkspaceGitStatus(
  workspaceId: string,
  home = process.env.PASEO_HOME ?? join(homedir(), ".paseo"),
): Promise<WorkspaceGitStatus | null> {
  const w = await findWorkspace(workspaceId, home);
  if (!w || typeof w.cwd !== "string" || !w.cwd) return null;
  const cwd = w.cwd;
  try {
    if (!(await stat(cwd)).isDirectory()) return null;
  } catch {
    return null;
  }
  const isWorktree = w.kind === "worktree" && w.isPaseoOwnedWorktree !== false;
  const empty: WorkspaceGitStatus = { dirtyCount: 0, aheadCount: 0, branch: null, baseBranch: null, isWorktree: false };
  try {
    if ((await git(cwd, ["rev-parse", "--is-inside-work-tree"])).trim() !== "true") return empty;
  } catch {
    return empty;
  }
  const status = await git(cwd, ["status", "--porcelain", "--untracked-files=normal"]);
  const dirtyCount = status.split("\n").filter(Boolean).length;
  let branch: string | null = null;
  try {
    const name = (await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    branch = name && name !== "HEAD" ? name : null;
  } catch {
    // No commits yet.
  }
  const saved = typeof w.baseBranch === "string" ? w.baseBranch : null;
  const baseBranch = await resolveBase(cwd, saved);
  let aheadCount = 0;
  if (baseBranch) {
    try {
      aheadCount = Number((await git(cwd, ["rev-list", "--count", "--end-of-options", `${baseBranch}..HEAD`])).trim()) || 0;
    } catch {
      // HEAD unborn.
    }
  }
  return { dirtyCount, aheadCount, branch, baseBranch, isWorktree };
}
