// One reaper run. Pure logic: Redis and Kubernetes are passed in, so tests need neither.
//
// Step 1 (leaderboard): projects whose last activity is older than idleMs → delete.
// Step 2 (cluster):     preview pods that are idle by the leaderboard, or (optionally)
//                       not on the leaderboard at all (orphans) → delete.
// Every delete first "claims" the project atomically, so a heartbeat that lands during
// the run saves the pod, and two reapers never delete the same project twice.
export async function reapOnce({ store, cluster, config, now = Date.now(), log = console }) {
  const cutoff = now - config.idleMs;
  const reaped = [];
  const failed = [];
  const attempted = new Set(); // one try per project per run, success or failure

  async function reap(projectId, reason) {
    attempted.add(projectId);
    try {
      await cluster.deleteProject(projectId);
      reaped.push({ projectId, reason });
      log.info?.(`[reaper] deleted ${projectId} (${reason})`);
    } catch (err) {
      failed.push({ projectId, error: err.message });
      log.error?.(`[reaper] could not delete ${projectId}: ${err.message}`);
      // Put it back so the next run tries again instead of forgetting it
      await store.touch(projectId, 0).catch(() => {});
    }
  }

  // Step 1: idle projects straight from the leaderboard (cheap, Redis only)
  const idle = await store.listIdle(cutoff, config.batchSize);
  for (const projectId of idle) {
    if (await store.claimIfIdle(projectId, cutoff)) await reap(projectId, "idle");
  }

  // Step 2: compare with the pods that really exist
  const pods = await cluster.listProjectPods();
  for (const pod of pods) {
    if (!pod.projectId || pod.deleting || attempted.has(pod.projectId)) continue;
    if (now - pod.createdAt < config.graceMs) continue; // just created, no activity yet

    const lastSeen = await store.lastSeen(pod.projectId);
    if (lastSeen === null) {
      if (config.reapOrphans) {
        await reap(pod.projectId, "orphan");
      }
      continue;
    }
    if (lastSeen <= cutoff && (await store.claimIfIdle(pod.projectId, cutoff))) {
      await reap(pod.projectId, "idle");
    }
  }

  return { reaped, failed, checkedPods: pods.length };
}
