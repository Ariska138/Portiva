import test from "node:test";
import assert from "node:assert/strict";
import { storage } from "../sdk.js";
test("Storage client encodes keys and sends the scoped token", async (t) => {
  const mock = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("ok"),
  );
  const files = storage({
    origin: "https://example.org",
    project: "demo",
    token: "private",
  });
  await files.put("a & b", "data");
  const [url, options] = mock.mock.calls[0].arguments;
  assert.equal(
    url.href,
    "https://example.org/v1/projects/demo/files?name=a+%26+b",
  );
  assert.equal(options.headers.Authorization, "Bearer private");
  assert.deepEqual(await files.get("a"), new TextEncoder().encode("ok"));
});
test("Invalid projects are rejected", () =>
  assert.throws(() => storage({ project: "../x", token: "t" })));
