// Activity tracker for the router (or any service that sees project traffic).
//
// Usage (router-server, right after the request is authorized, before proxying):
//   const activity = createActivityTracker({ store });
//   activity.record(resolved.projectId);
//
// - Never throws and never blocks the request: a Redis problem must not break the preview.
// - Throttled per project: a Next.js page load fires dozens of requests, one write is enough.
export function createActivityTracker({ store, throttleMs = 10_000, now = Date.now, log = console } = {}) {
  if (!store) throw new Error("createActivityTracker needs a store");
  const lastWrite = new Map();

  return {
    record(projectId) {
      if (!projectId) return false;
      const t = now();
      const previous = lastWrite.get(projectId);
      if (previous !== undefined && t - previous < throttleMs) return false;

      lastWrite.set(projectId, t);
      store.touch(projectId, t).catch((err) => {
        lastWrite.delete(projectId); // retry on the next request
        log.error?.(`[activity] could not record ${projectId}: ${err.message}`);
      });
      // keep the map from growing forever
      if (lastWrite.size > 10_000) lastWrite.clear();
      return true;
    },
  };
}
