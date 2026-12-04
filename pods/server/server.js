// Mini HTTP server — the main process of the app container.
// Core (this file): prepares the project from the bundle, starts and supervises next dev,
// health check, graceful shutdown. Feature routes live in routes/.
import express from "express";
import { spawn } from "node:child_process";
import path from "node:path";
import { WORKSPACE, PROJECT_DIR, NEXT_PORT, CONTROL_PORT, CORS_ENV } from "./config.js";
import { state } from "./lib/state.js";
import { prepareProject } from "./lib/project.js";
import { gitRoutes } from "./routes/git.js";
import { fsRoutes } from "./routes/fs.js";
import { cliRoutes } from "./routes/cli.js";
import { requireAuth, checkAuthConfig } from "./lib/auth.js";
import { makeCors, parseOrigins, parseHeaders, parseBool } from "./lib/cors.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Refuse to start without auth settings (unless AUTH_DISABLED=1 for local development)
// or with a broken CORS setting (a typo there would silently block or allow the wrong sites).
let cors;
try {
  checkAuthConfig();
  cors = makeCors({
    origins: parseOrigins(CORS_ENV.origins),
    headers: parseHeaders(CORS_ENV.headers),
    credentials: parseBool(CORS_ENV.credentials),
  });
} catch (err) {
  console.error(`[mini] ${err.message}`);
  process.exit(1);
}

function startNext() {
  const bin = path.join(PROJECT_DIR, "node_modules", ".bin", "next");
  const next = spawn(bin, ["dev", "-H", "0.0.0.0", "-p", String(NEXT_PORT)], {
    cwd: PROJECT_DIR,
    stdio: "inherit",
  });
  state.next = next;
  console.log(`[mini] next dev started (pid ${next.pid})`);

  // Spawn itself failed (e.g. node_modules/.bin/next missing): "exit" may never come,
  // so exit here too and let Kubernetes restart the container.
  next.on("error", (err) => {
    console.error(`[mini] could not run next dev: ${err.message}`);
    state.next = null;
    if (state.phase !== "stopping") process.exit(1);
  });

  next.on("exit", (code, signal) => {
    console.log(`[mini] next dev exited (code ${code}, signal ${signal})`);
    state.next = null;
    // Unexpected death → exit, so Kubernetes restarts the container (with backoff).
    // Next.js survives code errors by itself; this only happens if its process dies.
    if (state.phase !== "stopping") {
      console.error("[mini] next dev died unexpectedly, exiting so Kubernetes restarts the container");
      process.exit(1);
    }
  });
}

const app = express();
app.disable("x-powered-by");
app.use(cors); // answers browser preflight requests before anything else
app.use(express.json({ limit: "5mb" }));

// Liveness probe — no token needed (Kubernetes calls it). Answers during preparation too,
// so a long npm install isn't mistaken for a dead server. Reveals nothing about the project.
app.get("/health", (req, res) => {
  res.json({ ok: true, phase: state.phase, next: state.next ? "running" : "stopped" });
});

// API routes, each group under its own prefix. Everything under /api needs a valid
// token for THIS project.
//   /api/git/*  commit, history, restore
//   /api/fs/*   tree, read, write, delete files
//   /api/cli/*  run allow-listed commands
app.use("/api", requireAuth);
app.use("/api/git", gitRoutes);
app.use("/api/fs", fsRoutes);
app.use("/api/cli", cliRoutes);

// Unknown paths → JSON 404 (instead of Express's HTML page)
app.use((req, res) => {
  res.status(404).json({ ok: false, error: `not found: ${req.method} ${req.path}` });
});

// Errors thrown in async routes (Express 5 forwards them here)
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500; // e.g. 400 for invalid JSON bodies
  if (status >= 500) console.error("[mini] request failed:", err.message);
  res.status(status).json({ ok: false, error: err.message });
});

// Listen first, then prepare: /health must answer while the bundle is cloned and npm installs.
const server = app.listen(CONTROL_PORT, "0.0.0.0", async () => {
  console.log(`[mini] control server on :${CONTROL_PORT} (pid ${process.pid}), workspace = ${WORKSPACE}`);
  try {
    await prepareProject();
    if (state.phase === "stopping") return;
    state.phase = "ready";
    startNext();
  } catch (err) {
    console.error("[mini] failed to prepare project:", err.message);
    process.exit(1); // Kubernetes restarts the container and we try again
  }
});

// Stop next dev: SIGTERM up to 3 times (2s apart), then SIGKILL.
async function stopNext() {
  const child = state.next;
  if (!child) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));

  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log(`[mini] SIGTERM to next dev (attempt ${attempt}/3)`);
    child.kill("SIGTERM");
    const stopped = await Promise.race([exited.then(() => true), sleep(2000).then(() => false)]);
    if (stopped) return;
  }

  console.error("[mini] next dev ignored 3 SIGTERMs, sending SIGKILL");
  child.kill("SIGKILL");
  await exited;
}

// Graceful shutdown: Kubernetes sends SIGTERM (Ctrl+C sends SIGINT).
async function shutdown(signal) {
  if (state.phase === "stopping") return;
  state.phase = "stopping";
  console.log(`[mini] ${signal} received, shutting down`);

  // Never take longer than 10s (Kubernetes SIGKILLs at 30s; the sync container needs the rest)
  setTimeout(() => {
    console.error("[mini] shutdown timed out, forcing exit");
    process.exit(1);
  }, 10_000).unref();

  server.close();
  await stopNext();
  console.log("[mini] next dev stopped, exiting cleanly");
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
