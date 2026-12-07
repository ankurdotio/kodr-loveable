// Redis side of the feature: the activity "leaderboard".
//
//   project:<id>      plain key with a TTL (the original design: reset on every activity)
//   active_projects   sorted set, member = projectId, score = last activity time (ms)
//
// The TTL key keeps the original concept; the sorted set is what the reaper trusts,
// because it survives a missed pub/sub event (it is state, not a message).
export const LEADERBOARD = "active_projects";
export const keyFor = (projectId) => `project:${projectId}`;

// Remove the project from the leaderboard ONLY if it is still idle.
// Runs atomically inside Redis: if activity arrived between our read and this call,
// the score is fresh and nothing is removed.
const CLAIM_IF_IDLE = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if score and tonumber(score) <= tonumber(ARGV[2]) then
  redis.call('ZREM', KEYS[1], ARGV[1])
  redis.call('DEL', KEYS[2])
  return 1
end
return 0`;

export function createRedisStore(redis, { ttlSeconds = 15 * 60 } = {}) {
  return {
    async touch(projectId, nowMs = Date.now()) {
      await redis
        .multi()
        .set(keyFor(projectId), "1", "EX", ttlSeconds)
        .zadd(LEADERBOARD, nowMs, projectId)
        .exec();
    },

    async listIdle(cutoffMs, limit) {
      return redis.zrangebyscore(LEADERBOARD, 0, cutoffMs, "LIMIT", 0, limit);
    },

    async lastSeen(projectId) {
      const score = await redis.zscore(LEADERBOARD, projectId);
      return score === null ? null : Number(score);
    },

    async claimIfIdle(projectId, cutoffMs) {
      const result = await redis.eval(CLAIM_IF_IDLE, 2, LEADERBOARD, keyFor(projectId), projectId, cutoffMs);
      return result === 1;
    },

    async forget(projectId) {
      await redis.multi().zrem(LEADERBOARD, projectId).del(keyFor(projectId)).exec();
    },
  };
}
