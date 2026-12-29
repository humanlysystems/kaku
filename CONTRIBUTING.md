# Contributing to Kaku

Kaku is a publishing system for personal sites that runs on the owner's own Cloudflare account. Bug reports, fixes, documentation and theme improvements are welcome.

## Before you start

- Read [docs/design.md](docs/design.md). It describes how Kaku works and what is out of scope, and a change that goes against it is unlikely to be merged.
- For anything larger than a small fix, open an issue first and describe the change. Agreeing on the approach early saves you rewriting the pull request.
- Security problems are not reported in issues. See [SECURITY.md](SECURITY.md).

## Set up

You need Node.js 22.19 or newer and a Cloudflare account on the Workers Paid plan.

```bash
npm install
npm run dev
```

The site is then at http://localhost:8787. `npm run dev` uses local copies of D1 and R2, so your site there stays as it is. Workers AI has no local copy: the AI binding opens a remote session in your Cloudflare account. [README.md](README.md) says how to work offline without it.

## Make a change

1. Fork the repository and create a branch from `main`.
2. Keep the change to one purpose. A fix and an unrelated refactor go in separate pull requests.
3. Run the checks before you push:

   ```bash
   npm run check
   npm test
   ```

   GitHub runs the same checks on every pull request.

4. Open a pull request against `main` and fill in the template.

## Code

- TypeScript, strict mode. Run `npm run types` after changing `wrangler.jsonc` so the binding types stay in step.
- Comments say why, not what: the invariant, the limit or the security choice behind the code.
- Public pages never read D1. They come from pre-rendered files in R2, and a change that adds a database read to a public page is not accepted.
- No new runtime dependency without a reason in the pull request. The admin and the Worker stay small.
- User-facing text in the admin is plain and short. Kaku calls frozen copies of the site "site versions", never "releases".

## Browser tests

`e2e/` tests Kaku in a real browser: the admin's screens, the Worker and the pages a visitor gets. Each test starts an empty site in a temporary folder and deletes it afterwards, so the development site is never touched. The tests need `npm run build`, `wrangler.local.jsonc` (see [README.md](README.md)) and the browsers:

```bash
npx playwright install chromium webkit
```

```bash
npm run test:e2e
```

One engine at a time takes about four minutes: `npm run test:e2e -- --project=chromium`. The comment test asks Cloudflare to check its published test token, so it needs the internet. Run these tests after a change to a screen, to publishing or to a theme.

## Speed

`npm run benchmark` times everyday actions, such as publishing a post or changing the theme, on local sites with 10, 100 and 1,000 posts, and `npm run benchmark -- 3000` on another size. `--samples 30` measures every action 30 times, `--json numbers.json` keeps the numbers, and `KAKU_BENCHMARK_ROOT` names another built copy of Kaku to measure with the same script. It takes a few minutes and needs what the browser tests need, apart from the browsers. Compare its numbers with those of the commit before yours on the same computer. They leave out the distance to Cloudflare.

## Theme pictures

Appearance › Themes shows a picture of each built-in theme, kept in `admin/theme-pictures/`. `npm run check` fails when a theme has changed since its picture was taken. The script that takes them needs Chromium and `wrangler.local.jsonc`, which [README.md](README.md) describes:

```bash
npx playwright install chromium
```

```bash
npm run theme:pictures
```

## Commits

Write the subject in the imperative and say what changed: "Fix the schedule time on the Publish step", not "fixes" or "updates". Explain the reason in the body when it is not obvious.

## Documentation

Docs and comments describe what the code does today, in the present tense. Features that are not built yet do not appear in them.

## Licence

Kaku is licensed under Apache 2.0. By sending a pull request you agree that your contribution is licensed under the same terms, as section 5 of the [licence](LICENSE) describes.
