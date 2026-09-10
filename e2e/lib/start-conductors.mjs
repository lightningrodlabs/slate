// e2e/lib/start-conductors.mjs
// Starts a local bootstrap server and three sandboxed conductors running the
// slate happ, then serves their ports over HTTP so Playwright's webServer
// readiness check can wait on it. Kills everything it started on exit.
import { spawn, execSync } from "node:child_process";
import { createServer } from "node:http";
import { connect } from "node:net";
import { existsSync, mkdirSync, rmSync, openSync } from "node:fs";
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

// Children (kitsune2-bootstrap-srv, hc sandbox) are spawned detached, each the
// leader of its own process group, so `hc`'s own descendants (the holochain
// conductors and lair-keystore instances it launches) share `hc`'s group and
// die with it. Their stdout/stderr are redirected to a log file rather than
// inherited from this process: inheriting would hand every descendant a copy
// of Playwright's own stdout/stderr pipe, and Playwright's webServer teardown
// waits for those pipes to see EOF, which never happens while an orphaned
// descendant still holds one open (which SIGKILL-ing just this process, with
// no graceful shutdown configured, previously left behind on every teardown).
const resultsDir = resolve(here, "../__results__");
mkdirSync(resultsDir, { recursive: true });
const logPath = resolve(resultsDir, "conductors.log");
const logFd = openSync(logPath, "a");
console.log(`start-conductors: conductor process output -> ${logPath}`);

const children = [];
let shuttingDown = false;
const killChildren = () => {
  for (const c of children) { try { process.kill(-c.pid, "SIGTERM"); } catch {} }
};
/** True if any process in `pid`'s process group is still alive. */
const groupAlive = (pid) => { try { process.kill(-pid, 0); return true; } catch { return false; } };
const shutdown = async (code = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  killChildren();
  // Wait for the process groups to actually exit rather than assuming a fixed
  // delay is enough - holochain conductors can take longer than that to shut
  // down cleanly, and exiting this script before they do is exactly what
  // orphans them.
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline && children.some((c) => groupAlive(c.pid))) {
    await new Promise((r) => setTimeout(r, 200));
  }
  for (const c of children) {
    if (groupAlive(c.pid)) { try { process.kill(-c.pid, "SIGKILL"); } catch {} }
  }
  process.exit(code);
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

/** PIDs of running processes whose command line contains `pattern`, via `pgrep -f`. */
const pidsMatching = (pattern) => {
  try {
    return execSync(`pgrep -f ${JSON.stringify(pattern)}`, { encoding: "utf8" })
      .split("\n")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return []; // pgrep exits non-zero when nothing matches - not an error here.
  }
};
const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Self-clean before touching the sandbox directory: a previous run that was
// killed (rather than shut down gracefully) can leave holochain, lair-keystore
// and kitsune2-bootstrap-srv processes running against these same fixed ports
// and the same on-disk sandboxes, which then collides with (and corrupts,
// via concurrent sqlite access) the fresh run this script is about to start.
const cleanStale = async () => {
  const pids = new Set([
    ...pidsMatching(sandboxRoot),
    ...pidsMatching(`kitsune2-bootstrap-srv --listen 127.0.0.1:${bootstrapPort}`),
  ]);
  pids.delete(process.pid);
  pids.delete(process.ppid);
  const stale = [...pids].filter(isAlive);
  if (stale.length === 0) return;
  console.error(`start-conductors: cleaning ${stale.length} stale process(es) from an earlier run: ${stale.join(", ")}`);
  for (const pid of stale) { try { process.kill(pid, "SIGTERM"); } catch {} }
  const deadline = Date.now() + 5_000;
  let survivors = stale.filter(isAlive);
  while (Date.now() < deadline && survivors.length > 0) {
    await new Promise((r) => setTimeout(r, 200));
    survivors = survivors.filter(isAlive);
  }
  for (const pid of survivors) { try { process.kill(pid, "SIGKILL"); } catch {} }
  console.error(
    `start-conductors: stale cleanup done (${stale.length - survivors.length} exited, ${survivors.length} force-killed)`,
  );
};

const hcVersion = (() => { try { return execSync("hc --version", { encoding: "utf8" }).trim(); } catch { return ""; } })();
if (!/0\.7\./.test(hcVersion)) die(`need hc 0.7.x, got "${hcVersion || "none"}". Run inside \`nix develop\`.`);
if (!existsSync(happ)) die(`${happ} not found. Run \`npm run build:happ\` first.`);

await cleanStale();

rmSync(sandboxRoot, { recursive: true, force: true });
mkdirSync(sandboxRoot, { recursive: true });

const start = (cmd, args, opts = {}) => {
  const child = spawn(cmd, args, { cwd: repo, stdio: ["pipe", logFd, logFd], detached: true, ...opts });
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
