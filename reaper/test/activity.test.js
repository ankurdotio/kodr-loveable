import assert from "node:assert/strict";
import test from "node:test";
import { createActivityTracker } from "../src/activity.js";
import { fakeStore, silent } from "./fakes.js";

const tick = () => new Promise((r) => setImmediate(r));

test("records activity on the leaderboard", async () => {
  const store = fakeStore();
  const activity = createActivityTracker({ store, now: () => 5000, log: silent });
  assert.equal(activity.record("a"), true);
  await tick();
  assert.equal(await store.lastSeen("a"), 5000);
});

test("throttles writes for the same project", async () => {
  let t = 0;
  const store = fakeStore();
  const activity = createActivityTracker({ store, throttleMs: 10_000, now: () => t, log: silent });
  activity.record("a");
  t = 3_000;  assert.equal(activity.record("a"), false);
  t = 10_000; assert.equal(activity.record("a"), true);
  await tick();
  assert.equal(store.touches.length, 2);
});

test("different projects are not throttled by each other", async () => {
  const store = fakeStore();
  const activity = createActivityTracker({ store, now: () => 1, log: silent });
  activity.record("a");
  activity.record("b");
  await tick();
  assert.equal(store.touches.length, 2);
});

test("a Redis error never throws into the request and is retried next time", async () => {
  let fail = true;
  const store = { async touch() { if (fail) throw new Error("redis down"); } };
  const activity = createActivityTracker({ store, now: () => 1, log: silent });
  assert.doesNotThrow(() => activity.record("a"));
  await tick();
  fail = false;
  assert.equal(activity.record("a"), true, "not throttled after a failure");
});

test("empty project id is ignored", () => {
  const activity = createActivityTracker({ store: fakeStore(), log: silent });
  assert.equal(activity.record(""), false);
  assert.equal(activity.record(undefined), false);
});
