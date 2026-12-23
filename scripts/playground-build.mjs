// Prepares playground/.build: the static files the playground Worker serves (Kaku's and its own) and
// the database schema as one string, since a copy makes its own tables. Run after `npm run build`.

import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const build = new URL("../playground/.build/", import.meta.url);
rmSync(build, { recursive: true, force: true });
mkdirSync(build, { recursive: true });
cpSync(new URL("../public/", import.meta.url), new URL("assets/", build), { recursive: true });
cpSync(new URL("../playground/assets/", import.meta.url), new URL("assets/", build), { recursive: true });

const migrations = new URL("../migrations/", import.meta.url);
const files = readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort();
const schema = files.map((name) => readFileSync(new URL(name, migrations), "utf8")).join("\n");
writeFileSync(new URL("schema.ts", build), `export const SCHEMA = ${JSON.stringify(schema)};\n`);
