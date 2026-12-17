import { scheduler, settings } from "./scheduler.js";
import { createServer as controlServer } from "node:net";
import { chmod } from "node:fs/promises";
import { createServer } from "node:http";
import { readFile, statfs } from "node:fs/promises";
import { scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import {
  db,
  check,
  init,
  create,
  connect,
  project,
  rotate,
  secret,
  backup,
  backups,
  restore,
} from "./core.js";
const env = process.env;
const sessionLifetime = Number(env.SESSION_SECONDS || 28800);
check(
  Number.isSafeInteger(sessionLifetime) &&
    sessionLifetime > 0 &&
    sessionLifetime <= 86400,
  "Invalid SESSION_SECONDS",
);
const sessions = new Map();
const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.length > 0 &&
  Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));
async function body(req, raw = false) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= (raw ? 10485760 : 65536), "Request too large", 413);
    chunks.push(chunk);
  }
  const data = Buffer.concat(chunks);
  if (raw) return data;
  let json;
  try {
    json = JSON.parse(data.toString() || "{}");
  } catch {
    check(false, "Invalid JSON");
  }
  check(
    json && typeof json === "object" && !Array.isArray(json),
    "Expected a JSON object",
  );
  return json;
}
const hash = async (password, salt) =>
  (await promisify(scrypt)(password, salt, 64)).toString("hex");
