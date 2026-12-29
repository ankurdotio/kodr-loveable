# Reaper — Code Walkthrough

A file-by-file, function-by-function explanation of the Redis auto-delete feature,
written so the code can be reviewed without the author present.

- **Branch:** `feat/redis-auto-delete`
- **Scope:** only new files (`reaper/`, `k8s/redis.yml`, `k8s/reaper.yml`). No existing file was changed.
- **AWS:** not used. Redis and the reaper run inside Kubernetes.

---

## 1. The problem

Every preview project runs in its own pod (`workshop-pod-<projectId>` + `workshop-service-<projectId>`,
created by `backend/src/services/kubernetes/pod.service.js`). A pod should be deleted after
**15 minutes without activity**.

The original idea used a Redis TTL key per project and Redis **keyspace notifications** (pub/sub)
to tell the main server "this key expired → delete the pod". The problem: pub/sub is
**fire-and-forget**. If the main server is restarting or disconnected at the moment the key
expires, the event is lost forever and the pod is never deleted.

## 2. The solution in one picture

```
              every request for a project (preview + fs domain)
router ──────────────────────────────────────────────────────────────┐
                                                                     ▼
                        activity.record(projectId)      (src/activity.js)
                                    │  at most once per 10 s per project
                                    ▼
                        store.touch(projectId, now)     (src/store.js)
                                    │
                                    ▼
          Redis:  project:<id>      → TTL key, 15 min   (original design, kept)
                  active_projects   → sorted set "leaderboard": member = projectId,
                                                         score  = last activity (ms)

CronJob every 1 min (k8s/reaper.yml)
   └─ node src/main.js
         └─ reapOnce()                                  (src/reaper.js)
               ├─ step 1: store.listIdle()   → claimIfIdle() → cluster.deleteProject()
               └─ step 2: cluster.listProjectPods() → compare with leaderboard → delete
```

**Key idea:** the leaderboard is **stored state**, not a message. If the reaper is down for
10 minutes, the idle projects are still in Redis when it comes back, so nothing is ever lost.
This is the difference between *edge-triggered* (react to one event) and *level-triggered*
(keep checking the current state), the same pattern Kubernetes controllers use.

## 3. Folder layout

```
reaper/
├── src/
│   ├── config.js      settings from environment variables
│   ├── store.js       everything that talks to Redis
│   ├── activity.js    throttled activity recorder (for the router)
│   ├── k8s.js         everything that talks to Kubernetes
│   ├── reaper.js      the decision logic: who gets deleted
│   ├── main.js        entry point the CronJob runs
│   └── index.js       public exports for other services
├── test/
│   ├── fakes.js           in-memory Redis + Kubernetes for tests
│   ├── reaper.test.js     12 tests for the decision logic
│   ├── activity.test.js   5 tests for the recorder
│   └── store.test.js      1 test against a real Redis (Lua script)
├── Dockerfile, .dockerignore, package.json, README.md
k8s/
├── redis.yml          Redis Deployment + Service
└── reaper.yml         ServiceAccount, Role, RoleBinding, CronJob
```

**Design rule:** `reaper.js` contains only logic and never imports Redis or Kubernetes.
They are passed in as two small objects (`store`, `cluster`). This is *dependency injection*:
production passes the real ones, tests pass fakes.

---

## 4. `src/` — file by file

### 4.1 `config.js`

Reads all settings from environment variables, so the same Docker image works on a laptop and in any cluster.

**`int(name, fallback, { min })`** (internal helper)
Reads `process.env[name]`, uses `fallback` if it is empty, and throws if the value is not an integer `>= min`.
A typo such as `IDLE_SECONDS=abc` stops the reaper at startup instead of silently using a wrong value.

**`loadConfig()`** returns a frozen (read-only) object:

| Field | Env variable | Default | Meaning |
|---|---|---|---|
| `redisUrl` | `REDIS_URL` | **required** | Redis address, e.g. `redis://redis:6379` |
| `namespace` | `K8S_NAMESPACE` | `default` | Same namespace as `pod.service.js` |
| `idleMs` | `IDLE_SECONDS` | 900 (15 min) | Idle time after which a project is deleted |
| `graceMs` | `GRACE_SECONDS` | 120 (2 min) | Pods younger than this are never touched |
| `reapOrphans` | `REAP_ORPHANS` | `false` | Also delete pods that never appeared on the leaderboard |
| `batchSize` | `BATCH_SIZE` | 100 | Max idle projects read from Redis per run |

