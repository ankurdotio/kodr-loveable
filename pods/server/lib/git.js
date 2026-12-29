import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { PROJECT_DIR, SYNC_DIR, BUNDLE } from "../config.js";

const execFileP = promisify(execFile);

// Commits need an author. Setting it through env means no global git config is needed.
// safe.directory=* stops "dubious ownership" errors when the volume is owned by another user.
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Kodr Agent",
  GIT_AUTHOR_EMAIL: "agent@kodr.local",
  GIT_COMMITTER_NAME: "Kodr Agent",
  GIT_COMMITTER_EMAIL: "agent@kodr.local",
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "safe.directory",
  GIT_CONFIG_VALUE_0: "*",
};

// Run a git command inside the project.
// execFile (not exec): arguments are passed directly, never through a shell,
// so a commit message like `x"; rm -rf /` stays plain text (no command injection).
export async function git(...args) {
  const { stdout } = await execFileP("git", args, {
    cwd: PROJECT_DIR,
    env: GIT_ENV,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}

// Clone a bundle into the project folder.
// Clone into PROJECT_DIR.tmp first and rename only when it is complete: if the container dies
// mid-clone, the next start finds no PROJECT_DIR/.git and simply clones again, instead of
// trusting a half-written repo that looks complete.
export async function cloneFromBundle() {
  const tmp = `${PROJECT_DIR}.tmp`;
  await fs.rm(tmp, { recursive: true, force: true }); // leftover from an earlier crash
  await execFileP("git", ["clone", "--quiet", BUNDLE, tmp], { env: GIT_ENV });
  // origin pointed at the bundle file; not needed
  await execFileP("git", ["remote", "remove", "origin"], { cwd: tmp, env: GIT_ENV });
  await fs.rm(PROJECT_DIR, { recursive: true, force: true }); // anything left without a .git
  await fs.rename(tmp, PROJECT_DIR); // atomic on the same volume
}

// Pack the whole repo (all branches + full history) into ONE file.
// Written to .tmp first, then renamed: rename is atomic on the same filesystem,
// so the sync container (which watches this file) never uploads a half-written bundle.
export async function writeBundle() {
  await fs.mkdir(SYNC_DIR, { recursive: true });
  const tmp = `${BUNDLE}.tmp`;
  await git("bundle", "create", tmp, "--all");
  await fs.rename(tmp, BUNDLE);
}

// Only one git operation at a time: two commits running together would fight over .git/index.lock.
let queue = Promise.resolve();
export function serialized(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

export async function hasChanges() {
  await git("add", "-A");
  return (await git("status", "--porcelain")) !== "";
}

export async function headShort() {
  return git("rev-parse", "--short", "HEAD");
}

export const PROJECT_GIT_DIR = path.join(PROJECT_DIR, ".git");
