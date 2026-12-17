// Server-side only. Requires Node.js 22+ or a compatible fetch implementation.
export function storage({ origin, project, token }) {
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(project) || !token)
    throw Error("Project and token are required");
  async function request(method, name, body) {
    const url = new URL("/v1/projects/" + project + "/files", origin);
    if (name !== undefined) url.searchParams.set("name", name);
    const response = await fetch(url, {
      method,
      body,
      headers: { Authorization: "Bearer " + token },
      redirect: "error",
    });
    if (!response.ok) throw Error("Portiva storage HTTP " + response.status);
    return response;
  }
  return {
    list: async () => (await request("GET")).json(),
    get: async (name) =>
      new Uint8Array(await (await request("GET", name)).arrayBuffer()),
    put: async (name, data) => {
      await request("PUT", name, data);
    },
    remove: async (name) => {
      await request("DELETE", name);
    },
  };
}
