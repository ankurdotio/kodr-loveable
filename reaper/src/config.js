// All settings come from env variables so the same image works locally and in the cluster.
function int(name, fallback, { min = 1 } = {}) {
  const raw = process.env[name]?.trim();
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < min) {
    throw new Error(`${name} must be an integer >= ${min}`);
  }
  return value;
}

export function loadConfig() {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) throw new Error("Missing environment variable: REDIS_URL");

  return Object.freeze({
    redisUrl,
    // Same namespace and naming as backend/src/services/kubernetes/pod.service.js
    namespace: (process.env.K8S_NAMESPACE?.trim() || "default").toLowerCase(),
    idleMs: int("IDLE_SECONDS", 15 * 60) * 1000,   // 15 min without activity → delete
    graceMs: int("GRACE_SECONDS", 2 * 60, { min: 0 }) * 1000, // never touch pods younger than this
    // Orphans = preview pods that never appear on the leaderboard.
    // Keep OFF until the router records activity, otherwise every pod looks like an orphan.
    reapOrphans: process.env.REAP_ORPHANS?.trim() === "true",
    batchSize: int("BATCH_SIZE", 100),
  });
}