Why `REAP_ORPHANS` is off by default: until the router records activity, *every* pod is missing
from the leaderboard. With orphans on, all pods would be deleted 2 minutes after creation.

---

### 4.2 `store.js` — the Redis side

Two Redis keys per project:

| Key | Type | Content |
|---|---|---|
| `project:<id>` | string with TTL | `"1"`, expires 15 min after the last activity (the original design) |
| `active_projects` | sorted set | member = `projectId`, score = last activity time in ms |

A sorted set keeps members ordered by score, like a game leaderboard, so "everyone older than X"
is a single range query (`O(log N + M)`).

**Exports:** `LEADERBOARD` (`"active_projects"`), `keyFor(id)` (`"project:<id>"`).

**`createRedisStore(redis, { ttlSeconds })`** wraps an ioredis client and returns 5 methods:

**`touch(projectId, nowMs)`** — "this project was just used"
```
MULTI
  SET  project:<id> 1 EX <ttlSeconds>
  ZADD active_projects <nowMs> <id>
EXEC
```
Both writes go in one round trip. `ZADD` on an existing member updates its score, which moves
the project to the "active" end of the leaderboard.

**`listIdle(cutoffMs, limit)`** — "who has been idle since before the cutoff?"
`ZRANGEBYSCORE active_projects 0 <cutoffMs> LIMIT 0 <limit>`, oldest first.

**`lastSeen(projectId)`** — `ZSCORE`; returns the time as a number, or `null` if not on the leaderboard.

**`claimIfIdle(projectId, cutoffMs)`** — the safety lock
Runs this Lua script **inside Redis**:
```lua
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if score and tonumber(score) <= tonumber(ARGV[2]) then
  redis.call('ZREM', KEYS[1], ARGV[1])   -- remove from leaderboard
  redis.call('DEL',  KEYS[2])            -- remove TTL key
  return 1                               -- claimed: caller may delete the pod
end
return 0                                 -- not idle any more: leave it alone
```
Why Lua: Redis runs a script as one atomic step; no other command can run in between.
Without it there is a race:
1. reaper reads "project A is idle"
2. user opens the preview → router writes a fresh time for A
3. reaper deletes A's pod → **the user's open preview breaks**

With the script, step 3 re-checks the score atomically, sees the fresh time and returns `0`.
It also guarantees that if two reapers ever run at the same time, only one of them gets `1`.

**`forget(projectId)`** — removes the project from both keys (`ZREM` + `DEL`).

---

### 4.3 `activity.js` — the recorder for the router

**`createActivityTracker({ store, throttleMs = 10000, now, log })`** returns `{ record }`.
It keeps a `Map` of projectId → time of the last Redis write.

**`record(projectId)`** — call it on every authorized request:
1. Empty id → return `false`.
2. If this project was written less than `throttleMs` (10 s) ago → return `false`, no Redis call.
   One Next.js page load sends dozens of requests (JS, CSS, HMR); one write per 10 s is enough
   when the limit is 15 minutes.
3. Otherwise remember the time and call `store.touch()` **without awaiting it** (fire-and-forget),
   return `true`.
4. If the write fails: remove the project from the map (so the next request retries) and log
   the error. **It never throws**, so a Redis outage never breaks a preview.
5. If the map grows past 10 000 entries it is cleared, so memory cannot grow forever.

Return value: `true` if a write was started, `false` if skipped (used by the tests).

---

### 4.4 `k8s.js` — the Kubernetes side

Uses the official `@kubernetes/client-node`. Names and labels match `pod.service.js` exactly:

| Object | Name | Label |
|---|---|---|
| Pod | `workshop-pod-<projectId>` | `projectId: <projectId>` |
| Service | `workshop-service-<projectId>` | — |

**`isNotFound(err)`** / **`ignoreNotFound(promise)`** (internal helpers)
`ignoreNotFound` awaits a delete. A 404 (already gone) returns `false` instead of throwing;
any other error is re-thrown.

