<p align="center">
  <a href="https://getkaku.org"><img src="brand/kaku-icon-256.png" alt="Kaku" width="96" height="96"></a>
</p>

<h1 align="center">Kaku</h1>

<p align="center"><a href="https://getkaku.org">getkaku.org</a></p>

Kaku (kah-koo, Japanese for "to write"), by Humanly Systems, is a publishing system for personal sites that runs on your own Cloudflare account. One Worker serves the site and the admin, which lives at `/ctrl`.

Posts and pages open in the same editor from the dashboard and the public site. The writing layout stays the same across themes. Choose **More › Preview** to see the full page in your site’s theme. Edits to published work save privately. Choose **Review changes**, then **Update live post** or **Update live page** to show them to readers.

Kaku 2.0 serves published content and appearance from D1. After conversion, publishing a post or changing the title, theme, colour or font updates what visitors see in the same database transaction. A Worker renders each page on demand. Site history and assets use D1 and R2. Sign-in uses passkeys, with emailed codes for people who have not added one. 39 themes ship with it, among them Minimal, Night, Iki, Ma and Satori. Comments, a contact form and spam checks are built in, and an AI model (Workers AI, or your own key for Claude, OpenAI, Grok, Gemini, Ollama Cloud or an OpenAI-compatible server) is used only when you set one up.

## Install

Kaku needs a Cloudflare account on the Workers Paid plan with R2 turned on, and a [Turnstile](https://dash.cloudflare.com/?to=/:account/turnstile) widget made for your site's address. Install it from the browser or from a terminal.

### From the browser

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/humanlysystems/kaku)

Cloudflare copies Kaku into your GitHub or GitLab account, creates the database, the bucket and the queues, and deploys. Its form asks for:

- **The Worker's name**, and names for the database, bucket and queues. Give each site its own names.
- **`MAIL_DOMAIN`**, empty, or a domain on your account with Email Sending turned on. The site starts on a free workers.dev address, which Cloudflare cannot send email from, so until you connect your own domain mail comes from `noreply@` this one.
- **`TURNSTILE_SITE_KEY`** and **`TURNSTILE_SECRET`**, the two keys of your Turnstile widget.
- **`OWNER_EMAIL`**, your own address. It is saved in your copy's `wrangler.jsonc`, so tick **Create private Git repository**.

The build makes your owner account. Open the admin at `/ctrl`, type your address, enter the code Kaku emails you and add a passkey. When that code cannot reach you yet, because Email Sending is off for the mail domain, `MAIL_DOMAIN` is empty on a workers.dev site, or the Turnstile secret is missing, the build log ends with a one-time owner link instead, which works for 24 hours; if it runs out, retry the build for a new one.

If a setting is wrong, the build stops and names it. Change it under `"vars"` in `wrangler.jsonc` in your copy and commit; Cloudflare deploys again. If connecting GitHub leaves you on a "Select a repository" page, open the button again.

For invites and emailed sign-in codes, turn on Email Sending for your domain in the Cloudflare dashboard.

### Your own domain

Connect the domain to the Worker in the Cloudflare dashboard, under the Worker's **Settings**, **Domains & Routes**. Kaku answers there at once. The first connected custom domain replaces the temporary workers.dev address in links, feeds, the sitemap and email. When `www` is connected too, it goes to the domain without `www`.

- Add the domain to your Turnstile widget, or the forms and emailed sign-in codes refuse it.
- A passkey works only on the domain it was added on. On a new domain, sign in with an emailed code and add a passkey there. When no code can reach you, `npx kaku reset-owner --email you@example.com` prints a one-time link.
- To move from one domain to another, connect the new one and sign in there as an owner. Open **Settings › General** and confirm **Use this domain**. Signing in alone leaves the existing address in place.

### From a terminal

You need Node.js 22.19 or newer and a domain on your Cloudflare account. Download Kaku and sign Wrangler in:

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

The installer asks for the Worker's name, the site's domain, your email address and a Turnstile site and secret key. It creates the D1 database, the R2 bucket and the queues, named after the Worker, turns on Email Sending for the domain (inbound Email Routing stays off, so your MX records are untouched), writes the values into `wrangler.jsonc`, applies the migrations, deploys and makes your owner account. Open the admin at `/ctrl`, type your email address, enter the code Kaku emails you and add a passkey. If Email Sending could not be turned on, the installer prints a one-time owner invite instead.

Each step checks for what it would create, so running the installer again picks up where it stopped. `./install.sh --dry-run` prints every step without changing anything. If your login can see more than one account, set `CLOUDFLARE_ACCOUNT_ID` first.

## Update

Pull a newer release, then:

```bash
npm ci
npm run deploy
```

`npm run deploy` builds the admin, applies new migrations and deploys, with no separate database step. A copy made by the button does not follow new releases on its own: merge them into it, and Cloudflare deploys the result. Migrations keep what is stored, but some rename a column or build a table again, so an older Worker usually does not run on a newer database.

If you keep your own `wrangler.jsonc`, add `"redact_query_string": true` inside `"observability"` when updating to 2.0.2. This removes query strings from request URLs in Worker logs and traces. You can leave logging disabled.

### Go back

To restore content or a theme, open **Settings › Site versions** and review the changes before choosing **Make live**. This keeps the current software in place.

A Worker from the 1.x series cannot read a 2.0 release that references shared content. Keep a compatible Worker and both the R2 objects and D1 history for recovery. See [Kaku 2.0 publishing and recovery](docs/kaku-2.md) before updating a production site.

## Lost every passkey

Anyone who can reach the Cloudflare account can print a one-time owner invite valid for one hour.

```bash
node bin/kaku.mjs reset-owner --email you@example.com
```

## Export and backups

Tools › Export › Export everything downloads a zip with every entry as an HTML file, its comments and the settings and menus as JSON, and every media file. What is in the trash, messages, subscribers, users and site versions are left out, so it is a copy of the content, not a backup of the site. D1 Time Travel restores the database to any minute in the last 30 days, and site versions and deleted media are kept for 30 days.

To restore the database:

1. Turn on maintenance mode in Settings › Site versions › Recovery. Admin changes, the public forms, the Cron Trigger, the publish queue and clean-up stop.
2. Restore D1 with Time Travel, which overwrites it in place, and apply any migrations the restored copy lacks: `npx wrangler d1 migrations apply DB --remote`.
3. Sign everyone out: the restored sessions table can bring back sessions that had ended, such as ones closed by Log out everywhere or a passkey removal. Run `node bin/kaku.mjs end-sessions` (add `--dry-run` first to see the command), which ends every session and cancels pending email changes. You are signed out too; sign in again with a passkey or an emailed code.
4. Raise the recovery number in the same panel.
5. Turn maintenance mode off.
6. At once, make live a site version from the time you restored to.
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

`npm test` runs the Worker tests in the Workers runtime. `npm run check` confirms the generated binding types match `wrangler.jsonc` and type-checks the Worker, the tests and the admin. Browser tests of the whole site run with `npm run test:e2e`; [CONTRIBUTING.md](CONTRIBUTING.md) says what they need.

## Design

[docs/design.md](docs/design.md) describes how Kaku works, and [docs/design/](docs/design/README.md) holds the screen designs and theme mocks.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Licence

Apache 2.0. See [LICENSE](LICENSE). Copyright Humanly Systems LLC. The open-source components Kaku includes, and their licences, are listed in [THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt).
