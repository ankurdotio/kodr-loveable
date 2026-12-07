// Entry point for the CronJob: run once, then exit.
// Exit code 0 → Job complete; non-zero → Kubernetes retries (backoffLimit).
import Redis from "ioredis";
import { loadConfig } from "./config.js";
import { createRedisStore } from "./store.js";
import { createK8sClient } from "./k8s.js";
import { reapOnce } from "./reaper.js";

const config = loadConfig();
const redis = new Redis(config.redisUrl, { maxRetriesPerRequest: 2 });

try {
  const result = await reapOnce({
    store: createRedisStore(redis, { ttlSeconds: config.idleMs / 1000 }),
    cluster: createK8sClient({ namespace: config.namespace }),
    config,
  });
  console.log(`[reaper] done: checked ${result.checkedPods} pods, deleted ${result.reaped.length}, failed ${result.failed.length}`);
  await redis.quit();
  process.exit(result.failed.length ? 1 : 0);
} catch (err) {
  console.error(`[reaper] run failed: ${err.message}`);
  redis.disconnect();
  process.exit(1);
}
