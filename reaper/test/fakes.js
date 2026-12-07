// In-memory stand-ins for Redis and Kubernetes, so tests need no cluster, no Redis, no AWS.
export function fakeStore(initial = {}) {
  const scores = new Map(Object.entries(initial));
  return {
    scores,
    touches: [],
    async touch(id, t = Date.now()) { scores.set(id, t); this.touches.push([id, t]); },
    async listIdle(cutoff, limit) {
      return [...scores].filter(([, s]) => s <= cutoff).sort((a, b) => a[1] - b[1]).slice(0, limit).map(([id]) => id);
    },
    async lastSeen(id) { return scores.has(id) ? scores.get(id) : null; },
    async claimIfIdle(id, cutoff) {
      if (scores.has(id) && scores.get(id) <= cutoff) { scores.delete(id); return true; }
      return false;
    },
    async forget(id) { scores.delete(id); },
  };
}

export function fakeCluster(pods = [], { failFor = [] } = {}) {
  const live = new Map(pods.map((p) => [p.projectId, p]));
  return {
    deleted: [],
    live,
    async listProjectPods() { return [...live.values()]; },
    async deleteProject(id) {
      if (failFor.includes(id)) throw new Error("api server unavailable");
      this.deleted.push(id);
      live.delete(id); // already gone → still fine (idempotent)
      return { pod: true, service: true };
    },
  };
}

export const silent = { info() {}, error() {} };
