// Starts an empty Kaku site of its own in a temporary folder, for scripts and browser tests that need a real one.
// It never touches the local development site. It needs npm run build and wrangler.local.jsonc (see README).

import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const CONFIG = "wrangler.local.jsonc";
const INSPECTOR_PORT_OFFSET = 100;
const START_TRIES = 200;
const START_PAUSE_MS = 150;
const INVITE_LIFETIME_MS = 3_600_000;
/** Cloudflare's published test secret: every bot check passes. Checking it needs the internet. */
const TURNSTILE_TEST_SECRET = "1x0000000000000000000000000000000AA";
const ROLES = ["owner", "editor", "author"];

const wrangler = (data, ...args) => execFileSync("npx", ["wrangler", ...args, "-c", CONFIG, "--persist-to", data], { cwd: root, stdio: ["ignore", "ignore", "pipe"] });
const removeFolder = (folder) => rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });

let prepared;

/** The database of an empty site with one invited person per role, made once per process. Every site starts from a copy. */
function preparedSite() {
  if (prepared) return prepared;
  const data = mkdtempSync(join(tmpdir(), "kaku-site-start-"));
  process.once("exit", () => removeFolder(data));
  const invites = Object.fromEntries(ROLES.map((role) => [role, randomBytes(24).toString("hex")]));
  wrangler(data, "d1", "migrations", "apply", "DB", "--local");
  const now = Date.now();
  const [created, expires] = [new Date(now).toISOString(), new Date(now + INVITE_LIFETIME_MS).toISOString()];
  const rows = ROLES.map((role) => `('first-${role}', '${role}@site.example', '${role}', '${createHash("sha256").update(invites[role]).digest("hex")}', '${expires}', '${created}')`);
  const sql = join(data, "invites.sql");
  writeFileSync(sql, `INSERT INTO invites (id, email, role, token_hash, expires_at, created_at) VALUES ${rows.join(", ")};`);
  wrangler(data, "d1", "execute", "DB", "--local", "--file", sql);
  prepared = { data, invites };
  return prepared;
}

/**
 * Starts a site on a port, with the rows of `seedSql` in its database when given. Returns its address, the invite of each role, the server's process group,
 * sql(), which changes the running site's database, for rows only an older version of Kaku writes, and stop(), which ends the server and deletes the site.
 */
export async function startLocalSite(port, { seedSql, seedLocal } = {}) {
  const origin = `http://localhost:${port}`;
  const data = mkdtempSync(join(tmpdir(), "kaku-site-"));
  let server;
  // The server runs in a process group of its own, so its children end with it.
  const stop = () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      try { process.kill(-server.pid); } catch (error) { if (error.code !== "ESRCH") throw error; }
    }
    removeFolder(data);
  };
  try {
    const start = preparedSite();
    cpSync(start.data, data, { recursive: true });
    if (seedLocal) await seedLocal(data);
    if (seedSql) {
      const file = join(data, "seed.sql");
      writeFileSync(file, seedSql);
      wrangler(data, "d1", "execute", "DB", "--local", "--file", file);
    }
    server = spawn("npx", ["wrangler", "dev", "-c", CONFIG, ...(process.env.KAKU_MEMORY ? ["--define","KAKU_MEASURE:true"] : []), "--persist-to", data, "--port", String(port), "--inspector-port", String(port + INSPECTOR_PORT_OFFSET), "--var", `HASH_SECRET:${randomBytes(24).toString("hex")}`, "--var", `TURNSTILE_SECRET:${TURNSTILE_TEST_SECRET}`], { cwd: root, stdio: "ignore", detached: true });
    for (let attempt = 0; attempt < START_TRIES; attempt++) {
      if (server.exitCode !== null) throw Error("Local server stopped during startup on port " + port);
      // Refused until the server listens; what stops it for good is reported below.
      if (await fetch(origin).then(() => true, () => false)) return { origin, invites: start.invites, inspectorPort: port + INSPECTOR_PORT_OFFSET, processGroup: server.pid, sql: (command) => void wrangler(data, "d1", "execute", "DB", "--local", "--command", command), stop };
      await new Promise((resolve) => setTimeout(resolve, START_PAUSE_MS));
    }
    throw new Error(`The local site did not start on port ${port}. Run npm run build, and check that the port is free.`);
  } catch (error) {
    stop();
    throw error;
  }
}
