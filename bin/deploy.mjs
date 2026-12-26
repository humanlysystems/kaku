#!/usr/bin/env node
// `npm run deploy`: builds the admin, applies new migrations and deploys.
//
// In the build Cloudflare runs for a copy made by the Deploy to Cloudflare button, nothing can be
// asked and Cloudflare has already created the database, bucket and queues. There this script reads
// the form's answers from wrangler.jsonc, checks them, makes HASH_SECRET on the first run, and makes
// the owner's account while the site has no people. The owner then signs in with an emailed code.
// A site that cannot send email gets a one-time owner invite in the build log instead, which only
// people with access to the Cloudflare account can read.

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buttonConfig, buttonSettings, isCloudflareBuild, mailNote, parseJsonc, secretNames } from "./deploy-config.mjs";

const BUTTON_CONFIG = "wrangler.button.jsonc";
const API = "https://api.cloudflare.com/client/v4";
const shell = process.platform === "win32";

const run = (command, args) => execFileSync(command, args, { stdio: "inherit", shell });
const wrangler = (...args) => run("npx", ["wrangler", ...args]);

/** Runs wrangler and returns what it said, for the calls whose failure means something. */
function askWrangler(...args) {
  const { status, stdout, stderr } = spawnSync("npx", ["wrangler", ...args], { encoding: "utf8", shell });
  return { ok: status === 0, stdout: stdout ?? "", stderr: stderr ?? "" };
}

/** A wrangler answer in JSON, or null when it has none. The build may hold its sign-in in wrangler instead of the environment. */
function fromWrangler(args) {
  const { ok, stdout } = askWrangler(...args);
  return ok ? JSON.parse(stdout) : null;
}

/** The Worker's workers.dev hostname, or null when the build's token cannot read the account's subdomain. */
async function workersDevHost(worker) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || fromWrangler(["whoami", "--json"])?.accounts?.[0]?.id;
  const token = process.env.CLOUDFLARE_API_TOKEN || fromWrangler(["auth", "token", "--json"])?.token;
  if (!accountId || !token) return null;
  const response = await fetch(`${API}/accounts/${encodeURIComponent(accountId)}/workers/subdomain`, { headers: { Authorization: `Bearer ${token}` } });
  const subdomain = response.ok ? (await response.json()).result?.subdomain : null;
  return subdomain ? `${worker}.${subdomain}.workers.dev` : null;
}

/** Whether anyone can sign in yet. A database without tables is a new install. */
function hasPeople(config) {
  const { ok, stdout, stderr } = askWrangler("d1", "execute", "DB", "--remote", "--json", "--config", config, "--command", "SELECT COUNT(*) AS n FROM users");
  if (ok) return JSON.parse(stdout)[0].results[0].n > 0;
  if (/no such table/i.test(`${stdout}${stderr}`)) return false;
  throw new Error(`The database could not be read:\n${stderr || stdout}`);
}

/** Deploys, adding HASH_SECRET when the Worker has none. Secrets already on the Worker stay. */
function deployWithSecrets(config) {
  const listSecrets = () => secretNames(askWrangler("secret", "list", "--format", "json", "--config", config));
  if (listSecrets().has("HASH_SECRET")) wrangler("deploy", "--config", config);
  else {
    // The file is readable only by this user and removed even when the deploy fails.
    const folder = mkdtempSync(join(tmpdir(), "kaku-"));
    const file = join(folder, "secrets.json");
    try {
      writeFileSync(file, JSON.stringify({ HASH_SECRET: randomBytes(32).toString("base64url") }), { mode: 0o600 });
      wrangler("deploy", "--config", config, "--secrets-file", file);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
  if (!listSecrets().has("TURNSTILE_SECRET")) console.warn("\nTURNSTILE_SECRET is not set, so comments, the contact form and emailed sign-in codes stay off. Add it in the dashboard under the Worker's Settings, Variables and Secrets.");
}

async function deployFromButton() {
  const source = parseJsonc(readFileSync("wrangler.jsonc", "utf8"));
  // Cloudflare deploys to the Worker the build belongs to, whatever name the file has.
  const config = { ...source, name: process.env.WRANGLER_CI_OVERRIDE_NAME || source.name };
  const hasOwner = hasPeople("wrangler.jsonc");
  const settings = buttonSettings(config.vars, { workersDevHost: await workersDevHost(config.name), hasOwner });
  writeFileSync(BUTTON_CONFIG, `${JSON.stringify(buttonConfig(config, settings), null, 2)}\n`);
  if (!existsSync("public/_kaku")) run("npm", ["run", "build"]);
  wrangler("d1", "migrations", "apply", "DB", "--remote", "--force", "--config", BUTTON_CONFIG);
  deployWithSecrets(BUTTON_CONFIG);
  console.log(`\nKaku runs at https://${settings.host}.`);
  console.log(mailNote(settings));
  if (hasOwner) return;
  // With mail, the owner's account is made here and they sign in with an emailed code. A workers.dev
  // site with no MAIL_DOMAIN cannot send that code, so its owner gets the printed invite instead.
  const canMail = settings.customDomain || settings.mailDomain !== "";
  run(process.execPath, ["bin/kaku.mjs", canMail ? "create-owner" : "reset-owner", "--email", settings.ownerEmail, "--config", BUTTON_CONFIG]);
}

function deployFromTerminal() {
  run("npm", ["run", "build"]);
  wrangler("d1", "migrations", "apply", "DB", "--remote", "--force");
  wrangler("deploy");
}

try {
  if (isCloudflareBuild(process.env)) await deployFromButton();
  else deployFromTerminal();
} catch (error) {
  console.error(`\nkaku deploy: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
