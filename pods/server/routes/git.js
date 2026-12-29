// Version history routes: commit, history, restore.
// Every commit or restore rebuilds sync/repo.bundle; the sync container sees the new
// bundle and uploads it to S3.
import { Router } from "express";
import { git, writeBundle, serialized, hasChanges, headShort } from "../lib/git.js";
import { installDependencies } from "../lib/project.js";
import { state } from "../lib/state.js";

export const gitRoutes = Router();

// Git routes only work once the project has been restored from the bundle.
gitRoutes.use((req, res, next) => {
  if (state.phase !== "ready") {
    return res.status(503).json({ ok: false, error: `project not ready (${state.phase})` });
  }
  next();
});

// POST /api/git/commit { message } → commit all changes, then rebuild the bundle
gitRoutes.post("/commit", async (req, res) => {
  const message = req.body?.message;
  if (typeof message !== "string" || !message.trim()) {
    return res.status(400).json({ ok: false, error: "message is required" });
  }

  const result = await serialized(async () => {
    if (!(await hasChanges())) return { committed: false };
    await git("commit", "--quiet", "-m", message.trim());
    await writeBundle();
    return { committed: true, sha: await headShort() };
  });
  res.json({ ok: true, ...result });
});

// GET /api/git/history?limit=50 → newest first
gitRoutes.get("/history", async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 500);
  const out = await git("log", `-n${limit}`, "--format=%H%x1f%h%x1f%s%x1f%aI%x1e");
  const commits = out
    .split("\x1e")
    .map((rec) => rec.trim())
    .filter(Boolean)
    .map((rec) => {
      const [sha, short, message, date] = rec.split("\x1f");
      return { sha, short, message, date };
    });
  res.json({ ok: true, commits });
});

// POST /api/git/restore { commit } → make the files exactly like that commit, saved as a NEW commit.
// History is never rewritten: v1 → v2 → v3 → "Restore to v2". The user can always go forward again.
gitRoutes.post("/restore", async (req, res) => {
  const commit = req.body?.commit;
  if (typeof commit !== "string" || !/^[0-9a-f]{4,40}$/i.test(commit)) {
    return res.status(400).json({ ok: false, error: "commit must be a commit sha" });
  }

  const result = await serialized(async () => {
    let target;
    try {
      target = await git("rev-parse", "--verify", "--quiet", `${commit}^{commit}`);
    } catch {
      return { status: 404, body: { ok: false, error: `commit not found: ${commit}` } };
    }

    // Never lose work: if there are uncommitted edits, save them as a commit first.
    if (await hasChanges()) {
      await git("commit", "--quiet", "-m", "Auto-save before restore");
    }

    const head = await git("rev-parse", "HEAD");
    const depsChanged =
      (await git("diff", "--name-only", head, target, "--", "package.json", "package-lock.json")) !== "";

    // Make the index and the files on disk match the target commit
    // (also deletes files that didn't exist in that version).
    await git("read-tree", "-u", "--reset", target);

    if ((await git("status", "--porcelain")) === "") {
      return { status: 200, body: { ok: true, restored: false, reason: "already at that version" } };
    }

    const subject = await git("log", "-1", "--format=%s", target);
    const short = await git("rev-parse", "--short", target);
    await git("commit", "--quiet", "-m", `Restore to ${short} (${subject})`);
    await writeBundle();

    const sha = await headShort();
    // The restore itself is complete here (committed + bundle written). An older version may
    // need different packages; if npm fails, still report the restore as done, plus the error,
    // so the caller doesn't think the restore failed and try it again. The install marker
    // stays missing, so the next container start installs again.
    if (depsChanged) {
      try {
        await installDependencies({ clean: false });
      } catch (err) {
        console.error("[mini] npm install after restore failed:", err.message);
        const installError = err.message.slice(-2000); // npm output can be long; the end has the reason
        return { status: 200, body: { ok: true, restored: true, sha, from: short, depsChanged, installError } };
      }
    }

    return { status: 200, body: { ok: true, restored: true, sha, from: short, depsChanged } };
  });
  res.status(result.status).json(result.body);
});
