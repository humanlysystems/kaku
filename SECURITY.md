# Security

## Reporting a problem

Do not open a public issue for a security problem. Report it privately in one of two ways:

- GitHub: the Security tab of this repository, then "Report a vulnerability".
- Email: hello@humanly.is, with "Kaku security" in the subject.

Include the Kaku version or commit, what an attacker can do, and the steps to reproduce it. You get a reply within 3 working days, and a fix or a plan within 30 days. We credit reporters in the release notes unless you ask us not to.

## Supported versions

Security fixes go into the latest release. Kaku has no long-term support branches; updating means running `npm run deploy` from the newer release.

## Scope

In scope: the Kaku Worker, the admin at `/ctrl` and its API, the publish pipeline, the bundled themes, and the install and update steps in this repository.

Out of scope: problems in Cloudflare's own products, sites that run modified copies of Kaku, and findings that need the owner's Cloudflare account or API keys to already be compromised.