let attempts = 0;
setInterval(() => {
  attempts = 0;
  for (const [id, end] of sessions) if (end <= Date.now()) sessions.delete(id);
}, 60000).unref();
const assets = {
  "/console": "index.html",
  "/setup": "index.html",
  "/app.js": "app.js",
  "/style.css": "style.css",
};
async function handle(req, res) {
  const url = new URL(req.url, "http://localhost"),
    path = url.pathname,
    method = req.method;
  const post = method === "POST";
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
  );
  if (path === "/" && (method === "GET" || method === "HEAD")) {
    const configured = (await db.query("SELECT id FROM portiva_owner"))
      .rowCount;
    res.writeHead(302, { Location: configured ? "/console" : "/setup" });
    return Buffer.alloc(0);
  }
  if (Object.hasOwn(assets, path)) {
    res.setHeader(
      "Content-Type",
      assets[path].endsWith(".html")
        ? "text/html; charset=utf-8"
        : path.endsWith("js")
          ? "text/javascript"
          : "text/css",
    );
    return await readFile("public/" + assets[path]);
  }
  if (path === "/health") {
    await db.query("SELECT 1");
    return { ok: true };
  }
  const sid = req.headers.cookie?.match(/(?:^|; *)pv=([a-f0-9]{64})/)?.[1];
  const logged = sessions.get(sid) > Date.now();
  if (path === "/api/session")
    return {
      logged,
      setup: !(await db.query("SELECT id FROM portiva_owner")).rowCount,
    };
  const external = path.startsWith("/v1/");
  if (!external && req.headers["sec-fetch-site"] === "cross-site")
    check(false, "Cross-site request", 403);
  if (!external && method !== "GET")
    check(req.headers["x-portiva"] === "1", "Missing request header", 403);
  if (post && ["/api/setup", "/api/login", "/api/setup-code"].includes(path)) {
    check(++attempts <= 20, "Try again in a minute", 429);
    const { password, code } = await body(req);
    if (path === "/api/setup-code") {
      check(
        !(await db.query("SELECT id FROM portiva_owner")).rowCount,
        "Already configured",
        409,
      );
      check(equal(code, env.SETUP_CODE), "Incorrect setup code", 403);
      return {};
    }
    check(
      typeof password === "string" &&
        password.length >= 12 &&
        password.length <= 256,
      "Use 12–256 characters",
    );
    if (path.endsWith("setup")) {
      check(equal(code, env.SETUP_CODE), "Incorrect setup code", 403);
      const salt = secret();
      check(
        (
          await db.query(
            "INSERT INTO portiva_owner VALUES(true,$1,$2) ON CONFLICT DO NOTHING",
            [salt, await hash(password, salt)],
          )
        ).rowCount,
        "Already configured",
        409,
      );
    } else {
      const owner = (await db.query("SELECT * FROM portiva_owner")).rows[0];
      check(
        owner && equal(owner.hash, await hash(password, owner.salt)),
        "Incorrect password",
        401,
      );
    }
    const id = secret();
    sessions.set(id, Date.now() + sessionLifetime * 1000);
    res.setHeader(
      "Set-Cookie",
      "pv=" +
        id +
        "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
        sessionLifetime +
        (env.SECURE_COOKIE === "true" ? "; Secure" : ""),
    );
    return {};
  }
  if (!external) check(logged, "Sign in required", 401);
  if (post && path === "/api/logout") {
    sessions.delete(sid);
    res.setHeader(
      "Set-Cookie",
      "pv=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0",
    );
    return {};
  }
  if (path === "/api/projects") {
    if (post) {
      await create((await body(req)).name);
      return {};
    }
    const archives = await backups();
    const disk = await statfs(env.BACKUP_DIR || "data/backups");
    return {
      projects: (
        await db.query(
          "SELECT name,pg_size_pretty(pg_database_size('pv_'||name)) AS size FROM portiva_projects ORDER BY name",
        )
      ).rows,
      free: Math.floor((disk.bavail * disk.bsize) / 1048576),
      backups: archives,
      schedule: jobs.status,
      uptime: Math.floor(process.uptime()),
    };
  }
  if (post && path === "/api/restore") {
    await restore((await body(req)).file);
    return {};
  }
  const match = path.match(/^\/(api|v1)\/projects\/([a-z][a-z0-9_]*)\/(\w+)$/);
  check(match, "Unknown route", 404);
  const [, , name, action] = match,
    cred = await project(name);
  if (external)
    check(
      action === "files" &&
        equal(req.headers.authorization, "Bearer " + cred.token),
      "Invalid token",
      403,
    );
  if (action === "credentials")
    return {
      url:
        "postgresql://pv_" +
        name +
        ":" +
        cred.password +
        "@" +
        (env.PUBLIC_DB_HOST || "localhost:5432") +
        "/pv_" +
        name,
      token: cred.token,
    };
  if (post && action === "rotate") {
    await rotate(name, (await body(req)).kind);
    return {};
  }
  if (post && action === "backup") return { file: await backup(name) };
  return connect(name, cred, async (client) => {
    if (action === "files") {
      const file = url.searchParams.get("name");
      if (file === null && method === "GET")
        return (
          await client.query(
            "SELECT name,octet_length(body) AS bytes FROM portiva_files ORDER BY name",
          )
        ).rows;
      check(file && file.length <= 255);
      if (method === "PUT") {
        await client.query(
          "INSERT INTO portiva_files(name,body) VALUES ($1,$2) ON CONFLICT(name) DO UPDATE SET body=excluded.body,updated=now()",
          [file, await body(req, true)],
        );
        return {};
      }
      if (method === "DELETE") {
        await client.query("DELETE FROM portiva_files WHERE name=$1", [file]);
        return {};
      }
      check(method === "GET");
      const row = (
        await client.query("SELECT body FROM portiva_files WHERE name=$1", [
          file,
        ])
      ).rows[0];
      check(row, "File not found", 404);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", "attachment");
      return row.body;
    }
    if (action === "tables")
      return (
        await client.query(
          "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> 'portiva_files' ORDER BY 1",
        )
      ).rows;
    if (post && action === "table") {
      const { table, column, value, tid, version } = await body(req);
      const quote = (id) => {
        check(typeof id === "string" && id.length > 0 && !id.includes("\0"));
        return '"' + id.replaceAll('"', '""') + '"';
      };
      check(table !== "portiva_files");
      const target = "public." + quote(table);
      if (column !== undefined) {
        const updated = await client.query(
          "UPDATE ONLY " +
            target +
            " SET " +
            quote(column) +
            "=$1 WHERE ctid=$2 AND xmin=$3",
          [value, tid, version],
        );
        check(updated.rowCount === 1, "Row changed. Reload the table.", 409);
      }
      const result = await client.query({
        text: "SELECT ctid, xmin, * FROM ONLY " + target + " LIMIT 100",
        rowMode: "array",
      });
      return {
        fields: result.fields.slice(2).map((f) => f.name),
        rows: result.rows,
        count: result.rows.length,
        command: "Preview",
      };
    }
    if (post && action === "sql") {
      const { sql } = await body(req);
      check(typeof sql === "string" && sql.trim());
      try {
        const result = await client.query({
          text: sql,
          queryMode: "extended",
          rowMode: "array",
        });
        return {
          fields: result.fields.map((f) => f.name),
          rows: result.rows.slice(0, 200),
          count: result.rowCount,
          command: result.command,
        };
      } catch (e) {
        check(false, e.message);
      }
    }
    check(false, "Unknown action", 404);
  });
}
const jobs = scheduler({
  ...settings(env),
  dir: env.BACKUP_DIR || "data/backups",
  projects: async () =>
    (
      await db.query("SELECT name FROM portiva_projects ORDER BY name")
    ).rows.map((r) => r.name),
  list: backups,
  save: backup,
});
await init();
if (process.argv[2] === "reset-owner") {
  await db.query("DELETE FROM portiva_owner");
  await db.end();
} else {
  let busy = 0;
  const server = createServer(async (req, res) => {
    busy++;
    res.once("close", () => busy--);
    res.setHeader("Content-Type", "application/json");
    try {
      const result = await handle(req, res);
      res.end(Buffer.isBuffer(result) ? result : JSON.stringify(result));
    } catch (e) {
      res.statusCode = e.status || 500;
      if (!e.status) console.error(e.code || e.name);
      res.end(
        JSON.stringify({
          error: e.status
            ? e.message
            : "Operation failed. Check server configuration and logs.",
        }),
      );
    }
  });
  server.listen(Number(env.PORT || 3000), env.HOST || "127.0.0.1", async () => {
    if (env.PORTIVA_NATIVE === "1") {
      const socket = "data/control.sock";
      const control = controlServer((connection) => {
        connection.setTimeout(3000, () => connection.destroy());
        connection.once("data", (data) => {
          if (data.toString() === "stop" && !jobs.status.running && !busy) {
            connection.end("stopping");
            control.close();
            server.close(() => process.exit(0));
          } else connection.end("busy");
        });
      });
      control.listen(socket, () => chmod(socket, 0o600));
    }
    console.log("Portiva ready");
    await jobs.tick();
    setInterval(() => jobs.tick(), 60000).unref();
  });
}
