// Runs the real Lua claim against a real Redis, only if REDIS_URL is set:
//   docker run -d -p 6379:6379 redis:7 && REDIS_URL=redis://localhost:6379 npm test
import assert from "node:assert/strict";
import test from "node:test";
import { createRedisStore, LEADERBOARD, keyFor } from "../src/store.js";

const url = process.env.REDIS_URL;

test("real Redis: touch, listIdle, claimIfIdle", { skip: !url && "REDIS_URL not set" }, async () => {
  const { default: Redis } = await import("ioredis");
  const redis = new Redis(url, { enableReadyCheck: false }); // works with Redis and test servers alike
  const store = createRedisStore(redis, { ttlSeconds: 60 });
  try {
    await redis.del(LEADERBOARD, keyFor("t-old"), keyFor("t-new"));
    await store.touch("t-old", 1000);
    await store.touch("t-new", 9000);
    assert.ok(await redis.ttl(keyFor("t-old")) > 0, "TTL key set");
    assert.deepEqual(await store.listIdle(5000, 10), ["t-old"]);
    assert.equal(await store.claimIfIdle("t-new", 5000), false, "fresh project is not claimed");
    assert.equal(await store.claimIfIdle("t-old", 5000), true);
    assert.equal(await store.claimIfIdle("t-old", 5000), false, "claimed only once");
    assert.equal(await redis.exists(keyFor("t-old")), 0, "TTL key removed too");
  } finally {
    await redis.del(LEADERBOARD, keyFor("t-old"), keyFor("t-new"));
    redis.disconnect();
  }
});