**`createK8sClient({ namespace })`** loads the kubeconfig (`loadFromDefault()`: the pod's
ServiceAccount inside the cluster, `~/.kube/config` on a laptop) and returns:

**`listProjectPods()`**
`listNamespacedPod({ namespace, labelSelector: "projectId" })` returns every pod that **has** the
`projectId` label. It then keeps only names starting with `workshop-pod-` and maps each pod to:
```js
{ name, projectId, createdAt /* ms */, deleting /* true if already being deleted */ }
```

**`deleteProject(projectId)`**
Deletes the pod and the service in parallel (`Promise.all`), each wrapped in `ignoreNotFound`.
Returns `{ pod, service }` (true = deleted now, false = was already gone).

Why our own delete instead of calling `deletePod()` from `pod.service.js`: that function throws
when the pod is already gone (404). A cleanup job must be **idempotent**: running it twice must
be as safe as running it once. `pod.service.js` was left unchanged.

---

### 4.5 `reaper.js` — the decision logic

**`reapOnce({ store, cluster, config, now = Date.now(), log = console })`**
One complete cleanup run. `now` and `log` can be injected, so tests control time and keep output quiet.

Setup:
- `cutoff = now - config.idleMs` → anything last seen at or before this time is idle
- `reaped`, `failed` → results
- `attempted` (a `Set`) → each project is tried **at most once per run**

**`reap(projectId, reason)`** (inner helper)
1. add to `attempted`
2. `cluster.deleteProject(projectId)`
3. success → push `{ projectId, reason }` to `reaped`, log `[reaper] deleted <id> (<reason>)`
4. failure → push to `failed`, log the error, and call `store.touch(projectId, 0)`, which puts the
   project back on the leaderboard as "idle since 1970", so **the next run retries it** instead
   of forgetting it (the claim had already removed it).

**Step 1 — leaderboard (cheap, Redis only)**
```js
for each projectId in store.listIdle(cutoff, batchSize):
    if store.claimIfIdle(projectId, cutoff): reap(projectId, "idle")
```
This also cleans up projects whose pod is already gone (the delete returns 404 → treated as success).

**Step 2 — compare with real pods**
For each pod from `cluster.listProjectPods()`:

| Check | Action | Why |
|---|---|---|
| no `projectId`, already `deleting`, or already `attempted` | skip | nothing to do / don't retry in the same run |
| younger than `graceMs` | skip | a new pod may not have recorded activity yet |
| not on the leaderboard (`lastSeen === null`) | delete as `"orphan"` **only if** `reapOrphans` | catches pods Redis never knew about (crash during creation, Redis flushed) |
| `lastSeen <= cutoff` **and** `claimIfIdle` succeeds | delete as `"idle"` | idle projects beyond the step-1 batch |
| otherwise | keep | active |

Returns `{ reaped, failed, checkedPods }`.

---

### 4.6 `main.js` — what the CronJob runs

1. `loadConfig()`
2. connect to Redis (`maxRetriesPerRequest: 2`, so a dead Redis fails fast)
3. `reapOnce()` with the real store (`createRedisStore`) and cluster (`createK8sClient`)
4. print `[reaper] done: checked N pods, deleted N, failed N`
5. exit code: **0** if nothing failed, **1** otherwise

Exit code 1 makes Kubernetes mark the Job as failed and retry it (`backoffLimit: 2`).
The script runs **once and exits**: the CronJob is the loop, so there is no `setInterval`.

### 4.7 `index.js`

Re-exports `createRedisStore`, `LEADERBOARD`, `keyFor` and `createActivityTracker`, so the router
can import the recorder from one place.

---

## 5. `test/` — what each test proves

