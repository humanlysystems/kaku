<p align="center">
  <a href="https://getkaku.org">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="brand/kaku-mark-dark-512.png">
      <img src="brand/kaku-mark-light-512.png" alt="Kaku" width="96" height="96">
    </picture>
  </a>
</p>

<h1 align="center">Kaku</h1>

<p align="center"><a href="https://getkaku.org">getkaku.org</a></p>

Kaku (kah-koo, Japanese for "to write"), by Humanly Systems, is a publishing system for personal sites that runs on your own Cloudflare account. The site is served by one Worker, and the admin lives at `/ctrl`.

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

## Design

[docs/design.md](docs/design.md) describes how Kaku works, and [docs/design/](docs/design/README.md) holds the screen designs.

## Licence

Apache 2.0. See [LICENSE](LICENSE).
