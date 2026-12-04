// File-system routes: read, list, write, rename and delete files in the user's project.
// The AI agent's file tools call these. Every path is checked by safePath, so nothing
// outside the project (or inside node_modules / .next / .git) can be touched.
import { Router } from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { PROJECT_DIR } from "../config.js";
import { state } from "../lib/state.js";
import { serialized } from "../lib/git.js";

export const fsRoutes = Router();

const BLOCKED_TOP = ["node_modules", ".next", ".git"];
const MAX_READ_BYTES = 1024 * 1024; // 1 MB
const MAX_TREE_ENTRIES = 2000;

// Turn a relative path from the agent into a safe absolute path inside the project
export function safePath(relPath) {
  if (typeof relPath !== "string" || relPath.length === 0) {
    throw new Error("path must be a non-empty string");
  }
  const abs = path.resolve(PROJECT_DIR, relPath);
  if (!abs.startsWith(PROJECT_DIR + path.sep)) {
    throw new Error(`path escapes workspace: ${relPath}`);
  }
  const top = path.relative(PROJECT_DIR, abs).split(path.sep)[0];
  if (BLOCKED_TOP.includes(top)) {
    throw new Error(`not allowed: ${relPath}`);
  }
  return abs;
}

// safePath only looks at the TEXT of the path. A symlink inside the project (e.g. one the
// user's code or an npm script created: app/evil → /etc) would still lead outside.
// So also follow the real path on disk:
//   - the nearest folder that exists on the way to the target must really be inside the project
//   - the target itself must not be a symlink (unless allowSymlink: delete removes the link only)
let rootReal = null; // realpath of PROJECT_DIR, cached (the folder never moves while we run)

async function nearestExistingRealDir(abs) {
  let dir = path.dirname(abs);
  for (;;) {
    try {
      return await fs.realpath(dir);
    } catch (err) {
      if (err.code !== "ENOENT" && err.code !== "ENOTDIR") throw err;
      dir = path.dirname(dir); // not created yet → check its parent
    }
  }
}

export async function realSafePath(relPath, { allowSymlink = false } = {}) {
  const abs = safePath(relPath);
  rootReal ??= await fs.realpath(PROJECT_DIR);
  const real = await nearestExistingRealDir(abs);
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) {
    throw new Error(`path escapes workspace through a symlink: ${relPath}`);
  }
  if (!allowSymlink) {
    const st = await fs.lstat(abs).catch(() => null);
    if (st?.isSymbolicLink()) throw new Error(`symlinks are not allowed: ${relPath}`);
  }
  return abs;
}

// Changes to files run in the same queue as commits, restores and npm commands
// (serialized in lib/git.js), so a commit never captures half of a multi-file write and
// npm never runs while files are being moved. Reads (tree, file) don't wait.
// The callback returns { status, body }.
const reply = (status, body) => ({ status, body });
async function mutate(res, fn) {
  const { status, body } = await serialized(fn);
  res.status(status).json(body);
}

const toRel = (abs) => path.relative(PROJECT_DIR, abs).split(path.sep).join("/");

// File routes need the project to exist (it is cloned from the bundle at startup)
fsRoutes.use(["/files", "/tree", "/rename"], (req, res, next) => {
  if (state.phase !== "ready") {
    return res.status(503).json({ ok: false, error: `project not ready (${state.phase})` });
  }
  next();
});

// GET /api/fs/files?path=app/page.js → read one file
fsRoutes.get("/files", async (req, res) => {
  let abs;
  try {
    abs = await realSafePath(req.query.path);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat) return res.status(404).json({ ok: false, error: `not found: ${req.query.path}` });
  if (stat.isDirectory()) return res.status(400).json({ ok: false, error: `is a directory: ${req.query.path} (use GET /api/fs/tree)` });
  if (stat.size > MAX_READ_BYTES) return res.status(413).json({ ok: false, error: `file too large (${stat.size} bytes, max ${MAX_READ_BYTES})` });

  const content = await fs.readFile(abs, "utf8");
  res.json({ ok: true, path: toRel(abs), size: stat.size, content });
});

// GET /api/fs/tree?path=app → list files (recursively), skipping node_modules / .next / .git
fsRoutes.get("/tree", async (req, res) => {
  let root = PROJECT_DIR;
  if (req.query.path) {
    try {
      root = await realSafePath(req.query.path); // the walk itself skips symlinks
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
  }
  const rootStat = await fs.stat(root).catch(() => null);
  if (!rootStat?.isDirectory()) return res.status(404).json({ ok: false, error: `not a folder: ${req.query.path}` });

  const files = [];
  let truncated = false;
  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_TREE_ENTRIES) { truncated = true; return; }
      const abs = path.join(dir, entry.name);
      if (dir === PROJECT_DIR && BLOCKED_TOP.includes(entry.name)) continue;
      if (entry.isDirectory()) await walk(abs);
      else if (entry.isFile()) files.push(toRel(abs));
    }
  }
  await walk(root);
  res.json({ ok: true, files, truncated });
});

