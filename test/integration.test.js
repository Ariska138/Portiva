import test from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
const env = process.env;
test(
  "private installation and project lifecycle",
  { skip: !env.TEST_ORIGIN },
  async () => {
    const id = "test_" + Date.now(),
      other = id + "b";
    let cookie = "";
    async function request(
      path,
      data,
      status = 200,
      method = data ? "POST" : "GET",
      token,
    ) {
      const r = await fetch(env.TEST_ORIGIN + path, {
        method,
        headers: {
          "x-portiva": "1",
          cookie: token ? "" : cookie,
          authorization: "Bearer " + token,
        },
        body: typeof data === "string" ? data : JSON.stringify(data),
      });
      const text = await r.text();
      assert.equal(r.status, status, path + " " + (r.ok ? "" : text));
      if (r.headers.has("set-cookie"))
        cookie = r.headers.get("set-cookie").split(";")[0];
      return r.headers.get("content-type").includes("json")
        ? JSON.parse(text)
        : text;
    }
    const credentials = { password: "abcdefghijklmnop", code: env.SETUP_CODE };
    await request("/api/projects", undefined, 401);
    await request("/api/login", "{", 400);
    const denied = await fetch(env.TEST_ORIGIN + "/api/setup", {
      method: "POST",
      body: "{}",
    });
    assert.equal(denied.status, 403);
    if ((await request("/api/session")).setup)
      await request("/api/setup", credentials);
    await request("/api/setup", credentials, 409);
    await request("/api/login", credentials);
    for (const name of [id, other]) await request("/api/projects", { name });
    const path = "/api/projects/" + id + "/",
      files = "/v1/projects/" + id + "/files?name=demo";
    const first = await request(path + "credentials");
    await request(path + "sql", {
      sql: "CREATE TABLE example AS SELECT 42 as answer",
    });
    const table = await request(path + "table", { table: "example" });
    await request(path + "table", {
      table: "example",
      tid: table.rows[0][0],
      version: table.rows[0][1],
      column: "answer",
      value: "43",
    });
    await request(files, "file contents", 200, "PUT", first.token);
    await request(files.replace(id, other), undefined, 403, "GET", first.token);
    const cross = new pg.Client({
      database: "pv_" + other,
      user: "pv_" + id,
      password: new URL(first.url).password,
    });
    await assert.rejects(cross.connect(), { code: "42501" });
    await cross.end();
    await request(path + "rotate", { kind: "token" });
    await request(files, undefined, 403, "GET", first.token);
    await request(path + "rotate", { kind: "password" });
    const second = await request(path + "credentials");
    assert.notEqual(first.url, second.url);
    if (env.TEST_PASSWORD_AUTH) {
      const old = new pg.Client({
        database: "pv_" + id,
        user: "pv_" + id,
        password: new URL(first.url).password,
      });
      await assert.rejects(old.connect(), { code: "28P01" });
      await old.end();
    }
    const { file } = await request(path + "backup", {});
    await request("/api/restore", { file }, 409);
    const admin = new pg.Client({ database: "postgres" });
    await admin.connect();
    try {
      await admin.query("DROP DATABASE pv_" + id);
      await admin.query("DROP ROLE pv_" + id);
      await admin.query("DELETE FROM portiva_projects WHERE name=$1", [id]);
    } finally {
      await admin.end();
    }
    await request("/api/restore", { file });
    assert.equal(
      await request(files, undefined, 200, "GET", second.token),
      "file contents",
    );
    assert.deepEqual(
      (await request(path + "sql", { sql: "SELECT * FROM example" })).rows,
      [[43]],
    );
    await request("/api/logout", {});
    await request("/api/projects", undefined, 401);
    await request("/api/login", "{", 400);
    const denied = await fetch(env.TEST_ORIGIN + "/api/setup", {
      method: "POST",
      body: "{}",
    });
    assert.equal(denied.status, 403);
  },
);
