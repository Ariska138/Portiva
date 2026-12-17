const $ = (id) => document.getElementById(id);
const el = (tag, text, cls = "") => {
  const n = document.createElement(tag);
  n.textContent = text;
  n.className = cls;
  return n;
};
function on(n, type, fn) {
  n.addEventListener(type, async (e) => {
    e.preventDefault();
    const b = e.submitter || n;
    b.disabled = true;
    document.querySelector("main").inert = true;
    try {
      await fn(e);
    } catch (error) {
      notice(error.message);
    } finally {
      b.disabled = false;
      document.querySelector("main").inert = false;
    }
  });
}
function btn(text, fn) {
  const n = el("button", text);
  on(n, "click", fn);
  return n;
}
let timer, project, archives, setup;
function notice(message) {
  const out = document.querySelector("output");
  out.textContent = message;
  out.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (out.hidden = true), 5500);
}
async function api(path, data, method = data ? "POST" : "GET") {
  const r = await fetch("/api/" + path, {
    method,
    headers: { "X-Portiva": "1" },
    body: data instanceof File ? data : JSON.stringify(data),
  });
  if (r.status === 401 && path !== "login") location.reload();
  const json = await r.json();
  if (!r.ok) throw Error(json.error);
  return json;
}
const call = (action, ...args) =>
  api("projects/" + project + "/" + action, ...args);
