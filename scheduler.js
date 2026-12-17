import { unlink } from "node:fs/promises";

export function settings(env) {
  const hour = env.BACKUP_UTC_HOUR ?? "2";
  const keep = Number(env.BACKUP_KEEP ?? 7);
  if (hour !== "off" && !/^(?:[01]?\d|2[0-3])$/.test(hour))
    throw Error("BACKUP_UTC_HOUR must be 0–23 or off");
  if (!Number.isInteger(keep) || keep < 1 || keep > 365)
    throw Error("BACKUP_KEEP must be 1–365");
  return { hour: hour === "off" ? null : Number(hour), keep };
}

export function scheduler({
  hour,
  keep,
  projects,
  list,
  save,
  dir,
  remove = unlink,
}) {
  const status = { hour, keep, running: false, failed: [] };
  let lastMinute = -1;
  async function tick(now = new Date()) {
    const minute = Math.floor(now.getTime() / 60000);
    if (
      hour === null ||
      now.getUTCHours() < hour ||
      status.running ||
      minute === lastMinute
    )
      return;
    status.running = true;
    lastMinute = minute;
    const failed = [];
    try {
      const names = await projects();
      const files = await list();
      const midnight = Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
      );
      for (const name of names) {
        try {
          const prefix = name + "-auto-";
          const prior = files
            .filter((file) => file.startsWith(prefix))
            .sort()
            .reverse();
          if (
            prior.some(
              (file) => Number(file.slice(prefix.length, -3)) >= midnight,
            )
          )
            continue;
          await save(name, true);
          for (const file of prior.slice(keep - 1)) {
            await remove(dir + "/" + file);
            await remove(dir + "/" + file + ".meta");
          }
        } catch (err) {
          failed.push(name);
          console.error(
            "Scheduled backup or retention failed",
            name,
            err.code || err.name,
          );
        }
      }
    } catch (err) {
      failed.push("instance");
      console.error("Backup scheduler failed", err.code || err.name);
    } finally {
      status.failed = failed;
      status.running = false;
    }
  }
  return { tick, status };
}
