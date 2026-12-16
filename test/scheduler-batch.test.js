import test from "node:test";
import assert from "node:assert/strict";
import { processDynamicBatchSchedule } from "../src/scheduler.js";

test("a fixed batch blocked by another run is retried after the configured minute", async () => {
  const state = {};
  const sites = [{ key: "forum", driver: "forum", schedule: "auto", schedule_mode: "fixed" }];
  const batch = { mode: "fixed", signin_time: "09:00" };
  const calls = [];
  let persistCount = 0;
  let allow = false;
  const options = {
    enabledSites: sites,
    batch,
    state,
    runBatchJobFn: async mode => {
      calls.push(mode);
      return allow;
    },
    persistState: () => { persistCount++; },
  };

  await processDynamicBatchSchedule({ ...options, now: { date: "2026-12-16", hour: 9, minute: 0 } });
  assert.deepEqual(calls, ["fixed"]);
  assert.equal(state["all:fixed"].pendingDate, "2026-12-16");
  assert.equal(state["all:fixed"].completedDate, undefined);
  assert.equal(persistCount, 1);

  allow = true;
  await processDynamicBatchSchedule({ ...options, now: { date: "2026-12-16", hour: 9, minute: 1 } });
  assert.deepEqual(calls, ["fixed", "fixed"]);
  assert.equal(state["all:fixed"].completedDate, "2026-12-16");
  assert.equal(state["all:fixed"].pendingDate, null);

  await processDynamicBatchSchedule({ ...options, now: { date: "2026-12-16", hour: 9, minute: 2 } });
  assert.deepEqual(calls, ["fixed", "fixed"]);
  assert.equal(persistCount, 2);
});

test("a random batch is only marked complete after the runner actually starts it", async () => {
  const state = {};
  const sites = [{ key: "forum", driver: "forum", schedule: "auto", schedule_mode: "random" }];
  const batch = { mode: "random", random_start: "02:00", random_end: "22:00" };
  const plan = { date: "2026-12-16", mode: "random", dueMinute: 540, completedDate: null };
  let run = false;
  const options = {
    enabledSites: sites,
    batch,
    state,
    now: { date: "2026-12-16", hour: 9, minute: 0 },
    ensureRandomPlanFn: async ({ state: current }) => {
      current.all = { ...plan };
      return current.all;
    },
    runBatchJobFn: async () => run,
    persistState: () => {},
    readState: () => state,
  };

  await processDynamicBatchSchedule(options);
  assert.equal(state.all.completedDate, null);

  run = true;
  await processDynamicBatchSchedule(options);
  assert.equal(state.all.completedDate, "2026-12-16");
});
