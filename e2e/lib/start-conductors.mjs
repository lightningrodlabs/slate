// e2e/lib/start-conductors.mjs
// Starts a local bootstrap server and three sandboxed conductors running the
// slate happ, then serves their ports over HTTP so Playwright's webServer
// readiness check can wait on it. Kills everything it started on exit.
import { spawn, execSync } from "node:child_process";
import { createServer } from "node:http";
import { connect } from "node:net";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const base = Number(process.env.E2E_PORT_BASE ?? 45000);
const N = 3;
const bootstrapPort = base;
const statusPort = base + 99;
const adminPorts = Array.from({ length: N }, (_, i) => base + 101 + i);
const appPorts = Array.from({ length: N }, (_, i) => base + 201 + i);
const sandboxRoot = resolve(here, "../.sandboxes");
const happ = resolve(repo, "workdir/slate.happ");

const children = [];
let shuttingDown = false;
const killChildren = () => {
  for (const c of children) { try { process.kill(-c.pid, "SIGTERM"); } catch {} }
};
const shutdown = (code = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  killChildren();
  setTimeout(() => process.exit(code), 500);
};
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => shutdown(0));

// Kills any already-spawned children (bootstrap server, hc sandbox, and the
// holochain conductors it launches) before exiting, so a startup failure or a
// waitFor timeout never leaves an orphaned process group bound to the fixed
// ports for the next run. process.exit() here is synchronous and halts all
// further script execution immediately, same as the plain exit this replaces.
// Safe to call before anything is spawned too: children is empty, so the kill
// loop is a no-op.
const die = (msg) => {
  console.error(`start-conductors: ${msg}`);
  if (!shuttingDown) { shuttingDown = true; killChildren(); }
  process.exit(1);
};

const hcVersion = (() => { try { return execSync("hc --version", { encoding: "utf8" }).trim(); } catch { return ""; } })();
if (!/0\.7\./.test(hcVersion)) die(`need hc 0.7.x, got "${hcVersion || "none"}". Run inside \`nix develop\`.`);
if (!existsSync(happ)) die(`${happ} not found. Run \`npm run build:happ\` first.`);

rmSync(sandboxRoot, { recursive: true, force: true });
mkdirSync(sandboxRoot, { recursive: true });

const start = (cmd, args, opts = {}) => {
  const child = spawn(cmd, args, { cwd: repo, stdio: ["pipe", "inherit", "inherit"], detached: true, ...opts });
  children.push(child);
  child.on("exit", (code) => { if (!shuttingDown) { console.error(`start-conductors: ${cmd} exited with ${code}`); shutdown(1); } });
  return child;
};

start("kitsune2-bootstrap-srv", ["--listen", `127.0.0.1:${bootstrapPort}`]);

const hc = start("hc", [
  "sandbox", "--piped", `-f=${adminPorts.join(",")}`,
  "generate", happ,
  "-n", String(N),
  "--root", sandboxRoot,
  `-d=${Array.from({ length: N }, (_, i) => `agent-${i}`).join(",")}`,
  `--run=${appPorts.join(",")}`,
  "-a", "slate",
  "network", "-b", `http://127.0.0.1:${bootstrapPort}`, "quic", `http://127.0.0.1:${bootstrapPort}/relay`,
], { env: { ...process.env, RUST_LOG: process.env.RUST_LOG ?? "warn" } });
hc.stdin.write("pass\n");
hc.stdin.end();

const portOpen = (port) => new Promise((res) => {
  const s = connect({ port, host: "127.0.0.1" });
  s.once("connect", () => { s.destroy(); res(true); });
  s.once("error", () => res(false));
});
const waitFor = async (port, label, timeoutMs = 120_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (await portOpen(port)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  die(`${label} on port ${port} did not come up within ${timeoutMs}ms`);
};

for (let i = 0; i < N; i++) { await waitFor(adminPorts[i], `admin ${i}`); await waitFor(appPorts[i], `app ${i}`); }

const agents = adminPorts.map((adminPort, i) => ({ adminPort, appPort: appPorts[i] }));
createServer((_req, res) => {
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ agents }));
}).listen(statusPort, "127.0.0.1", () => {
  console.log(`start-conductors: ready ${JSON.stringify(agents)} (status on http://127.0.0.1:${statusPort}/)`);
});