Run: `cd reaper && npm install && npm test` (Node's built-in test runner, no extra framework).

### 5.1 `fakes.js` — why fakes

- **`fakeStore(initial)`** — the same 5 methods as `store.js`, backed by a `Map`. Also records every `touch` in `touches`.
- **`fakeCluster(pods, { failFor })`** — `listProjectPods` / `deleteProject`; records deletes in `deleted`; throws for ids in `failFor`.
- **`silent`** — a logger that prints nothing.

Fakes let the tests **set the time** (no waiting 15 minutes), **force rare situations** (a heartbeat
in the middle of a run, an API failure), never touch real pods, and run on any machine in
about 40 ms. The real Redis and Kubernetes are covered by `store.test.js` and the demo in section 7.

### 5.2 `reaper.test.js` — 12 tests (`NOW` is fixed; limits: 15 min idle, 2 min grace)

| # | Test | Setup | Expected |
|---|---|---|---|
| 1 | deletes a project idle for more than 15 minutes | last seen 16 min ago | deleted, removed from leaderboard |
| 2 | keeps a project with recent activity | last seen 5 min ago | kept, score unchanged |
| 3 | exactly at the limit counts as idle | exactly 15 min ago | deleted (`<=` boundary) |
| 4 | only idle projects go when several are mixed | 40 min, 1 min, 20 min | only the 40 and 20 min ones deleted |
| 5 | activity during the run saves the pod | heartbeat injected between `listIdle` and `claimIfIdle` | **not** deleted (proves the claim re-check) |
| 6 | orphan pods are left alone by default | pod not on leaderboard, orphans off | kept |
| 7 | orphan pods are deleted when REAP_ORPHANS is on | same, orphans on | deleted as `"orphan"` |
| 8 | pods younger than the grace period are never touched | 1-min-old orphan, orphans on | kept |
| 9 | pods already being deleted are skipped | `deleting: true` | no second delete |
| 10 | idle project whose pod is already gone is cleaned | on leaderboard, no pod | delete called (404-safe), removed from leaderboard |
| 11 | a failed delete is put back so the next run retries | Kubernetes delete throws | 1 failure, project back on leaderboard with score 0 |
| 12 | each project is deleted only once per run | idle project that also appears in step 2 | exactly one delete |

Test 11 caught a real bug during development: after a failed delete, step 2 retried the same pod
in the same run. The `attempted` set fixes it.

### 5.3 `activity.test.js` — 5 tests

| # | Test | Expected |
|---|---|---|
| 1 | records activity on the leaderboard | score = current time |
| 2 | throttles writes for the same project | write at 0 s, skip at 3 s, write at 10 s → 2 writes |
| 3 | different projects are not throttled by each other | `a` and `b` at the same time → 2 writes |
| 4 | a Redis error never throws and is retried | `record()` does not throw; next call is not throttled |
| 5 | empty project id is ignored | `""` and `undefined` → `false` |

### 5.4 `store.test.js` — 1 test against a real Redis

Fakes re-implement the claim in JavaScript, so they cannot prove the **Lua script** is correct.
This test runs the real script. It is skipped unless `REDIS_URL` is set:
```bash
kubectl port-forward deploy/redis 6379:6379 &
REDIS_URL=redis://localhost:6379 npm test      # 18/18
```
It checks: `touch` sets the TTL key; `listIdle` returns only the old project; `claimIfIdle`
refuses the fresh project, claims the idle one, refuses a second claim (claimed only once),
and deletes the TTL key.

---

## 6. Kubernetes and Docker files

### 6.1 `k8s/redis.yml`

- **Deployment `redis`** — 1 replica of `redis:7-alpine`, started with `--save "" --appendonly no`
  (no disk persistence: if Redis restarts, projects simply re-register on their next request).
  A readiness probe runs `redis-cli ping`. Small CPU/memory requests and limits.
- **Service `redis`** — port 6379, so every pod in the namespace connects with `redis://redis:6379`.

### 6.2 `k8s/reaper.yml`

**ServiceAccount `preview-reaper`** — the reaper's identity inside the cluster.

**Role `preview-reaper`** (least privilege, `default` namespace only):
- `pods`: `list`, `delete`
- `services`: `delete`

**RoleBinding** — gives the Role to the ServiceAccount. Kubernetes **RBAC**, not AWS IAM.

**CronJob `preview-reaper`**

| Field | Value | Meaning |
|---|---|---|
| `schedule` | `*/1 * * * *` | every minute (cron's smallest step) |
| `concurrencyPolicy` | `Forbid` | if a run is still going, skip the next one |
| `startingDeadlineSeconds` | 60 | a run missed by more than 60 s is skipped |
| `successfulJobsHistoryLimit` | 5 | keep the last 5 finished runs (logs) |
| `failedJobsHistoryLimit` | 3 | keep the last 3 failed runs |
| `backoffLimit` | 2 | retry a failed run twice |
| `activeDeadlineSeconds` | 50 | kill a stuck run before the next minute |
| `restartPolicy` | `Never` | Jobs must finish, not restart forever |
| `image` / `imagePullPolicy` | `reaper` / `IfNotPresent` | use the locally built image |
| env | `REDIS_URL`, `K8S_NAMESPACE`, `IDLE_SECONDS`, `GRACE_SECONDS`, `REAP_ORPHANS` | see section 4.1 |

How a run happens: the CronJob controller creates a **Job** each minute → the Job creates a **Pod**
→ the pod runs `node src/main.js` → exits → the Job is marked Complete (or retried on exit 1).

### 6.3 `Dockerfile`, `.dockerignore`, `package.json`

- **Dockerfile** — `node:22-alpine`, `npm ci --omit=dev` (exact versions from the lockfile),
  copies `src/`, runs as the non-root `node` user, `CMD node src/main.js`.
- **.dockerignore** — keeps `node_modules` and `test/` out of the image.
- **package.json** — ES modules (`"type": "module"`); dependencies `ioredis` and
  `@kubernetes/client-node` (same major version as the backend); scripts `start`, `test`.

---

## 7. Verified end to end (Docker Desktop Kubernetes)

```bash
docker build -t reaper ./reaper
kubectl apply -f k8s/redis.yml -f k8s/reaper.yml
kubectl patch cronjob preview-reaper -p '{"spec":{"suspend":true}}'   # pause the schedule

kubectl run workshop-pod-test  --image=nginx --labels=projectId=test   # idle project
kubectl exec deploy/redis -- redis-cli ZADD active_projects 0 test
kubectl run workshop-pod-test2 --image=nginx --labels=projectId=test2  # active project
kubectl exec deploy/redis -- redis-cli ZADD active_projects $(date +%s000) test2
sleep 130                                                               # pass the 2-min grace

kubectl create job --from=cronjob/preview-reaper manual-2
kubectl wait --for=condition=complete job/manual-2 --timeout=60s
kubectl logs job/manual-2
kubectl patch cronjob preview-reaper -p '{"spec":{"suspend":false}}'
```

Actual result:
```
[reaper] deleted test (idle)
[reaper] done: checked 2 pods, deleted 1, failed 0
```
`workshop-pod-test` was deleted; `workshop-pod-test2` kept running.

---

## 8. Design decisions

| Decision | Why | Alternative considered |
|---|---|---|
| Sorted set instead of only pub/sub | stored state survives restarts; pub/sub events are lost if nobody listens | pub/sub only (current problem) |
| Atomic Lua claim | no race with a heartbeat; safe if two reapers overlap | read-then-delete (racy) |
| Step 2 compares with real pods | catches pods Redis never knew about | trust Redis only |
| CronJob, 1 min | isolated from the main server, retries built in, runs once even with 3 server replicas | `setInterval` in the main server (runs on every replica, dies with the server) |
| Own idempotent delete | cleanup must be safe to repeat; existing `deletePod()` throws on 404 | change `pod.service.js` (not allowed) |
| Throttled, non-throwing recorder | Redis load stays low; previews never break because of Redis | write on every request |
| `REAP_ORPHANS=false` by default | safe until the router records activity | on by default (would delete every pod) |

Worst-case deletion time: 15 min idle + up to 1 min until the next run.

## 9. Still needed to go live (files owned by others, not changed here)

1. **router-server** (`src/server.js`): after `authorizeProjectRequest(...)` succeeds, in both the HTTP
   and the WebSocket handler, call `activity.record(resolved.projectId)`; create the tracker once at
   startup with `createActivityTracker({ store: createRedisStore(new Redis(process.env.REDIS_URL)) })`.
   Needs `ioredis` and `REDIS_URL=redis://redis:6379` in `k8s/router-deployment.yml`.
2. **skaffold.yml**: add the `reaper` image (context `./reaper`) and the manifests `k8s/redis.yml`, `k8s/reaper.yml`.
3. Optional — **pod.service.js** `setupPod`: record activity right after creating the pod.
4. After step 1 is live: set `REAP_ORPHANS=true`.
5. Optional, production on AWS: replace the Redis pod with ElastiCache by changing only `REDIS_URL`.
