# Kaku

Kaku (kah-koo, Japanese for "to write"), by Humanly Systems, is a publishing system for personal sites that runs on your own Cloudflare account.

This is the first build: a Worker that answers with a hello page at `/` and a placeholder admin page at `/ctrl`. Publishing, sign-in and storage are not built yet.

## Run it

```bash
npm install
npm run dev
```

The site is then at http://localhost:8787.

## Deploy

```bash
npm run deploy
```

If your Cloudflare login can see more than one account, set `CLOUDFLARE_ACCOUNT_ID` first. The Worker answers on its `workers.dev` address.

## Checks

```bash
npm run check
```

This confirms the generated binding types match `wrangler.jsonc` and type-checks the code.

## Licence

Apache 2.0. See [LICENSE](LICENSE).