function show(id) {
  for (const n of document.querySelector("main").children)
    n.hidden = n.id !== id;
  $("logout").hidden = id === "auth";
  document.title =
    {
      auth: setup ? "Setup" : "Sign in",
      first: "First project",
      home: "Projects",
      workspace: project,
    }[id] + " · Portiva";
}
function backupTime(file) {
  return Number(file.split("-").at(-1).slice(0, -3));
}
function backupLabel(file) {
  return (
    (file.includes("-auto-") ? "Automatic" : "Manual") +
    " · " +
    new Date(backupTime(file)).toLocaleString()
  );
}
async function home() {
  const data = await api("projects");
  show("home");
  $("keys").replaceChildren();
  $("total").textContent = data.projects.length;
  $("health").replaceChildren(
    el("span", "Online"),
    el("span", (data.free / 1024).toFixed(1) + " GiB free for backups"),
    el("span", "Uptime " + Math.floor(data.uptime / 60) + " min"),
  );
  $("projects").replaceChildren();
  for (const { name, size } of data.projects) {
    const b = btn(name, async () => {
      project = name;
      $("name").textContent = name;
      $("editor").reset();
      $("results").replaceChildren();
      $("count").textContent = "";
      show("workspace");
      await tab(0);
    });
    b.replaceChildren(
      $("dbIcon").content.cloneNode(true),
      el("strong", name),
      el("span", "PostgreSQL"),
      el("span", size),
    );
    $("projects").append(b);
  }
  if (!data.projects.length)
    $("projects").textContent =
      "Create your first project to get a database and private file storage.";
  const { hour, keep, failed, running } = data.schedule;
  const schedule =
    hour === null
      ? "Automatic backups are off."
      : "Daily at " +
        String(hour).padStart(2, "0") +
        ":00 UTC · Last " +
        keep +
        " automatic backups per project";
  $("schedule").textContent = $("projectSchedule").textContent =
    schedule +
    (running ? " · Running" : "") +
    (failed.length ? " · Check backup logs for " + failed.join(", ") : "");
  archives = data.backups.sort((a, b) => backupTime(b) - backupTime(a));
  $("archives").replaceChildren();
  for (const file of archives) {
    const row = el("div", "", "panel row");
    row.append(
      el("strong", file.split("-")[0]),
      el("span", backupLabel(file)),
      btn("Restore", async () => {
        if (confirm("Restore " + file + "?")) {
          await api("restore", { file });
          await home();
        }
      }),
    );
    row.title = file;
    if (data.projects.some((item) => item.name === file.split("-")[0])) {
      row.lastChild.replaceWith(el("span", "Project exists"));
    }
    $("archives").append(row);
  }
  if (!archives.length) $("archives").textContent = "No backups yet.";
}
on($("first"), "submit", async () => {
  await api("projects", { name: $("first").elements.name.value });
  await home();
});
on($("skip"), "click", home);
on($("auth"), "submit", async () => {
  if (setup && !$("setup").hidden) {
    await api("setup-code", { code: $("auth").elements.code.value });
    $("setup").hidden = true;
    $("passwordLabel").hidden = $("repeat").hidden = false;
    $("auth").elements.password.disabled = false;
    setTimeout(() => $("auth").elements.password.focus());
    $("confirmPassword").required = true;
    $("progress").value = 2;
    $("stage").textContent = "Step 2 of 3";
    $("title").textContent = "Create admin";
    $("hint").textContent = "Use a unique password to manage this instance.";
    $("submit").textContent = "Create admin";
    return;
  }
  if (setup && $("auth").elements.password.value !== $("confirmPassword").value)
    throw Error("Passwords do not match");
  try {
    await api(
      setup ? "setup" : "login",
      Object.fromEntries(new FormData($("auth"))),
    );
  } catch (e) {
    if (setup) {
      $("setup").hidden = false;
      $("progress").hidden = false;
      $("progress").value = 1;
      $("stage").textContent = "Step 1 of 3";
      $("title").textContent = "Verify setup code";
      $("hint").textContent = "Enter the code from your terminal.";
      $("passwordLabel").hidden = $("repeat").hidden = true;
      $("auth").elements.password.disabled = true;
      $("confirmPassword").required = false;
      $("submit").textContent = "Continue";
    }
    throw e;
  }
  $("auth").reset();
  if (setup) {
    history.replaceState(null, "", "/console");
    show("first");
    setTimeout(() => $("first").elements.name.focus());
    return;
  }
  await home();
});
on($("logout"), "click", async () => {
  await api("logout", {});
  location.reload();
});
on($("add"), "click", () => {
  $("create").hidden = !$("create").hidden;
  $("add").classList.toggle("primary", $("create").hidden);
  $("add").textContent = $("create").hidden ? "+ New project" : "Cancel";
  setTimeout(() => $("create").elements.name.focus());
});
on($("create"), "submit", async () => {
  await api("projects", { name: $("create").elements.name.value });
  $("create").reset();
  $("create").hidden = true;
  $("add").textContent = "+ New project";
  $("add").classList.add("primary");
  await home();
});
on($("back"), "click", home);
async function tables() {
  $("tables").replaceChildren();
  for (const { tablename } of await call("tables"))
    $("tables").append(btn(tablename, () => preview(tablename)));
}
async function preview(table, change = {}) {
  const data = await call("table", { table, ...change });
  render(data, table);
}
on($("editor"), "submit", async () => {
  $("results").replaceChildren();
  $("count").textContent = "";
  render(await call("sql", { sql: $("editor").elements.sql.value }));
  await tables();
});
function render({ fields, rows, count, command }, editing) {
  $("results").replaceChildren();
  $("count").textContent =
    command +
    " · " +
    (count ?? 0) +
    (count === 1 ? " row" : " rows") +
    (editing ? " · Select a cell to edit" : "");
  const table = el("table", "");
  for (const [i, row] of [fields, ...rows].entries()) {
    const tr = el("tr", "");
    const cells = editing && i ? row.slice(2) : row;
    for (const [index, value] of cells.entries()) {
      const text =
        typeof value === "object" ? JSON.stringify(value) : String(value);
      const cell = el(i ? "td" : "th", text);
      if (editing && i)
        cell.replaceChildren(
          btn(text || "(empty)", async () => {
            const next = prompt(
              "Edit " + fields[index] + " as PostgreSQL text",
              text,
            );
            if (next !== null && next !== text)
              await preview(editing, {
                column: fields[index],
                tid: row[0],
                version: row[1],
                value: next,
              });
          }),
        );
      tr.append(cell);
    }
    table.append(tr);
  }
  $("results").append(table);
}
async function files() {
  $("files").replaceChildren();
  for (const { name, bytes } of await call("files")) {
    const path = "files?name=" + encodeURIComponent(name),
      a = el("a", "Download");
    a.href = "/api/projects/" + project + "/" + path;
    a.download = name;
    const row = el("div", "", "panel row");
    row.append(
      el("code", name),
      el("span", bytes + " bytes"),
      a,
      btn("Delete", async () => {
        if (confirm("Delete " + name + "?")) {
          await call(path, undefined, "DELETE");
          await files();
        }
      }),
    );
    $("files").append(row);
  }
  if (!$("files").childElementCount)
    $("files").textContent = "No files uploaded yet.";
}
on($("upload"), "change", async () => {
  const f = $("upload").files[0];
  if (f) {
    if (f.size > 10485760) throw Error("File exceeds 10 MiB");
    await call("files?name=" + encodeURIComponent(f.name), f, "PUT");
    $("upload").value = "";
    await files();
  }
});
async function keys() {
  const { url, token } = await call("credentials");
  $("keys").replaceChildren();
  for (const [title, value, kind] of [
    ["PostgreSQL URL", url, "password"],
    ["File API token", token, "token"],
  ]) {
    const box = el("div", title, "panel"),
      input = el("input", "");
    input.readOnly = true;
    input.type = "password";
    input.value = value;
    box.append(
      input,
      btn(
        "Reveal / hide",
        () => (input.type = input.type === "password" ? "text" : "password"),
      ),
      btn("Copy", async () => {
        await navigator.clipboard.writeText(value);
        notice("Copied");
      }),
      btn("Rotate", async () => {
        if (confirm("Replace this credential? Update any connected apps.")) {
          await call("rotate", { kind });
          await keys();
        }
      }),
    );
    $("keys").append(box);
  }
  $("keys").append(
    el("code", location.origin + "/v1/projects/" + project + "/files"),
  );
}
function historyList() {
  $("history").replaceChildren(
    ...archives
      .filter((f) => f.startsWith(project + "-"))
      .map((f) => el("p", backupLabel(f))),
  );
}
on($("backup"), "click", async () => {
  const { file } = await call("backup", {});
  archives.unshift(file);
  historyList();
  notice("Backup complete");
});
const tabs = [...document.querySelectorAll("nav button")];
async function tab(index) {
  $("keys").replaceChildren();
  document.querySelectorAll("section").forEach((n, i) => {
    n.hidden = i !== index;
    tabs[i].setAttribute("aria-pressed", String(i === index));
  });
  await [tables, files, keys, historyList][index]();
}
tabs.forEach((n, i) => on(n, "click", () => tab(i)));
try {
  const session = await api("session");
  setup = session.setup;
  history.replaceState(null, "", setup ? "/setup" : "/console");
  if (setup) {
    $("progress").hidden = false;
    $("progress").value = 1;
    $("stage").textContent = "Step 1 of 3";
    $("hint").hidden = false;
    $("hint").textContent =
      "Paste the setup code from your terminal. Save a private copy of .env for backup recovery.";
    $("passwordLabel").hidden = true;
    $("auth").elements.password.disabled = true;
  }
  if (session.logged) await home();
  else {
    show("auth");
    $("title").textContent = setup ? "Welcome to Portiva" : "Sign in";
    $("submit").textContent = setup ? "Continue" : "Sign in";
    $("setup").hidden = !setup;
    $("auth").elements.code.required = setup;
    $("auth").elements.password.autocomplete = setup
      ? "new-password"
      : "current-password";
  }
} catch (e) {
  notice(e.message);
}
