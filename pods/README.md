# Preview Pod — App Container

This folder builds the **app container** that runs inside every project's **preview pod** in Kodr Loveable, a Lovable-style AI website builder.

When a user builds a website by chatting with the AI, this container:

1. **Rebuilds the user's Next.js project** from a saved copy (a *git bundle*).
2. **Runs a live preview** of the site with `next dev`, so changes appear in the browser within a second.
3. **Keeps a version history** of every change, so the user can go back to any earlier version ("the red button was better, go back").
4. **Runs safe CLI commands** for the AI, such as `npm install axios` when the code needs a new package.

> **In one sentence:** the AI edits files, the preview updates live, every finished change is saved as a version, and the whole history is packed into one file that gets backed up to S3.

---

## Contents

1. [The big picture](#1-the-big-picture)
2. [Key ideas, explained simply](#2-key-ideas-explained-simply)
3. [What happens, step by step](#3-what-happens-step-by-step)
4. [Folder layout](#4-folder-layout)
5. [API reference](#5-api-reference)
6. [Configuration](#6-configuration)
7. [Run it yourself](#7-run-it-yourself)
8. [Try the features (walkthrough)](#8-try-the-features-walkthrough)
9. [The template bundle](#9-the-template-bundle)
10. [Design decisions (why it works this way)](#10-design-decisions-why-it-works-this-way)
11. [How the other parts connect](#11-how-the-other-parts-connect)
12. [Troubleshooting](#12-troubleshooting)
13. [Status and limitations](#13-status-and-limitations)
14. [What has been built (change history)](#14-what-has-been-built-change-history)

---

## 1. The big picture

Every project a user opens gets its **own pod** (a small group of containers in Kubernetes). This folder is one of the containers in that pod.

```mermaid
flowchart LR
  U[User's browser] -->|abc123.preview.example.com| R[Router]
  A[AI agent in backend] -->|abc123.fs.example.com| R
  R -->|Service port 80 → 3000| N
  R -->|port 8357| M
  subgraph Pod["Pod: project-abc123"]
    subgraph App["App container (this folder)"]
      M[Mini HTTP server :8357] -->|starts & supervises| N[next dev :3000]
    end
    S[Sync container<br/>teammate's part]
    V1[(volume: sync<br/>/sync/repo.bundle)]
    V2[(volume: workspace<br/>/workspace/project)]
    M --- V1
    M --- V2
    N --- V2
    S --- V1
  end
  S <-->|download / upload| S3[(Amazon S3)]
```

Text version:

```
Pod: project-<mongoId>
├── sync container (teammate)    init: download bundle from S3 → main: upload bundle when it changes
├── volume "sync"      (shared by both containers)   /sync/repo.bundle    ← whole project history in one file
├── volume "workspace" (app container only)          /workspace/project   ← the Next.js app (a git repo)
└── app container (this folder)
      node server.js  :8357   ──starts──▶   next dev  :3000
```

| Address (through the router) | Port | What answers |
|---|---|---|
| `<projectId>.preview.example.com` | Service port **80** → container **3000** | `next dev`: the live preview the user sees |
| `<projectId>.fs.example.com` | **8357** | the mini HTTP server: files, CLI commands, commits, history, restore |

The Service `project-<mongoId>` has three ports: **80** → 3000 (what the router uses for the preview, `PROJECT_SERVICE_PORT=80`), **3000** → 3000 (same preview, for port-forwarding and tests) and **8357** → 8357 (the API, `FS_SERVICE_PORT=8357`).

---

## 2. Key ideas, explained simply

| Term | What it means here |
|---|---|
| **Pod** | A small group of containers that Kubernetes runs together on one machine. They can share folders (volumes). One pod per open project. |
| **Container** | A packaged, isolated program with everything it needs (Node, git, our code). Built from the `Dockerfile`. |
| **Volume** | A folder that containers in a pod can share. We use two `emptyDir` volumes: they start empty and live as long as the pod. |
| **Mini HTTP server** | Our Node.js/Express server (`server/server.js`). It prepares the project, starts `next dev`, and exposes the API on port 8357. |
| **`next dev`** | Next.js's development server. It shows the website and **hot reloads**: when a file changes, the page updates without a refresh. |
| **Git repo** | The user's project folder is a git repository, so every saved change is a *commit* (a version) that we can go back to. |
| **Git bundle** | The **entire** git repo (all files, all versions) packed into **one file**: `repo.bundle`. Easy to upload and download. `git clone repo.bundle` rebuilds the full project with its history. |
| **Template bundle** | A bundle containing only the Next.js boilerplate. Every new project starts from it. It is created and stored in S3 by the sync side. |
| **Sync container** | A teammate's container. Before our container starts, it downloads the bundle from S3 into `/sync`. While the pod runs, it uploads the bundle back to S3 whenever it changes. |
| **Init container** | A container that runs to completion **before** the main containers start. The sync container's download step runs this way, so the bundle is always ready when our server starts. |

---

## 3. What happens, step by step

### 3.1 A project is opened (pod starts)

1. **Sync init container** downloads this project's bundle from S3 into `/sync/repo.bundle`.
   For a brand-new project there is no saved bundle, so it uses the **template bundle** (the Next.js boilerplate) instead.
2. **Our server starts** and immediately listens on port 8357, so the health check answers while setup is still running.
3. **Restore the project:**
   - If `/workspace/project/.git` already exists, the container was just restarted. Keep it as is.
   - Otherwise, clone `/sync/repo.bundle` into `/workspace/project.tmp`, then rename it to `/workspace/project`. This brings back every file and the full history. Because the rename happens only after the clone finished, a crash mid-clone never leaves a half repo that looks complete; the next start just clones again.
4. **Install packages:** if the marker file `node_modules/.kodr-install-ok` is missing, run `npm ci` (exact versions from `package-lock.json`). The marker is written only after npm finished successfully, so an install that was killed halfway (out of memory, container restart) is redone instead of trusted. Bundles never contain `node_modules`, so this runs after every fresh clone.
5. **Start `next dev`** on port 3000. The preview is now live.

If there is no bundle at all, the server prints a clear error and exits. Kubernetes then restarts it and tries again.

### 3.2 The AI changes the website

1. The AI agent sends the new file contents (`PUT /api/fs/files`).
2. The files are written into `/workspace/project`.
3. `next dev` notices the change and **hot reloads**. The user sees the update in about a second, with no refresh.

### 3.2b The AI needs a new package

1. The AI writes code that uses, say, `axios`.
2. Its CLI tool calls `POST /api/cli/exec` with `{ "command": "npm", "args": ["install", "axios"] }`.
3. The server checks the command is allowed and runs it in the project folder. `package.json` and `node_modules` are updated, and `next dev` picks the package up.
4. The result (exit code and output) goes back to the AI, so it can react to errors.

### 3.3 A change is finished → save a version

1. The backend calls `POST /api/git/commit` with a message, e.g. `"Add login page"`.
2. The server runs `git add -A` and `git commit`. That's a new version.
3. The server **rebuilds `/sync/repo.bundle`**.
4. The sync container sees the new bundle and uploads it to S3. The work is now safe even if the pod disappears.

One commit = one finished user request, not one per file, so the history reads like the user's requests.

### 3.4 The user wants an older version back

1. `GET /api/git/history` lists all versions, newest first.
2. `POST /api/git/restore` with a version's id makes every file exactly like that version.
3. The restore is saved as a **new commit**: `v1 → v2 → v3 → "Restore to v2"`. Nothing is deleted, so the user can change their mind again.
4. Unsaved edits are auto-committed first, so nothing is lost. The bundle is rebuilt, and if that version used different packages, they are reinstalled (`npm install`, which also rewrites the install marker).

### 3.5 Something goes wrong, or the pod stops

| Situation | What happens |
|---|---|
| The AI writes broken code | `next dev` shows an error in the preview but keeps running. It recovers when the code is fixed. |
| The `next dev` process itself dies, or can't be started at all | The server exits with code 1. Kubernetes restarts the container, and the project is still in the `workspace` volume, so it comes back quickly. |
| The pod is deleted (e.g. idle for 15 minutes) | Kubernetes sends **SIGTERM**. The server stops accepting requests, asks `next dev` to stop (SIGTERM up to 3 times, 2 s apart), force-kills it with **SIGKILL** if needed, and exits, always within 10 seconds. The latest bundle is already in S3. |
| The user reopens the project later | A new pod starts. The sync init container downloads the latest bundle, and everything comes back with full history. |

---

## 4. Folder layout

```
pods/
├── server/               The mini HTTP server (Node.js + Express 5, JavaScript ES modules)
│   ├── server.js         Core: prepare project, start/supervise next dev, /health, shutdown
│   ├── config.js         Paths, ports and auth settings (read from environment variables)
│   ├── .env.example      Local settings template (copy to .env, which git ignores)
│   ├── lib/
│   │   ├── auth.js       Token check (JWT) for port 8357
│   │   ├── cors.js       CORS: which browser origins may call port 8357
│   │   ├── git.js        Runs git safely, clones and writes the bundle atomically; the queue (one change at a time)
│   │   ├── project.js    Startup: clone from the bundle, npm ci (+ install marker)
│   │   └── state.js      Shared state: phase (preparing / ready / stopping), next dev process
│   ├── routes/
│   │   ├── git.js        POST /api/git/commit, GET /api/git/history, POST /api/git/restore
│   │   ├── cli.js        POST /api/cli/exec (allow-listed npm commands)
│   │   └── fs.js         GET /api/fs/files, GET /api/fs/tree, PUT /api/fs/files, POST /api/fs/rename, DELETE /api/fs/files
│   ├── scripts/
│   │   └── make-token.js Creates a test token
│   └── test/             Unit tests (npm test, Node's built-in test runner)
├── Dockerfile            Builds the container image (Node 22 + git + tini)
├── .dockerignore         Keeps node_modules and build output out of the image
├── pod.yml               A test Pod + Service for Docker Desktop Kubernetes (busybox seeds the bundle, no S3)
├── pod.full.yml          The production Pod + Service template, with Adnan's S3 sync containers
├── test-k8s.sh           One command: build, deploy and test the pod in Kubernetes
└── README.md             This file

```

---

## 5. API reference

All endpoints are on port **8357** and use JSON.

### All endpoints at a glance

Endpoints are grouped under prefixes: **`/api/git`** (versions), **`/api/fs`** (files) and **`/api/cli`** (commands). `/health` stays at the root because Kubernetes probes call it without a token. Unknown paths return a JSON `404`.

| Area | Method | Path | What it does | Token? |
|---|---|---|---|---|
| Health | `GET` | `/health` | Is the server alive? Phase: preparing / ready / stopping | No |
| Files | `GET` | `/api/fs/tree?path=app` | List files (recursive) | Yes |
| Files | `GET` | `/api/fs/files?path=app/page.js` | Read one file | Yes |
| Files | `PUT` | `/api/fs/files` | Write one or more files (creates folders) | Yes |
| Files | `POST` | `/api/fs/rename` | Rename or move a file or folder | Yes |
| Files | `DELETE` | `/api/fs/files` | Delete files or folders | Yes |
| CLI | `POST` | `/api/cli/exec` | Run an allowed npm command (install, uninstall, ls, outdated, run lint) | Yes |
| Versions | `POST` | `/api/git/commit` | Save all changes as a version, rebuild the bundle | Yes |
| Versions | `GET` | `/api/git/history?limit=50` | List versions, newest first | Yes |
| Versions | `POST` | `/api/git/restore` | Bring back an earlier version as a new commit | Yes |

A typical AI turn: `GET /api/fs/tree` → `GET /api/fs/files` → `PUT /api/fs/files` (preview updates) → `POST /api/cli/exec` if a package is needed → `POST /api/git/commit` once the request is finished.

### Authentication (every endpoint except `/health`)

Port 8357 is reachable from outside through `<projectId>.fs.example.com`, so every request must carry a **token**:
```
Authorization: Bearer <token>
```
The token is a **JWT** that the main backend signs with a shared secret (`PREVIEW_TOKEN_SECRET`, algorithm HS256). It must contain:

| Claim | Value |
|---|---|
| `projectId` | this pod's project (its MongoDB id), must equal the pod's `PROJECT_ID` |
| `sub` | the user's id (the backend always sets it; the pod doesn't check it) |
| `aud` | `"kodr-preview"` |
| `iss` | `"kodr"` |
| `exp` | an expiry time (e.g. 1 hour). **Required:** a token without `exp` is rejected |

Only `HS256` is accepted.

The backend already creates exactly these tokens in `issuePreviewToken` (`backend/src/utils/jwt.js`):
```js
jwt.sign({ sub: String(userId), projectId: String(projectId) }, env.previewTokenSecret,
  { algorithm: "HS256", issuer: "kodr", audience: "kodr-preview", expiresIn, jwtid: randomUUID() });
```
For testing by hand, from `pods/server`: `npm run token <projectId> [expiresIn] [userId]` (reads the secret from `.env`), or `PREVIEW_TOKEN_SECRET=<secret> node scripts/make-token.js <projectId> 1h`. It signs the same claims as the backend (`userId` defaults to `000000000000000000000001`).

| Problem | Response |
|---|---|
| No token | `401` `missing token` |
| Wrong secret, expired, wrong audience or issuer, other algorithm, broken token | `401` `invalid token: …` |
| Token without `exp` (it would never expire) | `401` `token has no expiry` |
| Valid token for a **different** project | `403` `token is for a different project` |

**CORS** (`lib/cors.js`): a browser page on another origin (the main app) may call this server only if its origin is listed in `ALLOWED_ORIGINS`. Preflight `OPTIONS` requests from listed origins get `204` with the CORS headers; others get `403`. There is never a `*` wildcard.
- Origins are compared **normalized** on both sides (trimmed, lowercase, no trailing `/`), so `HTTP://App.Localhost/` in the setting matches the browser's `http://app.localhost`. Empty entries and duplicates are ignored. The response echoes the origin exactly as the browser sent it.
- A broken setting (`*`, a path like `https://x.com/app`, not an http(s) origin, a bad header name) makes the server **refuse to start** with a clear message, instead of silently blocking or allowing the wrong sites.
- Allowed request headers are always `Authorization, Content-Type`; `ALLOWED_HEADERS` adds more (e.g. `X-Request-Id`).
- `CORS_ALLOW_CREDENTIALS=true` adds `Access-Control-Allow-Credentials: true` (needed only if the frontend sends cookies, e.g. the `previewToken` cookie, to the fs domain). Off by default.
- Every response has `Vary: Origin`, so caches never mix answers for different sites.
- In the cluster the **router** answers CORS for `<id>.fs.…` with its own list, `FS_ALLOWED_ORIGINS` (`http://app.localhost,http://localhost:5173` today). Keep both lists the same; the pod's list matters when it is called directly (local dev, port-forward).

All `curl` examples below leave the header out for readability. Add `-H "Authorization: Bearer $TOKEN"`, or run the server with `AUTH_DISABLED=1` for local development.

### `GET /health`
Is the server alive, and how far along is it?
```json
{ "ok": true, "phase": "ready", "next": "running" }
```
- `phase`: `preparing` (cloning or installing) → `ready` → `stopping`
- `next`: `running` or `stopped`

Kubernetes calls this to check the container is alive. It answers during setup too.

### `POST /api/git/commit`
Save all current changes as a new version, then rebuild the bundle.
```bash
curl -X POST localhost:8357/api/git/commit -H "Content-Type: application/json" \
  -d '{"message":"Add login page"}'
```
```json
{ "ok": true, "committed": true, "sha": "7cda373" }
```
If nothing changed: `{ "ok": true, "committed": false }`. Missing or empty `message`: `400`.

### `GET /api/git/history?limit=50`
List versions, newest first (default 50, max 500).
```json
{ "ok": true, "commits": [
  { "sha": "2b4065b2f5…", "short": "2b4065b", "message": "Make button green", "date": "2026-12-01T13:41:39+05:30" },
  { "sha": "7cda3733fb…", "short": "7cda373", "message": "Add login page",    "date": "2026-12-01T13:41:39+05:30" },
  { "sha": "25f7486639…", "short": "25f7486", "message": "Initial Next.js boilerplate", "date": "…" }
]}
```

### `POST /api/git/restore`
Bring back an earlier version, saved as a new commit.
```bash
curl -X POST localhost:8357/api/git/restore -H "Content-Type: application/json" \
  -d '{"commit":"7cda373"}'
```
```json
{ "ok": true, "restored": true, "sha": "188849e", "from": "7cda373", "depsChanged": false }
```
- If that version needs different packages (`depsChanged: true`), `npm install` runs after the restore. If npm fails (e.g. a package no longer exists), the restore **still succeeded** and the answer is still `200`, with the reason added:
  `{ "ok": true, "restored": true, "sha": "8d289cf", "from": "399b5c2", "depsChanged": true, "installError": "Command failed: npm install … E404 …" }`
  (the last 2,000 characters of npm's output). The install marker stays missing, so the next container start installs again; or fix `package.json` and run `npm install` via `/api/cli/exec`.
- Already at that version: `{ "ok": true, "restored": false, "reason": "already at that version" }`
- Unknown version: `404`. Not a valid id: `400`.

### File-system endpoints

All paths are **relative to the project root** (`app/page.js`, not `/workspace/project/app/page.js`). Paths that leave the project (`../`) or point into `node_modules/`, `.next/` or `.git/` are rejected with `400`.

**Symlinks:** the text check above is not enough on its own, because a symlink inside the project (e.g. `app/evil` → `/etc`, created by the user's code or an npm script) would still lead outside. So every file route also follows the **real path** on disk: the nearest existing folder on the way to the target must really be inside the project (otherwise `400 path escapes workspace through a symlink`), and read, write, tree and rename refuse a target that is itself a symlink (`400 symlinks are not allowed`). `DELETE` may remove a symlink: it deletes the link, never what it points to. `GET /api/fs/tree` never lists or follows symlinks.

#### `GET /api/fs/tree?path=app`
List files (recursively). `path` is optional; without it, the whole project is listed. `node_modules`, `.next` and `.git` are skipped. At most 2,000 entries (`truncated: true` if cut).
```bash
curl "localhost:8357/api/fs/tree?path=app"
```
```json
{ "ok": true, "files": ["app/favicon.ico", "app/globals.css", "app/layout.js", "app/page.js"], "truncated": false }
```
`404` if `path` is not an existing folder, `400` for a bad path.

#### `GET /api/fs/files?path=app/page.js`
Read one file (UTF-8, max 1 MB).
```bash
curl "localhost:8357/api/fs/files?path=app/layout.js"
```
```json
{ "ok": true, "path": "app/layout.js", "size": 624, "content": "import { Geist } ..." }
```
`404` if it doesn't exist, `400` if it's a folder (use `/api/fs/tree`) or `path` is missing, `413` if larger than 1 MB.
The content is always decoded as UTF-8 text, so **binary files (images, fonts) do not come back intact**. To move or rename them, use `POST /api/fs/rename`, which never reads the content.

#### `PUT /api/fs/files`
Write one or more files into the project.
```bash
curl -X PUT localhost:8357/api/fs/files -H "Content-Type: application/json" \
  -d '{"files":[{"path":"app/page.js","content":"export default function P(){return <h1>Hi</h1>}"}]}'
```
```json
{ "ok": true, "written": ["app/page.js"] }
```
Folders are created as needed (`app/about/page.js` creates `app/about/`). Writes wait their turn in the same queue as commits, restores and npm commands (see section 10). **All-or-nothing check:** if any file in the batch has a bad path or non-string content, nothing is written (`400`). If a write still fails on disk (for example, a file sits where a folder is needed, or the volume is full), the answer says exactly what happened, so the caller can fix or retry:
```json
{ "ok": false, "error": "EEXIST: …", "written": ["lib/one.js"], "failed": "app/page.js/x.js" }
```
(status `500`; files in `written` are on disk, `failed` and the files after it are not). The whole request body may be at most **5 MB** (larger: `413`), so split very large changes into several requests.

#### `POST /api/fs/rename`
Rename or move one file or a whole folder, in one step.
```bash
curl -X POST localhost:8357/api/fs/rename -H "Content-Type: application/json" \
  -d '{"from":"app/blog","to":"app/posts"}'
```
```json
{ "ok": true, "from": "app/blog", "to": "app/posts", "type": "folder" }
```
- Missing parent folders of `to` are created (`app/page.js` → `app/home/page.js` works).
- If `to` already exists you get `409`, unless you send `"overwrite": true` (a file can only replace a file, a folder only a folder; otherwise also `409`). `overwrite` must be `true` or `false` (`400` otherwise).
- `404` if `from` doesn't exist; `400` for a bad path, `from` equal to `to`, or moving a folder inside itself (`app` → `app/sub/app`).
- `400` `cannot replace a folder that contains the source` when `to` is a folder that contains `from` (`lib/a` → `lib` with `overwrite: true` would otherwise delete `lib`, and `lib/a` with it, before the move). Nothing is deleted.
- Both paths get the same checks as every file route: they must stay inside the project and not touch `node_modules`, `.next` or `.git`.

**Why not just write the new file and delete the old one?** That also works (`GET` + `PUT` + `DELETE`), but rename is better in three ways: it is **one atomic step** (no duplicate file left behind if something fails halfway), it moves a **whole folder** in one call, and it never reads the content, so **images and other binary files** stay intact (the read route only returns text).

#### `DELETE /api/fs/files`
Delete files or whole folders.
```bash
curl -X DELETE localhost:8357/api/fs/files -H "Content-Type: application/json" \
  -d '{"paths":["app/about","app/old.js"]}'
```
```json
{ "ok": true, "deleted": ["app/about"], "notFound": ["app/old.js"] }
```
All paths are checked first; if any is invalid, nothing is deleted. Paths that don't exist are listed in `notFound` (not an error). A symlink is deleted as a link; its target is never touched.

### `POST /api/cli/exec` (CLI)
Run an allow-listed command in the project folder (`/workspace/project`).
```bash
curl -X POST localhost:8357/api/cli/exec -H "Content-Type: application/json" \
  -d '{"command":"npm","args":["install","axios"]}'
```
```json
{ "ok": true, "command": "npm", "args": ["install", "axios"], "exitCode": 0, "timedOut": false,
  "stdout": "added 3 packages in 1s", "stderr": "", "durationMs": 1240 }
```

**Body**

| Field | Required | Meaning |
|---|---|---|
| `command` | yes | Only `"npm"` |
| `args` | yes | Array of non-empty strings, e.g. `["install", "axios"]` (max 20 items, each at most 214 characters) |
| `timeoutMs` | no | Default 120000 (2 min), min 1000, max 300000 (5 min) |

**What is allowed**

| npm sub-command | Allowed arguments |
|---|---|
| `install` / `i` / `add` | registry package names with optional version (`axios`, `@scope/pkg`, `zod@^3`) and flags below. With no names, installs everything in `package.json` |
| `uninstall` / `un` / `remove` / `rm` | package names |
| `ls` / `list` / `outdated` | package names (optional) |
| `run` | only `lint` |

Allowed flags: `-D`, `--save-dev`, `-E`, `--save-exact`, `-S`, `--save`, `--no-audit`, `--no-fund`, `--depth=0`, `--json`, `--legacy-peer-deps`.

**Not allowed** (returns `400` with the reason): any other program (`rm`, `node`, `sh`, …), other npm sub-commands (`publish`, `exec`, …), `npm run dev` / `start` (next dev is already running on 3000), packages from paths, URLs or git (`../x`, `git+https://…`), and package names containing characters such as `;`, `&` or `:`. Version ranges may contain spaces and `|`: send the range as one array item with no quotes, e.g. `"args": ["install", "react@^18 || ^19"]` (the item `react@"^18 || ^19"` is rejected, because `"` is not allowed). That is safe because no shell is ever used.

**Result**
- `ok` is `true` only if the command exited with code 0 and didn't time out. A failing command still returns HTTP 200 with `ok: false`, its `exitCode` and `stderr`, so the AI can read the error.
- `stdout` / `stderr` keep the last 20,000 characters.
- Commands run **one at a time**, in the same queue as commits, restores and file changes, so `npm install` never changes `package.json` in the middle of a commit.
- After installing, call `/api/git/commit` so the new `package.json` is saved in the version history.

### Errors
- `401` / `403` without a valid token for this project (see Authentication).
- `400` for invalid input, including a body that isn't valid JSON.
- `404` with `{ "ok": false, "error": "not found: GET /api/…" }` for an unknown path.
- `413` if the request body is larger than 5 MB.
- `503` from every endpoint except `/health` while the project is still being prepared.
- `500` with `{ "ok": false, "error": "…" }` if something unexpected fails. The server keeps running.

---

## 6. Configuration

Set with environment variables. The Docker image and `pod.yml` already set them. For running locally with Node, put them in `pods/server/.env` (copy `.env.example`); `npm start` loads it with Node's built-in `--env-file` flag (Node 20.6+), so no `dotenv` package is needed. `.env` is ignored by git; never commit a real secret.

| Variable | Default | Meaning |
|---|---|---|
| `WORKSPACE` | `/workspace` | The app container's own volume. The project is cloned into `WORKSPACE/project`. |
| `SYNC_DIR` | `/sync` | The shared `sync` volume. The bundle is `SYNC_DIR/repo.bundle`. |
| `NEXT_PORT` | `3000` | Port for `next dev` (the preview). |
| `CONTROL_PORT` | `8357` | Port for the mini HTTP server. |
| `PROJECT_ID` | — (**required**) | This pod's project id. Tokens must be for this project. |
| `PREVIEW_TOKEN_SECRET` | — (**required**, ≥ 32 chars) | Secret shared with the backend and the router to verify tokens. In Kubernetes it comes from the team Secret **`preview-auth-secret`**, key **`PREVIEW_TOKEN_SECRET`** (`k8s/preview-auth-secret.example.yml`). |
| `ALLOWED_ORIGINS` | empty | Comma-separated browser origins allowed by CORS, e.g. `https://example.com,http://localhost:5173`. Normalized (case, spaces, trailing `/`); no wildcards or paths. `pod.yml` / `pod.full.yml` set `http://localhost:5173,http://app.localhost`. |
| `ALLOWED_HEADERS` | empty | Extra request headers the browser may send, besides `Authorization, Content-Type`. |
| `CORS_ALLOW_CREDENTIALS` | off | `true` lets the browser send cookies (`Access-Control-Allow-Credentials: true`). |
| `AUTH_DISABLED` | unset | `1` turns the token check off. **Local development only.** |

The server **refuses to start** without `PROJECT_ID` and a valid `PREVIEW_TOKEN_SECRET`, unless `AUTH_DISABLED=1`. A forgotten setting can never leave the API open by accident.

After reading `PREVIEW_TOKEN_SECRET`, `config.js` **removes it from `process.env`**, so `next dev`, `npm` and `git` (and anything they run) do not inherit it. See section 10.

---

## 7. Run it yourself

You need **Node.js 22**, **git**, and, for the container options, **Docker Desktop**.

> **Windows users:** the commands below use bash syntax (macOS, Linux, **Git Bash** or **WSL**). For PowerShell versions of the Docker and Kubernetes steps, see [Running on Windows](#running-on-windows) at the end of this section.

All commands start from the **repo root** (the folder containing `backend/`, `frontend/` and `pods/`).

### Option A: directly with Node (fastest for development)

```bash
# 1. Get the template bundle (section 9) → pods/.dist/repo.bundle

# 2. Put the bundle where the sync init container would. pods/.dist/ (ignored by git)
#    stands in for the two volumes: .dist/sync and .dist/workspace
mkdir -p pods/.dist/sync
cp pods/.dist/repo.bundle pods/.dist/sync/

# 3. Create your local settings: copy the template, then set PREVIEW_TOKEN_SECRET
#    to a random value, e.g. the output of: openssl rand -hex 32
cd pods/server
cp .env.example .env

# 4. Install the server's packages and start it (npm start loads .env)
npm install
npm start
```
The server runs with auth on, so every `/api` request needs a token. Create one in a second terminal (from `pods/server`) and send it with each request:
```bash
TOKEN=$(npm run -s token test)
curl -H "Authorization: Bearer $TOKEN" localhost:8357/api/fs/tree
```
To skip tokens while trying the walkthrough curls, set `AUTH_DISABLED=1` in `.env` instead. Variables set on the command line win over `.env` (e.g. `WORKSPACE=/tmp/w npm start`).
Wait for `✓ Ready`, then open **http://localhost:3000**. Stop with **Ctrl+C**.

### Option B: with Docker (same as the real container)

```bash
# template bundle at pods/.dist/repo.bundle (section 9)
mkdir -p ~/kodr-docker/workspace ~/kodr-docker/sync
cp pods/.dist/repo.bundle ~/kodr-docker/sync/

docker build -t kodr-preview:dev ./pods
docker run --rm -p 3000:3000 -p 8357:8357 \
  -v ~/kodr-docker/workspace:/workspace \
  -v ~/kodr-docker/sync:/sync \
  -e AUTH_DISABLED=1 \
  kodr-preview:dev
```
Use **new, empty folders** for Docker. Don't reuse the Option A folders: their `node_modules` were installed for your OS, and the container runs Linux.

### Option C: in Kubernetes (Docker Desktop)

Turn on Kubernetes in Docker Desktop (Settings → Kubernetes), then run **one script** from the repo root:
```bash
./pods/test-k8s.sh             # keeps the pod running afterwards
./pods/test-k8s.sh --cleanup   # removes everything afterwards
```
It checks the template bundle (`pods/.dist/repo.bundle`, or set `BUNDLE=<path>`), builds the image, creates the ConfigMap (bundle) and the Secret `preview-auth-secret` (random key; reused if it already exists, and only deleted on `--cleanup` if the script created it), starts the pod, waits until it's ready, port-forwards 3000, 8357 and Service port 80 (as 8080), and then **checks**: `/health`, Service port 80 reaching `next dev`, no service account token in the pod, that requests without a token get `401`, listing files with a token, writing a file, the preview showing the change, a commit, the bundle in the `sync` volume containing that commit, and the history. Each check prints ✔ or ✘.

By hand, the same steps are:
```bash
# template bundle at pods/.dist/repo.bundle (section 9)
kubectl create configmap default-bundle --from-file=repo.bundle=pods/.dist/repo.bundle
kubectl create secret generic preview-auth-secret --from-literal=PREVIEW_TOKEN_SECRET=$(openssl rand -hex 32)
docker build -t kodr-preview:dev ./pods
kubectl apply -f pods/pod.yml
kubectl get pods -w                                     # wait for READY 1/1
kubectl port-forward svc/project-test 3000:3000 8357:8357
```
`pod.yml` uses a small **busybox** init container that copies the bundle from the ConfigMap into the `sync` volume. It stands in for the real sync init container until that is integrated.

Clean up: `kubectl delete -f pods/pod.yml && kubectl delete configmap/default-bundle secret/preview-auth-secret`

### Running on Windows

Docker Desktop for Windows runs the same Linux containers as on macOS, so **the image, the pod and the API behave exactly the same**. Only the commands you type differ.

| What | Windows | Notes |
|---|---|---|
| Docker (Option B) | ✅ PowerShell | Commands below |
| Kubernetes by hand (Option C) | ✅ PowerShell | Commands below |
| `./pods/test-k8s.sh` | ✅ in **Git Bash** or **WSL** | It's a bash script |
| Server directly with Node (Option A) | ⚠️ **WSL only** | In native Windows, Node starts `next` and `npm` through `.cmd` launchers that need a shell, which this server deliberately never uses (no shell = no command injection). Use WSL, or Docker |

You need **Docker Desktop** (with the WSL 2 backend), **Node.js 22** and **Git for Windows**.

**Docker in PowerShell** (from the repo root):
```powershell
# template bundle at pods\.dist\repo.bundle (section 9)
New-Item -ItemType Directory -Force "$HOME\kodr-docker\sync" | Out-Null
Copy-Item pods\.dist\repo.bundle "$HOME\kodr-docker\sync\"

docker build -t kodr-preview:dev .\pods
docker run --rm -p 3000:3000 -p 8357:8357 `
  -v kodr-ws:/workspace `
  -v "${HOME}\kodr-docker\sync:/sync" `
  -e AUTH_DISABLED=1 `
  kodr-preview:dev
```
- The backtick `` ` `` continues a line in PowerShell (like `\` in bash).
- `kodr-ws` is a **Docker volume** (a name, not a folder). On Windows, project files in a Docker volume are much faster than in a shared Windows folder, and `npm ci` runs inside the container anyway. Remove it later with `docker volume rm kodr-ws`.

**Calling the API from PowerShell:** use `Invoke-RestMethod` (or `curl.exe`, not `curl`, which is an alias for a different command in Windows PowerShell 5):
```powershell
Invoke-RestMethod http://localhost:8357/health
Invoke-RestMethod -Method Put http://localhost:8357/api/fs/files -ContentType application/json `
  -Body '{"files":[{"path":"app/page.js","content":"export default function P(){return <h1>Hi from Windows</h1>}"}]}'
Invoke-RestMethod -Method Post http://localhost:8357/api/git/commit -ContentType application/json -Body '{"message":"Hi from Windows"}'
Invoke-RestMethod http://localhost:8357/api/git/history
```
With auth on, add `-Headers @{ Authorization = "Bearer $token" }`, where the token comes from:
```powershell
$env:PREVIEW_TOKEN_SECRET = "<same 32+ character secret as the server>"
$token = node pods\server\scripts\make-token.js test 1h
```

**Kubernetes in PowerShell** (Docker Desktop → Settings → Kubernetes → Enable):
```powershell
# template bundle at pods\.dist\repo.bundle (section 9)
kubectl create configmap default-bundle --from-file=repo.bundle=pods/.dist/repo.bundle
$secret = -join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
kubectl create secret generic preview-auth-secret --from-literal=PREVIEW_TOKEN_SECRET=$secret
docker build -t kodr-preview:dev .\pods

# Only if Docker Desktop's Kubernetes runs in "kind" mode (node name: desktop-control-plane):
docker save -o kodr-preview.tar kodr-preview:dev
docker cp kodr-preview.tar desktop-control-plane:/kodr-preview.tar
docker exec desktop-control-plane ctr -n k8s.io images import /kodr-preview.tar

kubectl apply -f pods/pod.yml
kubectl get pods -w
kubectl port-forward svc/project-test 3000:3000 8357:8357
```
`docker save` writes to a file here instead of a pipe, because Windows PowerShell 5 pipes treat data as text and would corrupt the image. Check your node name with `kubectl get nodes`.

**Line endings:** Git for Windows can convert files to Windows line endings (CRLF), which breaks bash scripts (`$'\r': command not found`). `pods/.gitattributes` forces `.sh` files to keep Linux line endings, so `test-k8s.sh` works in Git Bash and WSL after cloning.

---

## 8. Try the features (walkthrough)

With the server running (any option above), open http://localhost:3000, and in a **second terminal**:

```bash
# 1. Change the page: the browser updates by itself
curl -X PUT localhost:8357/api/fs/files -H "Content-Type: application/json" \
  -d '{"files":[{"path":"app/page.js","content":"export default function P(){return <button className=\"bg-red-500 p-4 text-white\">Login</button>}"}]}'

# 2. Save it as a version (the bundle is rebuilt)
curl -X POST localhost:8357/api/git/commit -H "Content-Type: application/json" -d '{"message":"Red login button"}'

# 3. Make it green and save again
curl -X PUT localhost:8357/api/fs/files -H "Content-Type: application/json" \
  -d '{"files":[{"path":"app/page.js","content":"export default function P(){return <button className=\"bg-green-500 p-4 text-white\">Login</button>}"}]}'
curl -X POST localhost:8357/api/git/commit -H "Content-Type: application/json" -d '{"message":"Green login button"}'

# 4. See the history
curl localhost:8357/api/git/history

# 5. Go back to the red version (use its "short" id from step 4)
curl -X POST localhost:8357/api/git/restore -H "Content-Type: application/json" -d '{"commit":"<red short id>"}'
```
After step 5 the button is red again, and the history has a new "Restore to …" commit on top.

**Simulate a brand-new pod restoring from S3:** stop the server, delete the project but keep the bundle (`rm -rf pods/.dist/workspace/project` for Option A), and start again. It clones the bundle and the full history is back.

---

## 9. The template bundle

Every new project starts from the **template bundle**: the Next.js boilerplate packed into one git bundle. The **sync side (Adnan, `pods/sync-container/`)** owns it: the boilerplate, the script that builds the bundle, and storing it in S3 at `templates/nextjs/repo.bundle`. For a new project, the sync init container copies it and places it at `/sync/repo.bundle`, and this server clones it like any other bundle.

**For local testing** (Options A, B and C), put a copy at `pods/.dist/repo.bundle` (ignored by git):
```bash
mkdir -p pods/.dist
aws s3 cp s3://<bucket>/templates/nextjs/repo.bundle pods/.dist/repo.bundle   # or get the file from the sync side
git bundle verify pods/.dist/repo.bundle                                       # check it's valid
```
Any valid git bundle of a Next.js app works for testing.

---

## 10. Design decisions (why it works this way)

**Why a mini server inside the pod, instead of the backend editing files directly?**
The backend runs in a different pod and can't reach this pod's files. A small API next to the files is fast, can check every path, and can restart `next dev`.

**Why `next dev` and not a production build?**
Live preview needs hot reload. A production build means a full rebuild (10–60 s) on every change; `next dev` recompiles only the changed file in about a second.

**Why are the server and `next dev` in the same container?**
The server must start and stop `next dev`. A process can only control its own child process, and a process in another container isn't its child.

**Why a git bundle instead of uploading the files?**
A bundle is **one file** containing every file and every version. Uploading one file is simple, and the full history survives. Uploading thousands of small files would be slow and could leave S3 with a half-updated project.

**Why "write to `.tmp`, then rename"?**
The sync container watches `repo.bundle`. If it uploaded while the bundle was half-written, S3 would hold a broken file. Renaming is instant and all-or-nothing, so the sync container only ever sees a complete bundle.

**Why is a restore a new commit instead of deleting newer versions?**
So nothing is ever lost. The user can restore v2, then change their mind and restore v3.

**Why two volumes?**
The `sync` volume holds only the bundle, so the sync container never sees or touches project files. The `workspace` volume is private to this container, and it survives container restarts, so a restart doesn't need a fresh clone or `npm ci`.

**Why does the server exit when `next dev` dies, instead of restarting it?**
Kubernetes already restarts crashed containers, with increasing wait times (*CrashLoopBackOff*). Letting it do that is simpler, and the restarts are visible in `kubectl get pods`.

**Why is git run with `execFile` and not through a shell?**
Commit messages come from the AI or the user. Through a shell, a message like `x"; rm -rf /` could run as a command. `execFile` passes it as plain text.

**Why a JWT token, and why must it name the project?**
The `fs.` domain makes port 8357 public. The backend already knows which user owns which project, so it signs a short-lived token for one project. The pod only needs the shared secret to check it: no database call per request. Putting `projectId` in the token means a valid token for project A can't open project B. The expiry limits the damage if a token leaks.

**Why does the server refuse to start without the auth settings?**
Secure by default. If auth were silently skipped when a variable was missing, one typo in the pod spec would leave every project open. `AUTH_DISABLED=1` must be set on purpose, and it prints a warning.

**Why is `PREVIEW_TOKEN_SECRET` removed from the environment after startup?**
Child processes inherit the environment. `next dev` runs the user's (AI-written) code, `npm install` runs package install scripts, and git runs hooks, so any of them could read the variable. Whoever has this secret can sign tokens for **every** project, because the backend, the router and all pods share it. `config.js` keeps the value in a constant and deletes it from `process.env`, so children never get it. This is a first step only: code running as the same user can still read the server's original environment from `/proc/<pid>/environ`. The full fix (each pod gets only a public key, or its own per-project key) needs the backend and router too; see section 13.

**Why is the pod locked down (`securityContext`, no service account token, size limits)?**
The pod runs code the AI wrote and packages npm downloaded. If that code is bad, it should be able to harm as little as possible: every container runs as a non-root user with **all Linux capabilities dropped**, **no privilege escalation** (setuid binaries can't gain root) and the default **seccomp** filter. `automountServiceAccountToken: false` means there is no Kubernetes API token in the pod to steal. The `emptyDir` volumes have size limits (`workspace` 3Gi, `sync` 200Mi) and the app container has CPU, memory (1536Mi: `next dev` + `npm ci`) and disk limits, so one project can't fill or starve the node.

**Why is the sync uploader a *native sidecar* in `pod.full.yml`?**
On shutdown, ordinary containers all get SIGTERM at the same time, so the uploader could stop before the app container wrote its last bundle. A native sidecar (an init container with `restartPolicy: Always`, Kubernetes 1.29+) starts before the app container and is stopped **after** it, so its final flush always sees the last bundle.

**Why is `/health` open?**
Kubernetes's probes call it without a token, and it reveals nothing about the project.

**Why does `/api/cli/exec` only allow a short list of npm commands?**
The commands come from the AI. An open "run anything" endpoint would let a bad or confused request delete files, start servers that clash with `next dev`, or download code from anywhere. A fixed list, checked argument by argument and run without a shell, keeps the useful part (installing packages) and blocks the rest. New commands can be added to the list in `routes/cli.js` when needed.

**Why one change at a time (the queue)?**
Two commits running together would fight over git's lock file. And if the AI writes 3 files while a commit runs, the commit could save only 1 or 2 of them (a half change in the history), or `npm install` could rewrite `package.json` in the middle of a commit. So everything that **changes** the project goes through one small queue (`serialized()` in `lib/git.js`) and runs in order: commit, restore, `/api/cli/exec`, `PUT /api/fs/files`, `DELETE /api/fs/files` and `POST /api/fs/rename`. Reads (`tree`, `files`) and `/health` never wait. Checked: with `npm install` running, a `PUT`, a rename and a `DELETE` sent at the same time finished only after npm, while a read and `/health` answered in under 0.1 s.

**Why does a restore answer `200` with `installError` when npm fails?**
By the time npm runs, the restore is already committed and the bundle is written: the restore *did* happen. Answering `500` made it look like it failed, so a caller would try again and create another "Restore to …" commit. Now the answer says both facts: restored, and why the packages could not be installed.

---

## 11. How the other parts connect

| Part (owner) | What it needs from this container |
|---|---|
| **Sync container** (Adnan, `pods/sync-container/`) | Mounts the volume **`sync`** at **`/sync`**. Init (`node src/hydrate.js`): puts this project's bundle, or the template for a new project, at **`/sync/repo.bundle`**. Main (`node src/uploader.js`): uploads `/sync/repo.bundle` to S3 whenever it changes. This server rebuilds that file after `POST /api/git/commit` and `POST /api/git/restore`. |
| **Router** (Sujal) | Pod and Service are named **`project-<mongoId>`**. `<id>.preview.…` goes to Service port **80** (→ 3000), `<id>.fs.…` to port **8357**. It must forward the `Authorization` header (or the preview cookie as a token) to 8357. Preview traffic needs WebSocket support (hot reload). Uses the same Secret `preview-auth-secret`. |
| **Agent tools** (another student) | The tools only call this API: file tools use **`GET /api/fs/tree`**, **`GET /api/fs/files`**, **`PUT /api/fs/files`**, **`POST /api/fs/rename`**, **`DELETE /api/fs/files`**; the CLI tool uses **`POST /api/cli/exec`**. All endpoints live in this mini server. |
| **Backend / AI agent** | Calls `PUT /api/fs/files` and `POST /api/cli/exec` while working, then `POST /api/git/commit` once per finished request. Uses `/api/git/history` and `/api/git/restore` for version history. |

### S3 and the sync container

Everything to do with S3 lives in the **sync container** (Adnan's part, `pods/sync-container/`, PR #4): downloading the bundle at pod start, setting up new projects from the template, and uploading `/sync/repo.bundle` after every commit or restore. See its README for the S3 keys and settings. This container has **no S3 code and no AWS credentials**.

### `pod.yml` and `pod.full.yml`

- **`pods/pod.yml`** is the **local test pod** used by `./pods/test-k8s.sh`: a busybox init container copies the template bundle from a ConfigMap into `/sync`. No S3 needed.
- **`pods/pod.full.yml`** is the **production pod for one project** (a template: replace `<PROJECT_ID>`, `<S3_BUCKET>`, `<AWS_REGION>`). Same app container and Service, plus Adnan's two containers from the `sync-container:latest` image, both mounting the `sync` volume at `/sync`:
  1. `hydrate` (init container, `node src/hydrate.js`): downloads this project's bundle, or the template for a new project, to `/sync/repo.bundle`, then exits. The app container starts only after it succeeded.
  2. `sync-container` (native sidecar, `node src/uploader.js`): uploads `/sync/repo.bundle` to S3 every time this server rebuilds it, and flushes once more on shutdown, after the app container has stopped.

  Their settings are the names from `pods/sync-container/src/config/env.js`: `PROJECT_ID`, `S3_BUCKET`, `AWS_REGION`, optional `S3_ENDPOINT` and `S3_FORCE_PATH_STYLE`; AWS credentials come from the Secret `s3-credentials` (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`), and **only** those two containers get them, never the app container where the user's code runs. Check it with `kubectl apply --dry-run=client -f pods/pod.full.yml`.

The template bundle for new projects (`templates/nextjs/repo.bundle`) is also created and stored by the sync side.

Kubernetes **Service names must start with a letter**, and MongoDB ids start with a digit, so names are `project-<mongoId>`, not `<mongoId>-service`.

---

## 12. Troubleshooting

| Problem | Cause | Fix |
|---|---|---|
| `EADDRINUSE: address already in use :3000` | Another program (often an old `npm run dev`) uses port 3000 | `lsof -i :3000`, then `kill <PID>` of the `LISTEN` line |
| `no bundle at …/repo.bundle` | Nothing in the sync folder | Get the template bundle (section 9) and copy it there |
| `EACCES: permission denied, open '/app/server.js'` | Old image built before the permissions fix | `git pull`, then `docker build` again |
| Docker run fails with native-module errors | Reused a folder whose `node_modules` were installed on macOS/Windows | Use new, empty folders for Docker |
| First page load is slow in Docker on Mac/Windows | The first compile reads thousands of files through the shared folder | Wait (later loads are fast), or use a Docker volume: `-v kodr-ws:/workspace` |
| `503 project not ready` | Still cloning or running `npm ci` | Wait until `/health` shows `"phase":"ready"` |
| `PROJECT_ID is not set` on startup | Auth settings missing | Set `PROJECT_ID` and `PREVIEW_TOKEN_SECRET` (locally: in `pods/server/.env`, then `npm start`), or `AUTH_DISABLED=1` locally |
| `.env: not found` on `npm start` | No `.env` yet | In `pods/server`: `cp .env.example .env` and fill in the secret |
| `401 missing token` / `invalid token` | No or wrong `Authorization` header, or expired | Create a fresh token with the same secret as the server |
| `403 token is for a different project` | Token's `projectId` doesn't match the pod's `PROJECT_ID` | Create the token for this project |
| Browser: "blocked by CORS policy" | The page's origin isn't in `ALLOWED_ORIGINS` (or, through the router, in its `FS_ALLOWED_ORIGINS`) | Add the origin (scheme + host + port) to both lists |
| `ALLOWED_ORIGINS must not contain wildcards` / `must be scheme://host[:port]` on startup | A `*` or a path in the CORS setting | Use exact origins like `https://app.example.com` |
| `command not found` for a path command | Wrong folder | Run from the repo root |
| Pod shows `ErrImageNeverPull` | The cluster can't see your locally built image (Docker Desktop's "kind" Kubernetes keeps its own image store per node) | `./pods/test-k8s.sh` copies the image in automatically. By hand: `docker save kodr-preview:dev \| docker exec -i desktop-control-plane ctr -n k8s.io images import -` |

---

## 13. Status and limitations

**Tested**
- Startup from the template bundle; the preview loads.
- Commit, history and restore, including edge cases (unknown version, invalid id, unsaved edits).
- File endpoints: list, read, write, rename and delete, including rejected paths (`../`, `.git`, `node_modules`), folders, missing files, all-or-nothing batches, the 5 MB body limit, and rename's `409` / `404` / `400` cases (binary files stay intact after a rename).
- `PREVIEW_TOKEN_SECRET` is not in the environment of child processes (checked with `env` run from the server).
- `/api/cli/exec`: `npm install` / `uninstall` / `ls` / `run lint`, a failing install (exit code returned), and every rejected case (other programs, `run dev`, shell characters, git/path packages, unknown flags).
- The bundle is rebuilt after every commit and restore, and a fresh clone of it has the full history.
- A new pod restoring from only the bundle, the missing-bundle error, and graceful shutdown.
- Docker image builds and runs (startup from `/sync/repo.bundle`, `/health`, `/api/git/history`).
- Auth: no token, wrong secret, expired, missing audience, broken token (all `401`), token for another project (`403`), valid token (`200`); refusing to start without settings; `AUTH_DISABLED=1` dev mode.
- CORS: allowed origin gets the headers and a `204` preflight; other origins get none and a `403` preflight. Unit tests (`npm test`) for origin normalization, wildcard/path rejection, extra headers, credentials and `Vary`; a live check with `http://app.localhost` and a messy setting (`http://localhost:5173/, HTTP://App.Localhost ,,`).
- Token rules: wrong issuer `401`, token without `exp` `401`, test tokens signed like the backend's (`sub`, `projectId`, `iss`, `aud`, `exp`).
- Symlink escapes: `app/evil` → `/etc`: read, write (also into not-yet-existing subfolders), tree and rename all `400`; delete removes only the link.
- Rename `lib/a` → `lib` with overwrite: `400`, `lib/a` still exists.
- Partial `PUT` failure returns `written` and `failed`.
- The queue: file changes wait for a running `npm install`; reads and `/health` don't. A restore to a version with a missing npm package answers `200` with `installError`, and a restore back reinstalls and writes the marker again.
- Startup: a leftover `project.tmp` and a `project/` without `.git` are replaced by a clean clone; a missing install marker runs `npm ci` again, a present one skips it; a missing `next` binary makes the server exit with code 1.
- **The pod in Kubernetes** (Docker Desktop, `./pods/test-k8s.sh`), with the hardened pod spec and Service port 80: image loaded into the cluster, bundle seeded into the `sync` volume, pod Ready, `/health`, `401` without a token, `GET /api/fs/tree` with a token, `PUT /api/fs/files` changing the live preview, `POST /api/git/commit` updating the bundle in the `sync` volume, and `GET /api/git/history`, Service port 80 reaching `next dev`, and no service account token in the pod. All passed.
- `kubectl apply --dry-run=client -f pods/pod.full.yml` (and a server-side dry run with real values).


**Not part of this folder**
- The sync container and all S3 code (Adnan), the router, the agent's file-system/CLI tools (they call this API), and creating pods from the backend on request.

**Known limitations**
- Every fresh pod runs `npm ci` (20–90 s), because bundles don't contain `node_modules`. A possible later improvement is baking the template's packages into the image.
- The backend must create the tokens (snippet in the Authentication section) and share `PREVIEW_TOKEN_SECRET` with the pods.
- The secret is removed from the environment of `next dev`, `npm` and `git`, but the user's code runs as the same user as this server and can still read it from `/proc/<pid>/environ`. The full fix is a team decision: asymmetric tokens (backend signs with a private key, pods verify with the public key) or a per-project key in each pod.

---

## 14. What has been built (change history)

In the order it was built on the `feat/app-container` branch:

| # | Change | Why |
|---|---|---|
| 1 | **Next.js starter** in `pods/workspace` (later moved to the sync side) | The boilerplate every new project starts from |
| 2 | **Mini server core**: starts `next dev` on 3000, `GET /health` on 8357 | One process that runs and supervises the preview |
| 3 | **`PUT /api/fs/files`** with path checks and all-or-nothing batches | Let the AI change code safely |
| 4 | **Crash handling**: if `next dev` dies, exit so Kubernetes restarts the container | Kubernetes already restarts crashed containers, with backoff |
| 5 | **Graceful shutdown**: SIGTERM to `next dev` up to 3 times, then SIGKILL, done within 10 s | Clean stop, leaving the sync container time for its last upload |
| 6 | **Code split** into `server.js` + `routes/` + `lib/` | One job per file, fewer merge conflicts |
| 7 | **Startup from the bundle**: clone `/sync/repo.bundle`, `npm ci`, start `next dev` | New and existing projects start the same way |
| 8 | **`POST /api/git/commit`, `GET /api/git/history`, `POST /api/git/restore`** with atomic bundle writes | Version history, and the bundle the sync container uploads |
| 9 | **Default bundle script** (later moved to the sync side) | Created the template bundle for new projects |
| 10 | **Dockerfile** (`node:22-slim` + git + tini, non-root) and **`pod.yml`** | Package it as the app container and run it as a pod |
| 11 | **Bundle moved to its own `sync` volume** at `/sync/repo.bundle` | The sync container only sees the bundle, never the project files |
| 12 | **Dockerfile permission fix** (`chmod -R a+rX /app`) | Fixed `EACCES` when the non-root user read the code |
| 13 | **`POST /api/cli/exec`** (allow-listed npm commands, no shell) | The AI can install the packages its code needs |
| 14 | **`GET /api/fs/tree`, `GET /api/fs/files`, `DELETE /api/fs/files`** | The AI can see and read the project and remove files, not just write |
| 15 | **Token auth (JWT, per project) + CORS** on port 8357 | The `fs.` domain makes 8357 public; only the owner's backend may use it |
| 16 | **`test-k8s.sh`**: one-command Kubernetes test, including loading the image into Docker Desktop's "kind" nodes | Repeatable end-to-end test of the real pod. All checks pass |
| 17 | **This README**, including Windows instructions | So anyone can understand, run and check the work |
| 18 | **Boilerplate and template bundle script handed over to the sync side** (Adnan) | The sync container owns the template end to end; this folder only consumes `/sync/repo.bundle` |
| 19 | **`POST /api/fs/rename`** (files and folders, optional overwrite) | Atomic rename or move; safe for binary files, unlike write + delete |
| 20 | **`PREVIEW_TOKEN_SECRET` removed from child processes' environment**; local **`.env`** with `npm start` / `npm run token` | The user's code, npm scripts and git hooks can't read the shared secret from their env; one-command local setup without `dotenv` |
| 21 | **Team Secret `preview-auth-secret` / `PREVIEW_TOKEN_SECRET`** in `pod.yml` and `test-k8s.sh` | Same Secret as the router and backend; the test reuses it instead of replacing it |
| 22 | **Service port 80 → 3000** | The router sends preview traffic to port 80 |
| 23 | **Token checks: issuer `kodr`, `exp` required**; `make-token.js` signs like the backend | Match the backend's tokens; a token without expiry would work forever |
| 24 | **Rename can't delete the folder that contains the source** | `lib/a` → `lib` with overwrite used to delete `lib/a` too |
| 25 | **Symlink escape blocked** (real-path check in every file route) | A symlink inside the project could read or write outside it |
| 26 | **Safe startup**: clone into `project.tmp` then rename; install marker; `next` spawn errors exit | A crash mid-clone or mid-install is redone instead of trusted |
| 27 | **Partial `PUT` failure reports `written` and `failed`** | The caller knows which files are on disk |
| 28 | **Pod hardening**: no SA token, non-root, no capabilities, seccomp, volume and resource limits | Limit what bad user code can do |
| 29 | **`pod.full.yml`** with `hydrate` + native sidecar `sync-container` | Production pod with S3; the uploader stops after the app container |
| 30 | **CORS made robust** (`lib/cors.js`): normalized origins, startup check, optional `ALLOWED_HEADERS` / `CORS_ALLOW_CREDENTIALS`, `Vary: Origin` always, `http://app.localhost` allowed, unit tests | A trailing `/` or capital letter no longer breaks the match; new domains, headers or cookie login need only a setting, not code |
| 31 | **File changes in the same queue** as commit, restore and npm | A commit never saves half of a multi-file change |
| 32 | **Restore + failed npm → `200` with `installError`** | The restore did succeed; a `500` made callers repeat it |
