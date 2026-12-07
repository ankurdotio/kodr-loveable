# Preview pod reaper (Redis auto-delete)

> Full file-by-file and function-by-function explanation: [CODE_WALKTHROUGH.md](CODE_WALKTHROUGH.md)

Deletes `workshop-pod-<projectId>` + `workshop-service-<projectId>` when a project has had
no activity for 15 minutes. No AWS needed: Redis and the reaper both run in the cluster.

## How it works

1. **Activity** — every request for a project (preview domain *and* fs domain, i.e. browser
   views, heartbeats and the agent's tool calls) goes through the router. The router calls
   `activity.record(projectId)`, which writes to Redis:
   - `project:<id>`  → TTL key, reset to 15 min (the original design)
   - `active_projects` → sorted set ("leaderboard"), score = last activity time in ms
2. **Reaper** — a CronJob runs `src/main.js` every minute:
   - step 1: projects on the leaderboard idle ≥ 15 min → claim atomically (Lua) → delete
   - step 2: lists real pods (label `projectId`) and checks them against the leaderboard
3. The claim re-checks the score inside Redis, so activity that lands during a run saves the pod.

Unlike pub/sub expiry events, the leaderboard is stored state: if the reaper is down, the next
run still finds every idle project.

## Files (all new — no existing file was changed)

| File | What |
|---|---|
| `src/store.js` | Redis leaderboard + TTL key + atomic claim |
| `src/activity.js` | throttled, never-throwing activity recorder for the router |
| `src/k8s.js` | list project pods, idempotent delete (404 = already gone) |
| `src/reaper.js` | one reaper run (pure logic, testable) |
| `src/main.js` | CronJob entry point |
| `../k8s/redis.yml` | Redis Deployment + Service |
| `../k8s/reaper.yml` | ServiceAccount, Role, RoleBinding, CronJob |

## Test (no AWS, no cluster)

```bash
cd reaper && npm install && npm test          # 17 logic tests, real-Redis test skipped
docker run -d -p 6379:6379 redis:7
REDIS_URL=redis://localhost:6379 npm test     # also runs the Lua claim against real Redis
```

## Run on Docker Desktop Kubernetes

```bash
docker build -t reaper ./reaper
kubectl apply -f k8s/redis.yml -f k8s/reaper.yml
kubectl create job --from=cronjob/preview-reaper manual-1   # run now
kubectl logs job/manual-1
```

Try it without the full preview pod (the sync container needs S3):

```bash
kubectl run workshop-pod-test --image=nginx --labels=projectId=test
kubectl exec deploy/redis -- redis-cli ZADD active_projects 0 test   # "idle since 1970"
kubectl create job --from=cronjob/preview-reaper manual-2 && kubectl logs -f job/manual-2
```

## Still to wire up (owned by other files — not changed here)

1. **Router** (`router-server/src/server.js`) — after `authorizeProjectRequest(...)` succeeds,
   in both the HTTP handler and the WebSocket `upgrade` handler:
   ```js
   activity.record(resolved.projectId);
   ```
   with, once at startup:
   ```js
   import Redis from "ioredis";
   const activity = createActivityTracker({ store: createRedisStore(new Redis(process.env.REDIS_URL)) });
   ```
   (router-server needs `ioredis` and the two files `store.js` + `activity.js`, plus
   `REDIS_URL=redis://redis:6379` in `k8s/router-deployment.yml`.)
2. **Backend** (`pod.service.js` `setupPod`) — optional: record activity right after creating
   the pod, so a brand-new project is on the leaderboard immediately (the 2-minute grace
   period covers this until then).
3. **skaffold.yml** — add the `reaper` image artifact (context `./reaper`) and the two
   manifests `k8s/redis.yml`, `k8s/reaper.yml`.
4. After step 1 is live, set `REAP_ORPHANS=true` in `k8s/reaper.yml` to also clean up
   pods that never reached the leaderboard.
