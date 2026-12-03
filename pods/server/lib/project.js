import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { PROJECT_DIR, BUNDLE } from "../config.js";
import { cloneFromBundle, PROJECT_GIT_DIR } from "./git.js";

const execFileP = promisify(execFile);
const exists = (p) => fs.access(p).then(() => true, () => false);

// Written after npm finished successfully. A node_modules folder alone proves nothing:
// npm may have been killed halfway (OOM, container restart) and left it incomplete.
const INSTALL_MARKER = path.join(PROJECT_DIR, "node_modules", ".kodr-install-ok");

// Install dependencies. Bundles never contain node_modules, so this runs after every clone.
// clean=true  → npm ci: exact versions from package-lock.json (fresh install, wipes node_modules)
// clean=false → npm install: updates node_modules in place (used while next dev is running)
export async function installDependencies({ clean = true } = {}) {
  const hasLock = await exists(path.join(PROJECT_DIR, "package-lock.json"));
  const cmd = clean && hasLock ? "ci" : "install";
  const args = [cmd, "--no-audit", "--no-fund"];
  console.log(`[mini] running npm ${args[0]}...`);
  await fs.rm(INSTALL_MARKER, { force: true }); // if npm dies now, the next start installs again
  await execFileP("npm", args, { cwd: PROJECT_DIR, maxBuffer: 50 * 1024 * 1024 });
  await fs.writeFile(INSTALL_MARKER, `${new Date().toISOString()} npm ${cmd}\n`);
  console.log("[mini] dependencies installed");
}

// Get the project ready before next dev starts.
// The sync container runs first (as an init container) and always leaves a bundle in sync/:
// this project's bundle from S3, or the default Next.js bundle for a new project.
export async function prepareProject() {
  if (await exists(PROJECT_GIT_DIR)) {
    // Only the container restarted; the volume (and the repo in it) survived.
    console.log("[mini] project already in volume");
  } else if (await exists(BUNDLE)) {
    console.log("[mini] restoring project from bundle");
    await cloneFromBundle(); // clears any half-finished earlier attempt itself
  } else {
    throw new Error(
      `no bundle at ${BUNDLE} — the sync init container should have placed one (project or default bundle)`
    );
  }

  // No marker → never installed, or the last install did not finish: install from scratch
  if (!(await exists(INSTALL_MARKER))) {
    await installDependencies();
  }
}
