// What the installer and the Deploy to Cloudflare button read from and write to wrangler.jsonc.

import { describe, expect, it } from "vitest";
import { buttonConfig, buttonSettings, connectedDomain, isCloudflareBuild, mailNote, nameConfig, parseJsonc, resourceNames, secretNames, WORKER_NAME } from "../bin/deploy-config.mjs";
import packageJson from "../package.json";
import exampleSecrets from "../.dev.vars.example?raw";
import configSource from "../wrangler.jsonc?raw";

const SITE_KEY = "0x4AAAAAAAexample_key";
const config = parseJsonc(configSource);
const answers = { ...config.vars, TURNSTILE_SITE_KEY: SITE_KEY, OWNER_EMAIL: "Owner@Example.com" };
const context = { workersDevHost: "kaku.someone.workers.dev", hasOwner: false };

describe("naming the Worker", () => {
  it("puts the chosen name on the Worker, database, bucket and every queue", () => {
    const named = parseJsonc(nameConfig(configSource, resourceNames("my-journal")));
    expect(named.name).toBe("my-journal");
    expect(named.d1_databases[0].database_name).toBe("my-journal-db");
    expect(named.r2_buckets[0].bucket_name).toBe("my-journal-media");
    const queues = ["my-journal-publish", "my-journal-mail", "my-journal-checks"];
    expect(named.queues.producers.map((producer: { queue: string }) => producer.queue).sort()).toEqual([...queues].sort());
    expect(named.queues.consumers.map((consumer: { queue: string }) => consumer.queue).sort()).toEqual([...queues].sort());
  });

  it("renames a site that was named before", () => {
    const twice = nameConfig(nameConfig(configSource, resourceNames("first-mail")), resourceNames("second"));
    expect(twice).toBe(nameConfig(configSource, resourceNames("second")));
  });

  it("keeps names Cloudflare accepts", () => {
    for (const name of ["kaku", "my-journal", "a", "a".repeat(55)]) expect(WORKER_NAME.test(name)).toBe(true);
    for (const name of ["", "My-Journal", "-kaku", "kaku-", "2024", "a b", 'x"y', "a".repeat(56)]) expect(WORKER_NAME.test(name)).toBe(false);
  });
});

describe("the button's form", () => {
  it("describes every setting it asks for, and offers no secret value", () => {
    const asked = [...Object.keys(config.vars), "TURNSTILE_SECRET"].sort();
    expect(Object.keys(packageJson.cloudflare.bindings).sort()).toEqual(asked);
    expect(exampleSecrets.split("\n").filter((line) => line && !line.startsWith("#"))).toEqual(["TURNSTILE_SECRET="]);
  });

  it("asks for no site address", () => {
    expect(Object.keys(config.vars).filter((name) => name.startsWith("SITE_"))).toEqual([]);
  });

  it("takes the domain wrangler.jsonc connects, or the one an older copy names", () => {
    const withDomain = { ...config, routes: [{ pattern: "example.com", custom_domain: true }] };
    expect(buttonSettings(answers, { ...context, domain: connectedDomain(withDomain) })).toMatchObject({ host: "example.com", customDomain: true });
    for (const typed of ["example.com", " https://Example.com/ "]) {
      expect(buttonSettings({ ...answers, SITE_HOST: typed }, context)).toEqual({ host: "example.com", turnstileSiteKey: SITE_KEY, mailDomain: "", ownerEmail: "owner@example.com", customDomain: true });
    }
  });

  it("uses the workers.dev address when no domain is given", () => {
    for (const vars of [answers, { ...answers, SITE_HOST: "localhost" }]) expect(buttonSettings(vars, context)).toMatchObject({ host: "kaku.someone.workers.dev", customDomain: false });
    expect(() => buttonSettings(answers, { ...context, workersDevHost: null })).toThrow("custom_domain");
    expect(buttonSettings({ ...answers, MAIL_DOMAIN: " https://Site.example/ " }, context)).toMatchObject({ mailDomain: "site.example" });
    expect(() => buttonSettings({ ...answers, MAIL_DOMAIN: "not a domain" }, context)).toThrow("MAIL_DOMAIN");
    expect(mailNote({ customDomain: false, mailDomain: "site.example" })).toContain("noreply@site.example");
    expect(mailNote({ customDomain: false, mailDomain: "" })).toContain("cannot send email");
    expect(mailNote({ customDomain: true, mailDomain: "" })).toContain("from this domain");
  });

  it("names every wrong setting at once, and refuses the test key", () => {
    const wrong = () => buttonSettings({ ...config.vars, SITE_HOST: "not a host" }, context);
    for (const setting of ["SITE_HOST", "TURNSTILE_SITE_KEY", "test key", "OWNER_EMAIL"]) expect(wrong).toThrow(setting);
    expect(() => buttonSettings({ ...answers, OWNER_EMAIL: "x' OR 1=1" }, context)).toThrow("OWNER_EMAIL");
  });

  it("asks for no owner once someone can sign in", () => {
    expect(() => buttonSettings({ ...answers, OWNER_EMAIL: "" }, { ...context, hasOwner: true })).not.toThrow();
  });
});

