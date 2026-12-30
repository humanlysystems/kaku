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
import { siteResourcesArgs } from "./site-resources.mjs";
import { buttonConfig, buttonSettings, connectedDomain, isCloudflareBuild, mailNote, parseJsonc, secretNames } from "./deploy-config.mjs";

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

/** The names of the secrets on the Worker. */
const workerSecrets = (config) => secretNames(askWrangler("secret", "list", "--format", "json", "--config", config));

/** Whether Email Sending is on for the domain; false when the build's token cannot say. */
function emailSendingOn(domain) {
  const listed = askWrangler("email", "sending", "list", domain);
  return listed.ok && listed.stdout.includes(domain);
}

/**
 * Whether the owner can get a sign-in code by email: mail goes out from a domain with Email Sending
 * on, and the Turnstile secret is set, since the sign-in form needs it before it mails a code.
 */
function signInCodesWork(settings) {
  const sendingDomain = settings.customDomain ? settings.host.replace(/^www\./, "") : settings.mailDomain;
  return Boolean(sendingDomain) && emailSendingOn(sendingDomain) && workerSecrets(BUTTON_CONFIG).has("TURNSTILE_SECRET");
}

/** Deploys, adding HASH_SECRET when the Worker has none. Secrets already on the Worker stay. */
function deployWithSecrets(config, workerName) {
  const listSecrets = () => workerSecrets(config);
  const resources = siteResourcesArgs(config, workerName);
  if (listSecrets().has("HASH_SECRET")) wrangler("deploy", "--config", config, ...resources);
  else {
    // The file is readable only by this user and removed even when the deploy fails.
    const folder = mkdtempSync(join(tmpdir(), "kaku-"));
    const file = join(folder, "secrets.json");
    try {
      writeFileSync(file, JSON.stringify({ HASH_SECRET: randomBytes(32).toString("base64url") }), { mode: 0o600 });
      wrangler("deploy", "--config", config, "--secrets-file", file, ...resources);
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
  const settings = buttonSettings(config.vars, { domain: connectedDomain(config), workersDevHost: await workersDevHost(config.name), hasOwner });
  writeFileSync(BUTTON_CONFIG, `${JSON.stringify(buttonConfig(config, settings), null, 2)}\n`);
  if (!existsSync("public/_kaku")) run("npm", ["run", "build"]);
  wrangler("d1", "migrations", "apply", "DB", "--remote", "--force", "--config", BUTTON_CONFIG);
  deployWithSecrets(BUTTON_CONFIG, config.name);
  console.log(`\nKaku runs at https://${settings.host}.`);
  if (!settings.customDomain) console.log("To use your own domain, connect it to this Worker in the Cloudflare dashboard, under Settings, Domains & Routes. Kaku needs no change.");
  console.log(mailNote(settings));
  if (hasOwner) return;
  // When a sign-in code can reach the owner, their account is made here. Otherwise, for example while
  // Email Sending is still off for the mail domain, they get the printed invite instead: an account
  // made now would end the first-run step, and no code could reach them.
  run(process.execPath, ["bin/kaku.mjs", signInCodesWork(settings) ? "create-owner" : "reset-owner", "--email", settings.ownerEmail, "--config", BUTTON_CONFIG, "--origin", `https://${settings.host}`]);
}

function deployFromTerminal() {
  run("npm", ["run", "build"]);
  wrangler("d1", "migrations", "apply", "DB", "--remote", "--force");
  wrangler("deploy", ...siteResourcesArgs("wrangler.jsonc"));
}

try {
  if (isCloudflareBuild(process.env)) await deployFromButton();
  else deployFromTerminal();
} catch (error) {
  console.error(`\nkaku deploy: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
