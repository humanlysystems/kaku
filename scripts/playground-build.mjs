// Prepares playground/.build: the static files the playground Worker serves (Kaku's and its own) and
// the ordered migrations, so a copy can also survive a Worker deployment. Run after `npm run build`.

import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const build = new URL("../playground/.build/", import.meta.url);
rmSync(build, { recursive: true, force: true });
mkdirSync(build, { recursive: true });
cpSync(new URL("../public/", import.meta.url), new URL("assets/", build), { recursive: true });
cpSync(new URL("../playground/assets/", import.meta.url), new URL("assets/", build), { recursive: true });

const migrations = new URL("../migrations/", import.meta.url);
const files = readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort();
const steps = files.map((name) => ({ version: Number(name.split("_")[0]), sql: readFileSync(new URL(name, migrations), "utf8") }));
writeFileSync(new URL("schema.ts", build), `export const MIGRATIONS = ${JSON.stringify(steps)};\n`);