describe("the config the button deploys", () => {
  it("connects an older copy's domain, and leaves the address settings and the owner's email out", () => {
    const older = { ...config, vars: { ...answers, SITE_HOST: "example.com", SITE_ORIGIN: "https://example.com" } };
    const deployed = buttonConfig(older, buttonSettings(older.vars, context));
    expect([deployed.workers_dev, deployed.routes]).toEqual([false, [{ pattern: "example.com", custom_domain: true }]]);
    expect(deployed.vars).toEqual({ TURNSTILE_SITE_KEY: SITE_KEY, MAIL_DOMAIN: "" });
    expect(JSON.stringify(deployed)).not.toContain("wner@");
    expect(deployed.d1_databases).toEqual(config.d1_databases);
  });

  it("adds no route on workers.dev", () => {
    expect(buttonConfig(config, buttonSettings(answers, context))).not.toHaveProperty("routes");
  });

  it("keeps every domain wrangler.jsonc connects", () => {
    const routes = [{ pattern: "example.com", custom_domain: true }, { pattern: "www.example.com", custom_domain: true }];
    expect(buttonConfig({ ...config, routes }, buttonSettings(answers, { ...context, domain: "example.com" })).routes).toEqual(routes);
  });

  it("reads the queues it sends to when only the senders were renamed", () => {
    const renamed = structuredClone(config);
    for (const producer of renamed.queues.producers) producer.queue = `blog-${producer.binding.toLowerCase()}`;
    const { producers, consumers } = buttonConfig(renamed, buttonSettings(answers, context)).queues;
    expect(consumers.map((consumer: { queue: string }) => consumer.queue).sort()).toEqual(producers.map((producer: { queue: string }) => producer.queue).sort());
    expect(consumers.map((consumer: { max_retries: number }) => consumer.max_retries)).toEqual(config.queues.consumers.map((consumer: { max_retries: number }) => consumer.max_retries));
  });
});

describe("deploying", () => {
  it("takes the button's path only in Cloudflare's build", () => {
    expect(isCloudflareBuild({ WORKERS_CI: "1" })).toBe(true);
    expect(isCloudflareBuild({ CI: "true" })).toBe(false);
  });

  it("treats only a missing Worker as having no secrets", () => {
    expect(secretNames({ ok: true, stdout: '[{"name":"HASH_SECRET","type":"secret_text"}]', stderr: "" })).toEqual(new Set(["HASH_SECRET"]));
    expect(secretNames({ ok: false, stdout: "", stderr: 'Worker "kaku" not found.' }).size).toBe(0);
    for (const stderr of ["Authentication error [code: 10000]", "getaddrinfo ENOTFOUND", "wrangler: command not found"]) expect(() => secretNames({ ok: false, stdout: "", stderr })).toThrow("could not be listed");
  });
});
