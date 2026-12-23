<p align="center">
  <a href="https://getkaku.org"><img src="brand/kaku-icon-256.png" alt="Kaku" width="96" height="96"></a>
</p>

<h1 align="center">Kaku</h1>

<p align="center"><a href="https://getkaku.org">getkaku.org</a></p>

Kaku (kah-koo, Japanese for "to write"), by Humanly Systems, is a publishing system for personal sites that runs on your own Cloudflare account. One Worker serves the site and the admin, which lives at `/ctrl`.

Posts, pages and projects are written in a plain editor that shows the text as it reads on the site, and each publish builds a frozen site version in R2, so the public site makes no database calls. Sign-in uses passkeys, with emailed codes for people who have not added one. Five themes ship with it: Minimal, Night, Iki, Ma and Satori. Comments, a contact form and spam checks are built in, and an AI model (Workers AI, or your own key for Claude, OpenAI, Grok, Gemini, Ollama Cloud or an OpenAI-compatible server) is used only when you set one up.

## Install

You need Node.js 22.19 or newer, a Cloudflare account on the Workers Paid plan, and a domain on that account. Download Kaku and sign Wrangler in:

```bash
git clone https://github.com/humanlysystems/kaku
cd kaku
npm ci
npx wrangler login
```

Then, on macOS or Linux:

```bash
./install.sh
```

On Windows:

```powershell
.\install.ps1
```

The installer asks for the site's domain, your email address and a Turnstile site and secret key (create the widget in the Cloudflare dashboard under Turnstile). It creates the D1 database, the R2 bucket and the queues, turns on Email Sending for the domain (inbound Email Routing stays off, so your MX records are untouched), writes the values into `wrangler.jsonc`, applies the migrations, deploys and prints a one-time owner invite that works for 24 hours. Open it and add a passkey.

Each step checks for what it would create, so running the installer again picks up where it stopped. `./install.sh --dry-run` prints every step without changing anything. If your login can see more than one account, set `CLOUDFLARE_ACCOUNT_ID` first.

## Update

Pull a newer release, then:

```bash
npm ci
npm run deploy
```

`npm run deploy` builds the admin, applies new migrations and deploys, with no separate database step. Migrations only add tables and columns. Downgrades are not supported.

## Lost every passkey

Anyone who can reach the Cloudflare account can print a new owner invite:

```bash
node bin/kaku.mjs reset-owner --email you@example.com
```

## Export and backups

Settings › Site versions › Export everything downloads a zip with every entry as an HTML file, the settings and menus as JSON, and every media file. D1 Time Travel restores the database to any minute in the last 30 days, and site versions and deleted media are kept for 30 days.

To restore the database:

1. Turn on maintenance mode in Settings › Site versions › Recovery. Admin changes, the public forms, the Cron Trigger, the publish queue and clean-up stop.
2. Restore D1 with Time Travel, which overwrites it in place, and apply any migrations the restored copy lacks: `npx wrangler d1 migrations apply DB --remote`.
3. Sign everyone out: the restored sessions table can bring back sessions that had ended, such as ones closed by Log out everywhere or a passkey removal. Run `node bin/kaku.mjs end-sessions` (add `--dry-run` first to see the command), which ends every session and cancels pending email changes. You are signed out too; sign in again with a passkey or an emailed code.
4. Raise the recovery number in the same panel.
5. Make live a site version from the time you restored to.
6. Turn maintenance mode off.
7. Check Users again: people, roles, passkeys and sign-in emails are as they were at the time you restored to, so anyone removed, disabled or changed since then needs the change made again.

## Develop

```bash
npm install
npm run dev
```

The site is then at http://localhost:8787. `wrangler dev` with the AI binding needs a remote session; to work offline, copy `wrangler.jsonc` to `wrangler.local.jsonc` without the `"ai"` line and run `npm run dev:offline`. Both commands bring the local database up to date before they start. Local secrets go in `.dev.vars` (`HASH_SECRET`, and `TURNSTILE_SECRET` set to Cloudflare's test secret).

```bash
npm test
npm run check
```

`npm test` runs the Worker tests in the Workers runtime. `npm run check` confirms the generated binding types match `wrangler.jsonc` and type-checks the Worker, the tests and the admin.

## Design

[docs/design.md](docs/design.md) describes how Kaku works, and [docs/design/](docs/design/README.md) holds the screen designs and theme mocks.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Licence

Apache 2.0. See [LICENSE](LICENSE). Copyright Humanly Systems LLC.
