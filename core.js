import pg from "pg";
import { randomBytes, createCipheriv, createDecipheriv } from "node:crypto";
import { spawn } from "node:child_process";
import { pipeline } from "node:stream/promises";
import {
  mkdir,
  readFile,
  writeFile,
  rename,
  unlink,
  readdir,
} from "node:fs/promises";
import { createWriteStream, createReadStream } from "node:fs";
export const secret = () => randomBytes(32).toString("hex");
export function check(ok, message = "Invalid request", status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}
check(
  /^[a-f0-9]{64}$/i.test(process.env.PORTIVA_KEY || ""),
  "Invalid PORTIVA_KEY",
);
const key = Buffer.from(process.env.PORTIVA_KEY || "", "hex");
check(key.length === 32, "Set PORTIVA_KEY to 32 random bytes in hex");
export const db = new pg.Pool({ database: "postgres", max: 8 });
export async function init() {
  check(
    process.env.PORTIVA_DEDICATED_CLUSTER === "yes",
    "Portiva requires its own PostgreSQL cluster. Set PORTIVA_DEDICATED_CLUSTER=yes",
  );
  const existing = await db.query(
    "SELECT datname FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres' AND datname !~ '^pv_[a-z][a-z0-9_]{0,30}$'",
  );
  check(!existing.rowCount, "Refusing to initialize on a shared cluster");
  await db.query(`CREATE TABLE IF NOT EXISTS portiva_owner (id boolean primary key CHECK(id), salt text, hash text);
CREATE TABLE IF NOT EXISTS portiva_projects (name text primary key, credentials text not null);
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC`);
  for (const { name, credentials } of (
    await db.query("SELECT * FROM portiva_projects")
  ).rows)
    open(credentials, name);
}
function seal(value, name) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(name));
  const data = Buffer.concat([
    cipher.update(JSON.stringify(value)),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}
function open(encoded, name) {
  const data = Buffer.from(encoded, "base64url"),
    cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  cipher.setAAD(Buffer.from(name));
  cipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([
      cipher.update(data.subarray(28)),
      cipher.final(),
    ]).toString(),
  );
}
export function validate(name) {
  check(
    typeof name === "string" && /^[a-z][a-z0-9_]{0,30}$/.test(name),
    "Use lowercase letters, digits and underscores, starting with a letter (31 characters max).",
  );
}
export async function project(name) {
  validate(name);
  const row = (
    await db.query("SELECT credentials FROM portiva_projects WHERE name=$1", [
      name,
    ])
  ).rows[0];
  check(row, "Project not found", 404);
  return open(row.credentials, name);
}
export async function connect(name, credentials, fn) {
  const client = new pg.Client({
    database: "pv_" + name,
    user: "pv_" + name,
    password: credentials.password,
    statement_timeout: 12000,
    connectionTimeoutMillis: 5000,
  });
  client.on("error", () => {});
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.end();
  }
}
export async function create(
  name,
  credentials = { password: secret(), token: secret() },
  restore,
) {
  validate(name);
  const id = "pv_" + name;
  check(
    !(await db.query("SELECT 1 FROM portiva_projects WHERE name=$1", [name]))
      .rowCount,
    "Project exists",
    409,
  );
  check(/^[a-f0-9]{64}$/.test(credentials.password));
  await db.query(
    `CREATE ROLE ${id} LOGIN CONNECTION LIMIT 20 PASSWORD '${credentials.password}'`,
  );
  let created = false;
  try {
    await db.query("CREATE DATABASE " + id + " TEMPLATE template0");
    created = true;
    await db.query(
      `REVOKE ALL ON DATABASE ${id} FROM PUBLIC; GRANT CONNECT, TEMP ON DATABASE ${id} TO ${id}`,
    );
    const admin = new pg.Client({ database: id });
    try {
      await admin.connect();
      await admin.query("GRANT CREATE ON SCHEMA public TO " + id);
    } finally {
      await admin.end();
    }
    if (restore) await restore();
    else
      await connect(name, credentials, (c) =>
        c.query(
          "CREATE TABLE portiva_files (name text primary key, body bytea not null, updated timestamptz default now())",
        ),
      );
    await db.query("INSERT INTO portiva_projects VALUES ($1,$2)", [
      name,
      seal(credentials, name),
    ]);
  } catch (e) {
    if (created) await db.query("DROP DATABASE " + id + " WITH (FORCE)");
    await db.query("DROP ROLE " + id);
    throw e;
  }
}
export async function rotate(name, kind) {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const row = (
      await client.query(
        "SELECT credentials FROM portiva_projects WHERE name=$1 FOR UPDATE",
        [name],
      )
    ).rows[0];
    check(row, "Unknown project");
    const cred = open(row.credentials, name);
    check(["password", "token"].includes(kind));
    cred[kind] = secret();
    if (kind === "password")
      await client.query(`ALTER ROLE pv_${name} PASSWORD '${cred.password}'`);
    await client.query(
      "UPDATE portiva_projects SET credentials=$1 WHERE name=$2",
      [seal(cred, name), name],
    );
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  } finally {
    client.release();
  }
}
const dir = process.env.BACKUP_DIR || "data/backups";
const archiveName = /^[a-z][a-z0-9_]{0,30}-(?:auto-)?\d{13}\.pv$/;
export async function backups() {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const files = new Set(await readdir(dir));
  return [...files]
    .filter((f) => archiveName.test(f) && files.has(f + ".meta"))
    .sort()
    .reverse();
}
function run(tool, args, name, credentials) {
  const child = spawn(tool, [...args, "-U", "pv_" + name, "-d", "pv_" + name], {
    env: {
      PATH: process.env.PATH,
      PGHOST: process.env.PGHOST,
      PGPORT: process.env.PGPORT,
      PGSSLMODE: process.env.PGSSLMODE,
      PGPASSWORD: credentials.password,
    },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const done = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(tool + " failed")),
    );
  });
  return { child, done };
}
const active = new Set();
export async function backup(name, automatic = false) {
  check(!active.has(name), "Backup already running", 409);
  active.add(name);
  try {
    return await writeBackup(name, automatic);
  } finally {
    active.delete(name);
  }
}
async function writeBackup(name, automatic) {
  const credentials = await project(name);
  await backups();
  const file = name + (automatic ? "-auto-" : "-") + Date.now() + ".pv",
    path = dir + "/" + file,
    temp = path + ".tmp";
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(file));
  const { child, done } = run(
    "pg_dump",
    ["-Fc", "--no-acl"],
    name,
    credentials,
  );
  try {
    await Promise.all([
      done,
      pipeline(
        child.stdout,
        cipher,
        createWriteStream(temp, { flags: "wx", mode: 0o600 }),
      ),
    ]);
    await writeFile(
      path + ".meta",
      seal(
        {
          credentials,
          iv: iv.toString("hex"),
          tag: cipher.getAuthTag().toString("hex"),
        },
        file,
      ),
      { mode: 0o600, flag: "wx" },
    );
    await rename(temp, path);
    return file;
  } finally {
    await unlink(temp).catch(() => {});
  }
}
export async function restore(file) {
  check(typeof file === "string" && archiveName.test(file));
  const name = file.split("-")[0],
    path = dir + "/" + file;
  const { credentials, iv, tag } = open(
    await readFile(path + ".meta", "utf8"),
    file,
  );
  const cipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "hex"));
  cipher.setAAD(Buffer.from(file));
  cipher.setAuthTag(Buffer.from(tag, "hex"));
  const temp = path + "." + secret();
  try {
    await pipeline(
      createReadStream(path),
      cipher,
      createWriteStream(temp, { flags: "wx", mode: 0o600 }),
    );
    await create(name, credentials, async () => {
      await run(
        "pg_restore",
        ["--exit-on-error", "--no-owner", "--no-acl", temp],
        name,
        credentials,
      ).done;
    });
  } finally {
    await unlink(temp).catch(() => {});
  }
}
