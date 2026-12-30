// The parts of installing and deploying that only read and rewrite wrangler.jsonc, shared by
// bin/install.mjs (terminal) and bin/deploy.mjs (Deploy to Cloudflare button). Nothing here runs a
// command or touches the network, so test/deploy-config.test.ts runs all of it.

export const TEST_TURNSTILE_SITE_KEYS = /^[123]x0{20}(AA|AB|BB|FF)$/;
export const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const EMAIL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
/** Queue names stop at 63 characters, and the longest one here is the Worker's name plus "-publish". */
export const WORKER_NAME = /^[a-z]([a-z0-9-]{0,53}[a-z0-9])?$/;
const QUEUE_BINDINGS = { publish: "PUBLISH_QUEUE", mail: "MAIL_QUEUE", checks: "CHECKS_QUEUE" };

/** Reads JSON with // comments and trailing commas, leaving both alone inside strings. */
export function parseJsonc(source) {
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

const GENERATED_ID = /^[0-9a-f]{32}$/;
const ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

/**
 * The SQL that makes a site's first account: an owner with the address given at install. It adds
 * nobody once the site has any account, so a second run, or a run against a restored backup, never
 * adds another owner. The owner signs in at the admin with a code mailed to that address, as anyone
 * without a passkey does, and then adds a passkey. The audit row is written only when the account is.
 */
export function firstOwnerSql({ userId, email, auditId, now }) {
  // Every value goes into the SQL as a literal, so each one is checked against a pattern that has no quotes.
  if (!EMAIL.test(email) || !GENERATED_ID.test(userId) || !GENERATED_ID.test(auditId) || !ISO_TIME.test(now)) throw new Error("firstOwnerSql: a value is not in the expected form.");
  return `INSERT INTO users (id, email, name, role, created_at) SELECT '${userId}', '${email.toLowerCase()}', '', 'owner', '${now}' WHERE NOT EXISTS (SELECT 1 FROM users);
INSERT INTO audit_log (id, user_id, action, target, outcome, at) SELECT '${auditId}', NULL, 'create_owner', '${userId}', 'done', '${now}' WHERE EXISTS (SELECT 1 FROM users WHERE id = '${userId}');`;
}

/** Everything a Worker of this name owns, so two Kaku sites fit in one account. */
export const resourceNames = (worker) => ({ worker, database: `${worker}-db`, bucket: `${worker}-media`, queues: Object.keys(QUEUE_BINDINGS).map((job) => `${worker}-${job}`) });

/** Replaces one value in wrangler.jsonc, keeping its comments and layout. */
export function setConfigValue(source, pattern, replacement, label) {
  if (!pattern.test(source)) throw new Error(`wrangler.jsonc has no ${label} line to set.`);
  return source.replace(pattern, replacement);
}

/** Writes the Worker's name, and the names that follow from it, into the text of wrangler.jsonc. */
export function nameConfig(source, { worker, database, bucket }) {
  source = setConfigValue(source, /^  "name": "[^"]*"/m, `  "name": "${worker}"`, "name");
  source = setConfigValue(source, /"database_name": "[^"]*"/, `"database_name": "${database}"`, "database_name");
  source = setConfigValue(source, /"bucket_name": "[^"]*"/, `"bucket_name": "${bucket}"`, "bucket_name");
  return setConfigValue(source, /"queue": "[^"]*-(publish|mail|checks)"/g, `"queue": "${worker}-$1"`, "queue");
}

/** True in the build Cloudflare runs for a copy made by the Deploy to Cloudflare button. */
export const isCloudflareBuild = (env) => env.WORKERS_CI === "1";

/** A site address as people type it: "https://Example.com/" is example.com. */
const hostFrom = (value) => String(value ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");

/** The domain wrangler.jsonc connects to the Worker, or undefined. */
export const connectedDomain = (config) => (config.routes ?? []).find((route) => route.custom_domain)?.pattern;

/**
 * The answers from the button's form, which Cloudflare stores as the vars in the copy's
 * wrangler.jsonc. Every problem names the var to change, because the fix is an edit to that file.
 */
export function buttonSettings(vars, { domain, workersDevHost, hasOwner }) {
  const problems = [];
  // Copies made by Kaku up to 1.2 name their domain in SITE_HOST, with "localhost" for none.
  const typed = hostFrom(vars.SITE_HOST);
  const host = domain ?? (typed === "" || typed === "localhost" ? workersDevHost : typed);
  if (!host) problems.push('This Worker\'s workers.dev address could not be looked up. Name your domain above "vars": "routes": [{ "pattern": "example.com", "custom_domain": true }].');
  else if (!HOSTNAME.test(host)) problems.push("SITE_HOST: a domain name such as example.com or blog.example.com.");
  const turnstileSiteKey = String(vars.TURNSTILE_SITE_KEY ?? "").trim();
  if (!/^0x[A-Za-z0-9_-]{10,64}$/.test(turnstileSiteKey)) {
    problems.push(TEST_TURNSTILE_SITE_KEYS.test(turnstileSiteKey) ? "TURNSTILE_SITE_KEY: your own widget's site key. This one is Cloudflare's test key, which lets every bot through." : "TURNSTILE_SITE_KEY: your Turnstile widget's site key, which starts with 0x.");
  }
  const mailDomain = hostFrom(vars.MAIL_DOMAIN);
  if (mailDomain && !HOSTNAME.test(mailDomain)) problems.push("MAIL_DOMAIN: empty, or a domain with Email Sending turned on, such as example.com.");
  const ownerEmail = String(vars.OWNER_EMAIL ?? "").trim().toLowerCase();
  if (!hasOwner && !EMAIL.test(ownerEmail)) problems.push("OWNER_EMAIL: the email address of the site's owner.");
  if (problems.length > 0) throw new Error(`Change these under "vars" in wrangler.jsonc in your copy of Kaku and commit. Cloudflare then deploys again.\n- ${problems.join("\n- ")}`);
  return { host, turnstileSiteKey, mailDomain, ownerEmail, customDomain: !host.endsWith(".workers.dev") };
}

/** What the build log says about email: where it comes from, or why there is none. */
export function mailNote({ customDomain, mailDomain = "" }) {
  if (customDomain) return "Invites and sign-in codes are emailed from this domain. Turn on Email Sending for it in the Cloudflare dashboard if it is off.";
  if (mailDomain) return `Invites and sign-in codes are emailed from noreply@${mailDomain}. Turn on Email Sending for ${mailDomain} in the Cloudflare dashboard if it is off.`;
  return "A workers.dev address cannot send email, so sign in with a passkey. Set MAIL_DOMAIN, or move to your own domain, for invites and sign-in codes.";
}

/**
 * The config the button's build deploys: the copy's own, with the checked answers in place. Its
 * resource names and ids stay as Cloudflare wrote them.
 */
export function buttonConfig(config, { host, turnstileSiteKey, mailDomain = "", customDomain }) {
  // The owner's address is for the build alone, so the running Worker never holds it.
  // The Worker takes its address from its requests, so an older copy's address settings stay behind too.
  const { OWNER_EMAIL: _buildOnly, SITE_HOST: _host, SITE_ORIGIN: _origin, ...vars } = config.vars;
  const producers = config.queues.producers;
  const queueNames = new Set(producers.map((producer) => producer.queue));
  // The form renames queues where they are sent to. A consumer left on the old name would read a queue nobody fills.
  const consumers = config.queues.consumers.map((consumer) => {
    if (queueNames.has(consumer.queue)) return consumer;
    const binding = QUEUE_BINDINGS[/-(publish|mail|checks)$/.exec(consumer.queue)?.[1]];
    const renamed = producers.find((producer) => producer.binding === binding);
    if (!renamed) throw new Error(`wrangler.jsonc reads the queue ${consumer.queue}, but nothing sends to it.`);
    return { ...consumer, queue: renamed.queue };
  });
  return {
    ...config,
    ...(customDomain ? { workers_dev: false, routes: config.routes ?? [{ pattern: host, custom_domain: true }] } : {}),
    queues: { producers, consumers },
    vars: { ...vars, TURNSTILE_SITE_KEY: turnstileSiteKey, MAIL_DOMAIN: mailDomain },
  };
}

/**
 * The secrets already on the Worker, from `wrangler secret list`. Only "no such Worker" means none:
 * after any other failure the answer is unknown, and guessing "none" would replace HASH_SECRET, which
 * every stored hash and key depends on.
 */
export function secretNames({ ok, stdout, stderr }) {
  if (ok) return new Set(JSON.parse(stdout).map((secret) => secret.name));
  if (/Worker "[^"]*" not found|code: 10007/i.test(`${stdout}${stderr}`)) return new Set();
  throw new Error(`The Worker's secrets could not be listed:\n${stderr || stdout}`);
}
