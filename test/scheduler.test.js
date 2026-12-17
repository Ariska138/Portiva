import test from "node:test";
import assert from "node:assert/strict";
import { settings, scheduler } from "../scheduler.js";
test("scheduler validates configuration", () => {
  assert.throws(() => settings({ BACKUP_KEEP: "0" }));
  assert.throws(() => settings({ BACKUP_UTC_HOUR: "24" }));
  assert.equal(settings({ BACKUP_UTC_HOUR: "off" }).hour, null);
});
test("scheduled backups catch up once, prune automatic pairs only after success and skip overlaps", async () => {
  const events = [];
  const day = new Date("2026-01-01T02:00:00Z");
  const job = scheduler({
    hour: 2,
    keep: 1,
    dir: "data",
    projects: async () => ["alpha", "beta"],
    list: async () => [
      "alpha-1000000000000.pv",
      "alpha-auto-1000000000000.pv",
      "beta-auto-" + day.getTime() + ".pv",
    ],
    save: async (name) => events.push(name),
    remove: async (file) => events.push(file),
  });
  await job.tick(new Date("2026-01-01T01:59:00Z"));
  assert.deepEqual(events, []);
  await Promise.all([job.tick(day), job.tick(day)]);
  assert.deepEqual(events, [
    "alpha",
    "data/alpha-auto-1000000000000.pv",
    "data/alpha-auto-1000000000000.pv.meta",
  ]);
});
