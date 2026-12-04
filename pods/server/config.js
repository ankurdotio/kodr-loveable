import path from "node:path";

// Two volumes in the pod:
//   sync      (shared with the sync containers)  /sync/repo.bundle      ← whole repo in one file
//   workspace (this container only)              /workspace/project/    ← the cloned Next.js app (git repo)
// The sync init container puts repo.bundle in /sync; we clone it into /workspace/project;
// after every commit we rebuild /sync/repo.bundle and the sync main container uploads it to S3.
export const WORKSPACE = path.resolve(process.env.WORKSPACE || "/workspace");
export const PROJECT_DIR = path.join(WORKSPACE, "project");
export const SYNC_DIR = path.resolve(process.env.SYNC_DIR || "/sync");
export const BUNDLE = path.join(SYNC_DIR, "repo.bundle");

export const NEXT_PORT = Number(process.env.NEXT_PORT || 3000);
export const CONTROL_PORT = Number(process.env.CONTROL_PORT || 8357);

// Auth (port 8357 is reachable from outside through <projectId>.fs.example.com).
// Every request except /health needs:  Authorization: Bearer <JWT>
// The JWT is signed by the main backend with PREVIEW_TOKEN_SECRET (HS256) and must contain
// { projectId: <this pod's project>, aud: "kodr-preview", iss: "kodr" } and an expiry (exp).
export const PROJECT_ID = process.env.PROJECT_ID || "";
export const TOKEN_SECRET = process.env.PREVIEW_TOKEN_SECRET || "";
// Keep the secret only in this module: remove it from process.env so it is NOT inherited by
// child processes (next dev runs the user's own code; npm runs install scripts; git runs hooks).
// Anyone holding this secret could sign tokens for every project.
// Note: /proc/<pid>/environ of this process still shows the original value to code running
// as the same user, so this is a first step, not the full fix.
delete process.env.PREVIEW_TOKEN_SECRET;
// Must match the backend's issuePreviewToken (backend/src/utils/jwt.js)
export const TOKEN_AUDIENCE = "kodr-preview";
export const TOKEN_ISSUER = "kodr";
// Only for local development: AUTH_DISABLED=1 turns the token check off.
export const AUTH_DISABLED = process.env.AUTH_DISABLED === "1";
// CORS settings, as raw strings; lib/cors.js checks and parses them at startup.
//   ALLOWED_ORIGINS        browser origins allowed to call this server, comma-separated,
//                          e.g. "https://example.com,http://localhost:5173"
//   ALLOWED_HEADERS        extra request headers to allow besides Authorization, Content-Type
//   CORS_ALLOW_CREDENTIALS "true" lets the browser send cookies (default: off)
export const CORS_ENV = {
  origins: process.env.ALLOWED_ORIGINS || "",
  headers: process.env.ALLOWED_HEADERS || "",
  credentials: process.env.CORS_ALLOW_CREDENTIALS || "",
};
