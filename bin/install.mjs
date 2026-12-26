#!/usr/bin/env node
// Installs Kaku into the Cloudflare account Wrangler is signed in to (docs/design.md, "Install, open
// source and cost"). install.sh and install.ps1 check for Node.js and run this file, so macOS, Linux
// and Windows share one set of steps.
//
// Every step first looks for what it would create, so running the installer again picks up where
// it stopped. Answers are kept in .kaku-install.json (gitignored) for the next run. The installer
// never prints or stores secret values: secrets go to Cloudflare in a file only this user can read,
// deleted straight after the upload.
//
// --dry-run prints each command instead of running it, and changes nothing.

import { execFileSync, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { EMAIL, HOSTNAME, nameConfig, resourceNames, secretNames, setConfigValue, TEST_TURNSTILE_SITE_KEYS, WORKER_NAME } from "./deploy-config.mjs";
import { siteResourcesArgs } from "./site-resources.mjs";

const DRY_RUN = process.argv.includes("--dry-run");
const ANSWERS_FILE = ".kaku-install.json";
const DEFAULT_WORKER_NAME = "kaku";
const PLACEHOLDER_DATABASE_ID = "00000000-0000-0000-0000-000000000000";

function fail(message) {
  console.error(`\nkaku install: ${message}`);
  process.exit(1);
}

const step = (title) => console.log(`\n== ${title}`);

/** Runs wrangler and returns its standard output. Errors stop the install unless `allowFailure` is set. */
function wrangler(args, { allowFailure = false, quiet = false } = {}) {
  if (DRY_RUN) {
    console.log(`  would run: npx wrangler ${args.join(" ")}`);
    return { ok: true, stdout: "", stderr: "" };
  }
  const result = spawnSync("npx", ["wrangler", ...args], { encoding: "utf8", shell: process.platform === "win32", stdio: ["ignore", "pipe", "pipe"] });
  const ok = result.status === 0;
  if (!quiet && result.stdout) process.stdout.write(result.stdout);
  if (!ok && !allowFailure) fail(`wrangler ${args.slice(0, 3).join(" ")} failed:\n${result.stderr || result.stdout}`);
  return { ok, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

function npm(args) {
  if (DRY_RUN) return console.log(`  would run: npm ${args.join(" ")}`);
  execFileSync("npm", args, { stdio: "inherit", shell: process.platform === "win32" });
}

const alreadyExists = (output) => /already exists|already taken|already in use|code: 10004|code: 11009/i.test(output);

// --- answers ---------------------------------------------------------------------------------

function readAnswers() {
  return existsSync(ANSWERS_FILE) ? JSON.parse(readFileSync(ANSWERS_FILE, "utf8")) : {};
}

// One reader for the whole run: a reader per question drops lines that were already typed or piped.
const input = createInterface({ input: process.stdin, terminal: false });
const lines = input[Symbol.asyncIterator]();

async function ask(prompt, { current, validate, hint }) {
  for (;;) {
    process.stdout.write(`${prompt}${current ? ` [${current}]` : ""}: `);
    const next = await lines.next();
    if (next.done) fail("the installer needs answers on standard input.");
    const answer = next.value.trim() || current || "";
    if (validate(answer)) return answer;
    console.log(`  ${hint}`);
  }
}

async function gatherAnswers() {
  const saved = readAnswers();
  const worker = await ask("Worker name in Cloudflare. The database, bucket and queues are named after it", { current: saved.worker ?? DEFAULT_WORKER_NAME, validate: (value) => WORKER_NAME.test(value), hint: "Use up to 55 small letters, digits and hyphens, starting with a letter." });
  const host = (await ask("Site address, without https:// (for example example.com)", { current: saved.host, validate: (value) => HOSTNAME.test(value.toLowerCase()), hint: "Give a domain name such as example.com or blog.example.com." })).toLowerCase();
  const ownerEmail = (await ask("Your email address, for the owner account and sign-in codes", { current: saved.ownerEmail, validate: (value) => EMAIL.test(value), hint: "Give an email address." })).toLowerCase();
  console.log("\nKaku uses Turnstile on its sign-in and public forms. Add a widget for this hostname at");
  console.log("https://dash.cloudflare.com/?to=/:account/turnstile and paste its site key here. The secret key is asked for separately.");
  const turnstileSiteKey = await ask("Turnstile site key", { current: saved.turnstileSiteKey, validate: (value) => /^0x[A-Za-z0-9_-]{10,64}$/.test(value), hint: "Site keys start with 0x." });
  const answers = { worker, host, ownerEmail, turnstileSiteKey };
  if (!DRY_RUN) writeFileSync(ANSWERS_FILE, `${JSON.stringify(answers, null, 2)}\n`);
  return answers;
}

// --- Cloudflare resources ----------------------------------------------------------------------

function checkSignedIn() {
  step("Cloudflare account");
  const { ok, stdout } = wrangler(["whoami"], { allowFailure: true, quiet: true });
  if (!ok) fail("Wrangler is not signed in. Run `npx wrangler login`, then run the installer again.");
  if (!DRY_RUN && /more than one account/i.test(stdout) && !process.env.CLOUDFLARE_ACCOUNT_ID) fail("Your login can see more than one account. Set CLOUDFLARE_ACCOUNT_ID to the account Kaku goes in, then run the installer again.");
  console.log("  signed in");
}

function ensureDatabase(name) {
  step(`D1 database ${name}`);
  const find = () => (DRY_RUN ? null : JSON.parse(wrangler(["d1", "list", "--json"], { quiet: true }).stdout).find((database) => database.name === name));
  let database = find();
  if (!database) {
    wrangler(["d1", "create", name]);
    database = find();
  } else console.log("  already exists");
  return database?.uuid ?? PLACEHOLDER_DATABASE_ID;
}

/** Creates a named resource, treating "already exists" as done. */
function ensureNamed(title, args) {
  step(title);
  const { ok, stdout, stderr } = wrangler(args, { allowFailure: true });
  if (ok) return;
  if (alreadyExists(`${stdout}${stderr}`)) return console.log("  already exists");
  fail(`${title} could not be created:\n${stderr || stdout}`);
}

/** The domain mail is sent from: the site's own, without "www.". src/mail/outbox.ts derives the same one. */
const mailDomain = (host) => host.replace(/^www\./, "");

/** Turns on Email Sending for the domain and returns whether it is on. */
function ensureEmailSending(host) {
  step(`Email Sending for ${host}`);
  // Only sending is turned on. Inbound Email Routing stays off, so existing MX records are untouched.
  const listed = wrangler(["email", "sending", "list", host], { allowFailure: true, quiet: true });
  if (listed.ok && listed.stdout.includes(host)) {
    console.log("  already on");
    return true;
  }
  const enabled = wrangler(["email", "sending", "enable", host], { allowFailure: true });
  if (enabled.ok || alreadyExists(`${enabled.stdout}${enabled.stderr}`)) return true;
  console.log(`  Email Sending could not be turned on for ${host}. Sign-in codes and invites need it; turn it on in the dashboard under Email Service, then run the installer again.`);
  return false;
}

// --- configuration -----------------------------------------------------------------------------

function writeConfig({ host, turnstileSiteKey }, names, databaseId) {
  step("wrangler.jsonc");
  let source = nameConfig(readFileSync("wrangler.jsonc", "utf8"), names);
  source = setConfigValue(source, /"database_id": "[^"]*"/, `"database_id": "${databaseId}"`, "database_id");
  source = setConfigValue(source, /"SITE_HOST": "[^"]*"/, `"SITE_HOST": "${host}"`, "SITE_HOST");
  source = setConfigValue(source, /"SITE_ORIGIN": "[^"]*"/, `"SITE_ORIGIN": "https://${host}"`, "SITE_ORIGIN");
  source = setConfigValue(source, /"TURNSTILE_SITE_KEY": "[^"]*"/, `"TURNSTILE_SITE_KEY": "${turnstileSiteKey}"`, "TURNSTILE_SITE_KEY");
  // The site answers on its own domain. A custom domain route makes Cloudflare create the DNS
  // record and certificate; the zone must already be on this account.
  if (!/"routes":/.test(source)) source = source.replace(/("workers_dev": true,)/, `$1\n  "routes": [{ "pattern": "${host}", "custom_domain": true }],`);
  else source = setConfigValue(source, /"pattern": "[^"]*"/, `"pattern": "${host}"`, "routes pattern");
  if (DRY_RUN) return console.log("  would write the Worker's name, the names after it, the database id, site address, Turnstile site key and route");
  writeFileSync("wrangler.jsonc", source);
  console.log("  written");
}

// --- secrets and deploy --------------------------------------------------------------------------

function existingSecretNames() {
  if (DRY_RUN) return new Set();
  return secretNames(wrangler(["secret", "list", "--format", "json"], { allowFailure: true, quiet: true }));
}

async function missingSecrets() {
  step("Secrets");
  const present = existingSecretNames();
  const secrets = {};
  // HASH_SECRET is made once and never replaced: hashed addresses and stored keys depend on it.
  if (!present.has("HASH_SECRET")) secrets.HASH_SECRET = randomBytes(32).toString("base64url");
  if (!present.has("TURNSTILE_SECRET")) {
    secrets.TURNSTILE_SECRET = await ask("Turnstile secret key (not shown again)", { validate: (value) => /^0x[A-Za-z0-9_-]{10,80}$/.test(value), hint: "Secret keys start with 0x." });
  }
  console.log(Object.keys(secrets).length === 0 ? "  already set" : `  to set: ${Object.keys(secrets).join(", ")}`);
  return secrets;
}

function deploy(secrets) {
  step("Build, migrate and deploy");
  npm(["run", "build"]);
  wrangler(["d1", "migrations", "apply", "DB", "--remote", "--force"]);
  const resources = DRY_RUN ? [] : siteResourcesArgs("wrangler.jsonc");
  if (Object.keys(secrets).length === 0) return wrangler(["deploy", ...resources]);
  // The file is readable only by this user and removed even when the deploy fails.
  const folder = mkdtempSync(join(tmpdir(), "kaku-"));
  const file = join(folder, "secrets.json");
  try {
    if (!DRY_RUN) writeFileSync(file, JSON.stringify(secrets), { mode: 0o600 });
    wrangler(["deploy", "--secrets-file", file, ...resources]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * Makes the owner's account, who then signs in with an emailed code. When Email Sending could not be
 * turned on, no code can arrive, so the owner gets a printed one-time invite instead.
 */
function makeOwner(ownerEmail, mailWorks) {
  step("Owner account");
  const command = mailWorks ? "create-owner" : "reset-owner";
  if (DRY_RUN) return console.log(`  would run: node bin/kaku.mjs ${command} --email ${ownerEmail}`);
  execFileSync(process.execPath, ["bin/kaku.mjs", command, "--email", ownerEmail], { stdio: "inherit" });
}

async function main() {
  if (!existsSync("wrangler.jsonc") || !existsSync("migrations")) fail("run the installer from the Kaku folder.");
  console.log(`Kaku installer${DRY_RUN ? " (dry run: nothing changes)" : ""}`);
  const answers = await gatherAnswers();
  if (TEST_TURNSTILE_SITE_KEYS.test(answers.turnstileSiteKey)) fail("the Turnstile test key cannot protect a live site.");
  checkSignedIn();
  const names = resourceNames(answers.worker);
  const databaseId = ensureDatabase(names.database);
  ensureNamed(`R2 bucket ${names.bucket}`, ["r2", "bucket", "create", names.bucket]);
  for (const queue of names.queues) ensureNamed(`Queue ${queue}`, ["queues", "create", queue]);
  const mailWorks = ensureEmailSending(mailDomain(answers.host));
  writeConfig(answers, names, databaseId);
  deploy(await missingSecrets());
  makeOwner(answers.ownerEmail, mailWorks);
  console.log(`\nDone. The admin is at https://${answers.host}/ctrl.`);
}

await main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
input.close();
