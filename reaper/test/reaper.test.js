import assert from "node:assert/strict";
import test from "node:test";
import { reapOnce } from "../src/reaper.js";
import { fakeStore, fakeCluster, silent } from "./fakes.js";

const MIN = 60_000;
const NOW = 1_000 * MIN;
const config = { idleMs: 15 * MIN, graceMs: 2 * MIN, reapOrphans: false, batchSize: 100 };
const pod = (projectId, ageMin = 30, extra = {}) => ({ name: `workshop-pod-${projectId}`, projectId, createdAt: NOW - ageMin * MIN, deleting: false, ...extra });
const run = (store, cluster, overrides = {}) =>
  reapOnce({ store, cluster, config: { ...config, ...overrides }, now: NOW, log: silent });

test("deletes a project idle for more than 15 minutes", async () => {
  const store = fakeStore({ a: NOW - 16 * MIN });
  const cluster = fakeCluster([pod("a")]);
  const result = await run(store, cluster);
  assert.deepEqual(cluster.deleted, ["a"]);
  assert.deepEqual(result.reaped, [{ projectId: "a", reason: "idle" }]);
  assert.equal(await store.lastSeen("a"), null, "removed from the leaderboard");
});

test("keeps a project with recent activity", async () => {
  const store = fakeStore({ a: NOW - 5 * MIN });
  const cluster = fakeCluster([pod("a")]);
  await run(store, cluster);
  assert.deepEqual(cluster.deleted, []);
  assert.equal(await store.lastSeen("a"), NOW - 5 * MIN);
});

test("exactly at the limit counts as idle", async () => {
  const store = fakeStore({ a: NOW - 15 * MIN });
  const cluster = fakeCluster([pod("a")]);
  await run(store, cluster);
  assert.deepEqual(cluster.deleted, ["a"]);
});

test("only idle projects go when several are mixed", async () => {
  const store = fakeStore({ old1: NOW - 40 * MIN, fresh: NOW - 1 * MIN, old2: NOW - 20 * MIN });
  const cluster = fakeCluster([pod("old1"), pod("fresh"), pod("old2")]);
  await run(store, cluster);
  assert.deepEqual(cluster.deleted.sort(), ["old1", "old2"]);
  assert.ok(cluster.live.has("fresh"));
});

test("activity that arrives during the run saves the pod (claim re-checks)", async () => {
  const store = fakeStore({ a: NOW - 20 * MIN });
  const originalClaim = store.claimIfIdle.bind(store);
  store.claimIfIdle = async (id, cutoff) => {
    await store.touch(id, NOW); // heartbeat lands between listIdle and claim
    return originalClaim(id, cutoff);
  };
  const cluster = fakeCluster([pod("a")]);
  await run(store, cluster);
  assert.deepEqual(cluster.deleted, []);
});

test("orphan pods are left alone by default", async () => {
  const cluster = fakeCluster([pod("ghost")]);
  await run(fakeStore(), cluster);
  assert.deepEqual(cluster.deleted, []);
});

test("orphan pods are deleted when REAP_ORPHANS is on", async () => {
  const cluster = fakeCluster([pod("ghost")]);
  const result = await run(fakeStore(), cluster, { reapOrphans: true });
  assert.deepEqual(result.reaped, [{ projectId: "ghost", reason: "orphan" }]);
});

test("pods younger than the grace period are never touched", async () => {
  const cluster = fakeCluster([pod("new", 1)]);
  await run(fakeStore(), cluster, { reapOrphans: true });
  assert.deepEqual(cluster.deleted, []);
});

test("pods already being deleted are skipped", async () => {
  const cluster = fakeCluster([pod("bye", 30, { deleting: true })]);
  await run(fakeStore(), cluster, { reapOrphans: true });
  assert.deepEqual(cluster.deleted, []);
});

test("idle project whose pod is already gone is cleaned from the leaderboard", async () => {
  const store = fakeStore({ gone: NOW - 30 * MIN });
  const cluster = fakeCluster([]);
  await run(store, cluster);
  assert.deepEqual(cluster.deleted, ["gone"]);
  assert.equal(await store.lastSeen("gone"), null);
});

test("a failed delete is put back so the next run retries", async () => {
  const store = fakeStore({ a: NOW - 30 * MIN });
  const cluster = fakeCluster([pod("a")], { failFor: ["a"] });
  const result = await run(store, cluster);
  assert.equal(result.failed.length, 1);
  assert.equal(await store.lastSeen("a"), 0, "still on the leaderboard as idle");
});

test("each project is deleted only once per run", async () => {
  const store = fakeStore({ a: NOW - 30 * MIN });
  const cluster = fakeCluster([pod("a")]);
  await run(store, cluster);
  assert.deepEqual(cluster.deleted, ["a"]);
});
