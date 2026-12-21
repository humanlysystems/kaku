#!/usr/bin/env node
// Kaku's command-line tool. `kaku reset-owner --email <address>` prints a one-time owner invite: it
// signs in a new owner on a fresh install, or recovers an owner who lost every passkey. It runs
// `wrangler d1 execute` against the database in wrangler.jsonc, so it works only for someone who
// can already reach the Cloudflare account.

import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function fail(message) {
  console.error(`kaku: ${message}`);
  process.exit(1);
}

function option(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

/** Reads wrangler.jsonc, dropping comments outside strings. */
function readWranglerConfig() {
  const source = readFileSync("wrangler.jsonc", "utf8");
  let out = "";
  let inString = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (inString) {
      out += character;
      if (character === "\\") out += source[++index];
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
      out += character;
    } else if (character === "/" && source[index + 1] === "/") {
      while (index < source.length && source[index] !== "\n") index++;
      out += "\n";
    } else out += character;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

function d1(sql, local) {
  const args = ["wrangler", "d1", "execute", "DB", local ? "--local" : "--remote", "--json", "--command", sql];
  return JSON.parse(execFileSync("npx", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
}

function resetOwner(args) {
  const email = (option(args, "--email") ?? "").trim().toLowerCase();
  if (!EMAIL.test(email)) fail("give the owner's address: kaku reset-owner --email you@example.com");
  const local = args.includes("--local");
  const config = readWranglerConfig();
  const origin = config.vars?.SITE_ORIGIN;
  if (!origin) fail("wrangler.jsonc has no SITE_ORIGIN");
  const settings = d1("SELECT value_json FROM settings WHERE key = 'security'", local)[0]?.results?.[0];
  const adminPath = settings ? JSON.parse(settings.value_json).adminPath ?? "/ctrl" : "/ctrl";
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const id = randomUUID().replace(/-/g, "");
  const now = new Date();
  // email is checked against EMAIL above and the rest are generated here, so the literals are safe.
  d1(
    `UPDATE invites SET used_at = '${now.toISOString()}' WHERE email = '${email}' AND used_at IS NULL;
     INSERT INTO invites (id, email, role, token_hash, delivery_status, expires_at, invited_by, created_at)
     VALUES ('${id}', '${email}', 'owner', '${tokenHash}', 'printed', '${new Date(now.getTime() + INVITE_TTL_MS).toISOString()}', NULL, '${now.toISOString()}');
     INSERT INTO audit_log (id, user_id, action, target, outcome, at) VALUES ('${randomUUID().replace(/-/g, "")}', NULL, 'reset_owner', '${id}', 'done', '${now.toISOString()}');`,
    local,
  );
  console.log(`One-time owner invite for ${email}, valid for 24 hours:\n\n  ${origin}${adminPath}/invite#${token}\n\nOpen it, then add a passkey.`);
}

const [command, ...rest] = process.argv.slice(2);
if (command === "reset-owner") resetOwner(rest);
else fail("commands: reset-owner --email <address> [--local]");