// PUT /api/fs/files { files: [{ path: "app/page.js", content: "..." }] } → write files
fsRoutes.put("/files", async (req, res) => {
  const files = req.body?.files;
  if (!Array.isArray(files) || files.length === 0) {
    return res.status(400).json({ ok: false, error: "body must be { files: [{ path, content }] }" });
  }

  // 1. check every file first — reject the whole batch if any is invalid
  const targets = [];
  try {
    for (const f of files) {
      if (typeof f.content !== "string") throw new Error(`content must be a string: ${f.path}`);
      targets.push([await realSafePath(f.path), f.content]);
    }
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }

  // 2. only then write them. A write can still fail on disk (full volume, a file where a
  // folder should be). Then tell the caller exactly which files were already written.
  await mutate(res, async () => {
    const written = [];
    for (const [abs, content] of targets) {
      try {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content, "utf8");
      } catch (err) {
        console.error("[mini] write failed:", err.message);
        return reply(500, { ok: false, error: err.message, written, failed: toRel(abs) });
      }
      written.push(toRel(abs));
    }
    return reply(200, { ok: true, written });
  });
});

// DELETE /api/fs/files { paths: ["app/old/page.js", "app/old"] } → delete files or folders
fsRoutes.delete("/files", async (req, res) => {
  const paths = req.body?.paths;
  if (!Array.isArray(paths) || paths.length === 0) {
    return res.status(400).json({ ok: false, error: "body must be { paths: [\"...\"] }" });
  }

  // check every path first — reject the whole batch if any is invalid
  // A symlink may be deleted: fs.rm removes the link itself, never what it points to.
  const targets = [];
  try {
    for (const p of paths) targets.push(await realSafePath(p, { allowSymlink: true }));
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }

  await mutate(res, async () => {
    const deleted = [];
    const notFound = [];
    for (const abs of targets) {
      const exists = await fs.lstat(abs).catch(() => null); // lstat: a dangling link still counts
      if (!exists) { notFound.push(toRel(abs)); continue; }
      await fs.rm(abs, { recursive: true, force: true });
      deleted.push(toRel(abs));
    }
    return reply(200, { ok: true, deleted, notFound });
  });
});

// POST /api/fs/rename { from: "app/old.js", to: "app/new.js", overwrite?: false } → rename or move
// Works for files and whole folders in one step (atomic on the same disk), and for any
// file type: the content is never read, so images and other binary files stay intact.
fsRoutes.post("/rename", async (req, res) => {
  const { from, to, overwrite = false } = req.body ?? {};
  if (typeof overwrite !== "boolean") {
    return res.status(400).json({ ok: false, error: "overwrite must be true or false" });
  }

  let src, dest;
  try {
    src = await realSafePath(from);
    dest = await realSafePath(to);
  } catch (err) {
    return res.status(400).json({ ok: false, error: err.message });
  }
  if (src === dest) return res.status(400).json({ ok: false, error: "from and to are the same path" });

  // Checks and the move run in the queue: nothing may change these paths in between
  await mutate(res, async () => {
    const srcStat = await fs.stat(src).catch(() => null);
    if (!srcStat) return reply(404, { ok: false, error: `not found: ${from}` });

    // A folder cannot be moved inside itself (app → app/sub/app)
    if (srcStat.isDirectory() && dest.startsWith(src + path.sep)) {
      return reply(400, { ok: false, error: `cannot move a folder inside itself: ${from} → ${to}` });
    }

    const destStat = await fs.stat(dest).catch(() => null);
    // Replacing a folder that contains the source (lib/a → lib) would delete the source
    // together with the folder before it is moved. Check before any fs.rm.
    if (destStat?.isDirectory() && src.startsWith(dest + path.sep)) {
      return reply(400, { ok: false, error: `cannot replace a folder that contains the source: ${from} → ${to}` });
    }
    if (destStat) {
      if (!overwrite) {
        return reply(409, { ok: false, error: `already exists: ${to} (send overwrite: true to replace it)` });
      }
      if (destStat.isDirectory() !== srcStat.isDirectory()) {
        return reply(409, { ok: false, error: `cannot replace a ${destStat.isDirectory() ? "folder" : "file"} with a ${srcStat.isDirectory() ? "folder" : "file"}: ${to}` });
      }
      await fs.rm(dest, { recursive: true, force: true });
    }

    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.rename(src, dest);
    return reply(200, { ok: true, from: toRel(src), to: toRel(dest), type: srcStat.isDirectory() ? "folder" : "file" });
  });
});
