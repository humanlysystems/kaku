# Kaku design

## Summary

Kaku (kah-koo, Japanese for “to write”), by Humanly Systems, is an open-source publishing system for personal sites that runs entirely on the owner’s own Cloudflare account: one Worker, one D1 database and one R2 bucket, with no server to look after. Visitors get fast, plain pages; the owner writes at `/ctrl` in a Medium-style editor. Nothing in the code is specific to one site: sections, the home page, menus and the theme are each site’s own settings.

Goals for the first version:

- Write, schedule and publish posts and pages from the browser, with images, without touching code or deploys.
- Keep the public site fast and working even when the database is slow or down: published pages are pre-rendered files.
- Fit a personal site inside the Workers Paid plan ($5 a month) with no extra usage charges.
- Install from one command or a Deploy to Cloudflare button.
- Ship as a Humanly Systems open-source project in the SaaS apps section of humanly.is.

The screen designs are in [design/](design/README.md).

## Not in the first version

- **Hosted comment services.** Comments are Kaku’s own: moderated, then built into the page (see Comments). No third-party comment embed loads on the site.
- **Plugins.** Third-party code inside the CMS is where WordPress sites get broken into. Leaving it out is part of the pitch.
- **Plugins, a theme directory or a theme marketplace.** Integrations come only from Kaku itself and are reviewed with the rest of the code. Owners can upload a theme of their own (see Themes), and it stays private to their site. Taking payments on the site itself (Stripe Checkout, Razorpay, PayPal Checkout, with orders and refunds) is not included either.
- **Several sites in one install.** One install serves one site; a second site is a second install.
- **Photo galleries and sales.** Kaku is for writing and showing work, not for selling prints or running a photo store.
- **A block page builder.** Pages are written in the same editor as posts. A project’s card fields (name, one line, icon, group, status, links) sit in the project form; a project with its own page gets that page’s text from Write the page, which opens the same editor.

## Architecture

One Worker answers every request. Public pages come from pre-rendered files in R2 behind the edge cache; the admin and its API read and write D1. The public path never touches D1, so a database problem cannot take the site down.

```mermaid
flowchart LR
  visitor["Visitor<br/>reads the site"]
  cron["Cron Trigger<br/>every 5 minutes"]
  owner["Owner<br/>signed in at /ctrl"]
  subgraph worker["Kaku Worker"]
    public["Public pages<br/>and /media files"]
    renderer["Publish renderer<br/>D1 entries to HTML"]
    api["/ctrl API<br/>admin reads, writes"]
  end
  r2[("R2 bucket<br/>site/ pre-rendered pages<br/>media/ images")]
  d1[("D1 database<br/>entries, users, sessions")]
  services["Limiter, Email, Turnstile<br/>rate limits, codes, bot check"]
  visitor -- cached --> public
  cron --> renderer
  owner --> api
  public == reads ==> r2
  renderer -- writes on publish --> r2
  renderer --> d1
  api --> d1
  api --> services
```

Kaku on one Cloudflare account: visitors read pre-rendered files from R2; only the admin touches D1.

The thick path is the only one a visitor uses; the renderer and the admin are the only parts that read D1.

| Part | Cloudflare product | What it does |
| --- | --- | --- |
| `kaku` Worker | Workers (TypeScript) | Serves public pages, `/media/*`, `/ctrl` and `/ctrl/api/*` |
| Admin app | Workers static assets | The `/ctrl` screens: plain TypeScript and CSS built with Vite, no framework |
| `<site>-db` | D1 | Posts, pages, projects, published copies, site version history, users, sessions, messages, redirects, audit log |
| `<site>-media` | R2 | Uploaded images, every site version’s pages, and the live pointer |
| `Publisher` | Durable Object (SQLite) | Builds site versions one at a time and switches the live pointer |
| Publish queue | Queues | Hands publish and rebuild jobs to the Publisher, with retries |
| `Limiter` | Durable Object (SQLite) | Rate limits for sign-in, codes, the contact form and uploads |
| Sign-in and contact mail | Email Service (`send_email`) | Sign-in codes and contact-form notices |
| Bot check | Turnstile | Emailed-code sign-in form and the contact form |
| Scheduler | Cron Trigger, every 5 minutes | Publishes scheduled posts |
| Spam check (optional) | Workers AI | Scores contact messages and translates non-English ones |

## Public site and publishing

Publishing renders every page the change touches into R2 as part of a new site version: one complete copy of the public site, frozen at one moment. One small file says which site version is live. Visitors never see a half-updated site, and the public path never touches D1. Pages carry no admin code and no tracking.

### What a site version is made of

| Object in R2 | Key | Changes? |
| --- | --- | --- |
| A page or file | `site/objects/<sha256>` | Never; named by its own content |
| A site version’s list | `site/versions/<version-id>.json` | Never; maps every public path to an object and holds the redirects |
| The live pointer | `site/live.json` | Replaced in one write when a new site version goes live |

Unchanged pages are shared between site versions, so a new site version only stores the pages that actually changed.

### A visitor’s request

1. Read `site/live.json`, held in the Worker’s memory and the Cache API with one absolute expiry, 30 seconds after it was fetched; a copy taken from the cache keeps the cache’s expiry and never gets a fresh 30 seconds. One refresh runs at a time per isolate, and a pointer with a lower generation than the one already held is ignored. A publish or a Make live shows everywhere within about 30 seconds.
2. Load that site version’s list, cached with no expiry because it never changes.
3. Match the path: a redirect answers 301 or 302; a page streams its object, cached by hash for good. Browsers get `Cache-Control: no-cache` with the hash as ETag, so an unchanged page answers 304. Redirects and 404 answers carry the same no-cache header, so a browser never keeps an old 301 after a Make live, and a conditional request is answered only after the live site version is known.
4. A path not in the list gets that site version’s 404 page. The lookup order is: page, then an old address kept as a redirect, then 404.

### Drafts never reach visitors

- Editing and autosave change only the entry’s working copy.
- Publish copies the working copy (title, body, tags, URL, cover, SEO, fields) into a new, unchangeable `entry_publications` row. The same D1 transaction records a numbered site\_ops row and a `publish_jobs` row.
- Site versions are built only from publication rows, so half-written edits cannot leak out.

### Building a site version

One `Publisher` Durable Object per site builds site versions one at a time. Every change to what is published (publish, unpublish, schedule, Make live, and changes to menus and settings) is recorded in the same D1 transaction as a numbered site\_ops row holding the complete change, which never changes afterwards. Only the Publisher writes what visitors get, meaning each entry’s published publication and the published menus, settings and redirects, which are kept apart from the admin’s own copies. It applies operations strictly in number order, moving an applied\_seq watermark in the same batch as each one, and an operation whose number is not the next one does nothing, so applying one twice is harmless. Only one runner works at a time: the Publisher holds a single phase record (idle, building, switching or cleaning) with a runner id and a lease, changes it in one storage transaction, and re-checks the runner id after every call to R2 or D1, so a runner whose lease has passed stops before it writes anything. Clean-up records each deletion in the Publisher’s storage before sending it, and no build may start or take over while a sent deletion is unresolved. A deletion ends in one of two recorded states: done, when R2 answers that very request, or retired. If a deletion times out, fails or is retried, or the Publisher restarts and finds a deletion sent with no recorded answer, the object name is retired for good, whatever a later check shows. Either state releases the build gate; a page with that content is written under a new key generation instead, so no late deletion can ever hit a live object.

1. The Queue hands it the job, and the message is acknowledged once the Publisher has recorded the job as its own. Jobs waiting together are built as one site version, so five quick publishes make one. The D1 row is the record, not the message: every 5 minutes the Cron Trigger re-sends jobs still waiting after 2 minutes and jobs whose build lease has run out, so a lost send, a crash or an expired message loses nothing. Each operation (publish, unpublish, rebuild, Make live) has its own idempotency key.
2. Before rendering anything it reads the publication state in one D1 read batch, which runs as a single transaction, along with the applied\_seq watermark, and writes that to R2 as the build input file: every public path with the publication it shows, plus the published settings, menus, terms, redirects and theme asset hashes. Every batch, and any restart, reads only that file, so one site version never mixes two moments.
3. It works out which paths change by comparing the new build input with the live one against each page’s recorded dependencies (table below), renders them, and uploads each page whose hash is new. Only objects new to this site version are checked later; the rest were checked when an earlier site version first used them.
4. It writes the new site version’s list: the previous list plus changes, minus removed paths, with the redirects copied in.
5. It checks that every object new to this site version exists, then replaces `site/live.json` with a conditional write that only succeeds if the live site version is still the one it started from.
6. The pointer holds a generation number, the site version and an activation id, and the switch is an R2 write conditioned on the old pointer’s ETag. R2 returns nothing rather than throwing when that condition fails; the build is then redone against the new live site version. The Publisher records the activation in its own storage, then marks the jobs and site version in D1. If a step fails before the switch, the live site is untouched; if D1 fails after it, the Publisher brings D1 in line with the pointer on its next run. A job retries 3 times, then shows on the Dashboard as failed, with the error. The very first pointer is written once by the installer. Activating any site version, an old one included, always takes a new generation number.

A full rebuild (theme, menu or site settings) follows the same steps in batches, saving progress after each batch, and goes live only when every page is done. Batch size comes from measurements against the Workers Paid limits: 30 seconds of CPU by default for requests, Queue consumers and Durable Objects, 10,000 subrequests and 1,000 D1 queries per invocation. Each site version’s list is a small index pointing at route files of at most 2,000 paths: one per section (large sections split further), one shared file for the home page, tag pages, top-level pages, generated files and the 404 page, and one redirect file holding the old addresses entries keep. A publish copies only the files it changes, comparing inputs one route file at a time in batches, and the Worker caches at most 8 MB of them in memory.

### What each change re-renders

Every rendered page records what it read: entries, terms, menus and settings, and every collection it listed (a section, a tag, the home list, all published entries, one page of results), even when the collection was empty. Publishing a new entry therefore re-renders every list it now belongs to. A change re-renders every page that read something the change touched, and paths are added or removed by comparing the old and new build inputs. The table shows the usual result.

| Change | Paths that change in the new site version |
| --- | --- |
| Publish or update a post | Its page, the home page if listed there, its section list, its tag pages, feed, sitemap, `llms.txt`, `llms-full.txt` |
| Change a post’s URL | As above, plus a 301 from the old path |
| Change a post’s tags | Pages for the old and the new tags |
| Change a post’s section | The old and new section lists, plus a 301 from the old path |
| Unpublish | Its page is removed and it drops out of every list, the feed and the sitemap |
| Publish or update a page | Its page, its child pages if its path changes, menus it appears in, sitemap, `llms` files |
| Publish or update a project | Its page, the projects list, the home page if listed there, sitemap, `llms` files |
| Theme, menu or site settings | Every path |

A new install has no site version until its first build. The first visit to the public site records one build of the site as it stands, under a fixed key so later visits add nothing, and answers 503 with a page that says the site is being set up and reloads after 5 seconds. From then on a visitor gets the theme's own home page, which says there are no posts yet, and the theme's own 404 page.

### Scheduling and undo

- **Scheduled posts.** Scheduling a post creates its unchangeable publication at once and holds it in scheduled\_publication\_id, so later edits change only the working copy. Each schedule carries a revision number. Editing, cancelling or moving the schedule replaces or clears that publication and raises the revision. The due-publish operation is created in one transaction only if the scheduled publication, revision and due time still match. Cancelling or moving a schedule is itself a numbered site\_ops operation, so the Publisher sees the two in one order: if the cancellation comes first, the due-publish finds a newer revision and does nothing, and since published state only changes by applying operations, the post never reaches any site version; if the due-publish comes first, the post is already on its way and the cancel answers that it has been published and offers Unpublish; a Make live leaves future schedules in place and lists them. The Cron Trigger publishes entries whose `scheduled_for` is at or before now, keyed by entry and publication so a repeated run does nothing twice. The Cron Trigger only dispatches: indexed queries for due schedules and stale jobs, each capped at 20 rows, become Queue messages. Rendering and clean-up run in the Publisher, clean-up on its own alarm in small batches. Schedules are checked every 5 minutes and a post goes live a minute or two after the check that finds it. Each message costs 3 Queue operations, well inside the 1 million a month the plan includes.
- **Undo.** The last 20 site versions, and any from the last 30 days, are kept with their pages, except those that still hold erased comments. Make live refuses a site version with its own page at `/privacy` while the privacy policy is on. Clean-up is mark and sweep in the Publisher, paused while a build or switch runs: objects used by the live, kept or in-progress site versions are marked, and an object is deleted only after 30 days unmarked. Just before each deletion the object is checked again against the current live, kept and in-progress lists. A publication is deleted, with its media references, only when nothing refers to it: no kept or in-progress site version, no entry’s published or scheduled pointer, no waiting job and no operation not yet applied. Settings lists them; Make live is an owner-only operation that needs a sign-in within 10 minutes, checked on the server. It takes its place in site\_ops like any change and acts as a barrier: jobs numbered before it are marked superseded. It then sets every entry to what that site version showed from its build input (its publication, or none for entries that were not on the site), restores the menus, settings and redirects stored there except the choices about visitors’ data (analytics, spam checks, translation and Settings › Privacy, which stay as they are now), and leaves drafts, draft paths and future schedules alone. These writes touch only the published state; the admin’s copies and every accepted change keep their own site\_ops rows, so a change numbered after the Make live is applied on top of it in order, and nothing newer is lost. It shows everywhere within about 30 seconds, by rewriting `site/live.json`.

## Admin at /ctrl

The admin follows the mockups: a 56 px icon rail that opens to 248 px, each item with a one-line description, over the page on hover or keyboard focus, grouped white panels on a light grey ground, IBM Plex Sans for the interface and Charter for the writing column in the editor, black primary buttons and one orange accent. Plex Sans is served from the Worker’s own assets in two weights, so the admin never calls a font service. The rail and the sign-in screen show the site’s own icon and name, with a Visit site link, not the Kaku name. Settings has seven tabs (General, Reading, SEO, Email and forms, Privacy, Site versions, Security), each one page of grouped panels, with no second sidebar. A + button at the top of the rail opens a menu to start a post, project, note or page, or upload media, with a one-letter key for each. The rail lists Dashboard, Posts, Projects, Notes, Pages, Media and Messages, then Appearance, Integrations, Tools, Settings and Users. Tools, as in WordPress, holds Import, which brings posts, pages, tags and images from WordPress, Ghost, Tumblr, Medium, Substack and Blogger, and Export. Integrations, a rail item of its own, switches built-in connectors on and off: support links (Buy Me a Coffee, Ko-fi, PayPal.me, Stripe Payment Links, Razorpay Payment Pages) that add a Support button block to the editor and never touch card data, Cloudflare Web Analytics, a newsletter signup, AI models, and spam protection (an AI spam check and Akismet). Cloudflare usage takes the account ID and a read-only API token with Account Analytics: Read, checked with Cloudflare before it is saved. With it the dashboard shows visits, top pages and where visits come from, read from Web Analytics for the site’s host, and what the whole account used since the 1st (UTC, as Cloudflare bills) against what Workers Paid includes, with a cost worked out from Cloudflare’s published prices and the month’s expected total at the pace so far. Usage covers the whole account because the plan’s allowances are shared by every Worker on it. Answers are cached for five minutes. Keys an integration needs are pasted in the admin and stored in D1 sealed with AES-256-GCM under a key derived from the HASH_SECRET Worker secret, with the integration's name bound in; a Worker cannot write its own secrets, and a copy of the database alone reveals no key. The API never returns a stored key. Rotating HASH_SECRET makes stored keys unreadable, so each one is entered again after a rotation.

| Menu item | What it holds | First version |
| --- | --- | --- |
| Dashboard | Counts for 7 days, 30 days or 12 months with their trend; for owners with Integrations › Cloudflare usage set up, visits from Cloudflare Web Analytics and the Cloudflare account’s usage this month with an estimated cost; what was published each month by kind, the content on the site, SEO health with a score kept month to month, what is scheduled, messages and comments, site health, who did what, and drafts to finish; when an update of the public site failed, what failed and Retry | Yes |
| Posts | List with status tabs, search and category filter; opens the editor | Yes |
| Notes | Quick thoughts, quotes and code snippets: a write-and-publish box above the list, with status filters and search | Yes |
| Pages | About, legal and other standalone pages; same editor | Yes |
| Media | Library by folder, alt text, where each file is used | Yes |
| Projects | The owner’s work: name, one line, links, icon, group, status, order, year, kind, client, role, tags and photos | Yes |
| Messages | Contact-form inbox with spam held apart | Yes |
| Appearance | Theme picker, menus, home page blocks | Yes |
| Settings | General, Reading, SEO, Email and forms, Privacy, Security | Yes |
| Users | People, roles, passkeys, sign-in history | Yes |
| Log out | Ends the session on the server | Yes |

Admin responses send `Cache-Control: no-store` and `X-Robots-Tag: noindex`, and the admin path can be changed in Settings.

## Editor and content format

Writing works like Medium: one centred column, the text shown as it reads on the site, and every setting kept in a separate Publish step. What a writer sees is what is kept: no typed character turns into formatting, and there is no markup to learn.

- **Editor.** ProseMirror. Selecting text shows a bubble with bold, italic, link, two heading sizes and quote. A `+` on an empty line inserts an image from Media, an upload, an embed, a code block or a divider. A code block can name its language (22 of them, from Shell and C to TypeScript and YAML) from a menu on the block's top edge, shown while the cursor is in that block (EditorCodeLanguage mockup); pasted or imported code keeps the language its `language-…` or `lang-…` class names. The editor colours code as it is typed with the same highlighter and colours as the site, loading the highlighter only once a block names a language. When a site version is built, Kaku colours each code block that names a language with highlight.js (up to 4,000 characters a block and 16,000 a post; code past either stays in one colour, because some grammars slow down sharply on hostile input), and every bundled theme colours the result with a shared `code.css` whose `--code-*` variables a theme can set. Every image has a caption field under it. The cells of a pasted table are edited in place; Tab moves between them and adds a row after the last one. Straight quotes become curly ones while typing, a web address becomes a link, and a video address on a line of its own becomes the video. ⌘⇧8 makes a bulleted list and ⌘⇧7 a numbered one.
- **Photo posts.** A post's Format is Standard or Photo. Kaku picks Photo when a post has only photos and no text, with a hint saying so, and the author can change it. A photo post hides its cover, shows its photos large in the frame chosen in Appearance › Style › Photos, opens them in the full-screen view, and lists show it as a picture with no excerpt. The excerpt is still kept for feeds and link previews.
- **Notes.** A note is a fourth kind of entry beside posts, pages and projects: a quick thought, a quote or a snippet. It has no title and holds at most 500 characters, counted by the editor and enforced by the server, with every character counting, code included, and each break between blocks counting as one. It can hold bold, italic, links, one quote with an optional source line, and a code snippet that themes show with a Copy button (hidden without scripts, the code stays selectable). No photos, videos, galleries, embeds, tables or headings. Notes are written in the Notes screen's quick box, with Publish now, Save draft and Set a date; the counter turns amber at 20 characters left, and over the limit both buttons are off. Editing a note uses the same box; pinning is in the note's edit view. A note lives at `/notes/<short id>`, the notes list at `/notes`. Notes take tags, comments (by the site's comment settings), are in the feeds and the search, can be pinned, and have older and newer links. A pinned note leads the home page's Notes block.
- **Projects.** A project keeps its card fields (name, one line, icon, group, status, links, order) and gains optional Year, Kind (free text, suggesting kinds used before), Client and Role, tags, and a photo gallery with the same layouts as the gallery block. Group arranges the Projects list; Kind describes the work. Project pages show the details as a facts row, then the gallery, the text, the links and the tags. Client and Role show only on the project's own page.
- **Saving.** Autosave two seconds after typing stops; the last 50 revisions of each entry are kept and can be restored.
- **Publish step.** Cover image and its caption, preview title and description (falling back to the title and the excerpt), the excerpt itself, tags (up to 5), URL, SEO title and description with counters, a search preview, Format (Standard or Photo), pin to the top of its section, share buttons, and the publish time: Publish now, or Set a date in the site's time zone. A future date schedules the post. A past date publishes it now with that date, like WordPress: it takes its place among the posts from that date in lists and feeds. A post published for the first time with a past date counts as updated on that same date, so it shows no "Updated" line and its dateModified, feed and sitemap dates match the post date until a later edit. A published post's date can be changed later; its address stays the same. Pages show the menu place and page width instead of tags. Pages have no parent: each page has its own address, such as /now, and showing one page under another is done in the header menu.
- **Write with AI.** When an AI model is set up, the editor shows a floating Write with AI button; with no AI model set up, the button is not shown at all. It opens a drawer half the screen wide with a chat: the author asks for a draft, a title or an excerpt, and each reply has Use this, which inserts it at the cursor, and, for a short reply, Use as excerpt or Use as title. Nothing goes into the post until the author picks it. Replies follow the same writing rules as translations: the author’s plain voice, no em dashes, no flourishes, no verse or rhyme, no emoji. The chat is not saved.
- **Format.** The editor’s own document, stored as JSON. One schema (`src/content/body.ts`) lists every block and mark; the editor writes it, the server refuses a save that does not fit it, and the site draws it. Embeds hold a YouTube or Vimeo address and nothing else. HTML never reaches the database. Pasted text keeps the formatting the schema has; plain text is pasted as it is.
- **Rendering.** The Worker turns each block of the document into HTML, with every text and attribute escaped and every address checked, before the theme template wraps the result.
- **Two people editing.** Each save carries the entry’s version number. The save, its revision snapshot, tag changes and audit row go in one D1 batch, which runs as a transaction; its first statement updates the entry only if the version still matches and stamps it with a new random save id, and every later statement in the batch runs only where the entry carries that save id. A stale save therefore changes no row at all, and the editor offers to compare. Publish, schedule and restore use the same check.

## Data model

Posts, notes, pages and projects share one `entries` table, told apart by `type`; fields that only one type needs sit in `fields_json`. Times are UTC ISO strings; ids are random 16-byte values in hex.

| Table | Key columns | Notes |
| --- | --- | --- |
| `entries` | id, type (post, note, page, project), public\_path, section, slug, status (draft, scheduled, published), working copy (title, subtitle, body\_md, excerpt, cover\_media\_id, seo\_title, seo\_description, fields\_json), menu\_order, pinned, published\_publication\_id, scheduled\_publication\_id, scheduled\_for, version, save\_id, created\_by, updated\_at, updated\_by | Pages are flat; nesting lives only in the header menu |
| `path_claims` | path\_owners: path, match (exact, prefix), owner kind (entry, redirect, generated, system), owner id. path\_holds: path, holder kind (working copy, publication, kept site version, scheduled publication), holder id | Paths go through one function first (lowercase, NFC, decoded once, single slashes, no trailing slash). Each path has one owner, set in the same transaction as the change, and conflicts are refused there: a page and a redirect cannot share a path. An entry owns both its current path and the redirects its own URL changes leave behind, so moving a post from one path to another keeps the old path with the same owner, now answering as a redirect. Giving a path to a different entry is an explicit transfer recorded as an operation; a Make live into a version from before a transfer is refused for that path, with a message. Several holds on one path by the same owner are normal. A path is freed only when its last hold goes; holds go when publications and site versions are pruned, so the tables stay bounded. A Make live checks owners against its build input and leaves draft paths alone. System paths are always owned |
| `entry_publications` | id, entry\_id, the full published copy (title, body, tags, URL, cover, SEO, fields), published\_by, published\_at | Never changed; site versions are built only from these. Pruned once no kept site version uses them and they are not current |
| `entry_revisions` | id, entry\_id, full working-copy snapshot, saved\_by, saved\_at | Last 50 per entry |
| `site_versions` | id, generation, list\_key, build\_input\_key, status (building, live, replaced, failed), started\_at, live\_at, error | Last 20 and any from 30 days kept |
| `publish_jobs` | id, op\_seq (from site\_ops), idempotency\_key, kind (publish, unpublish, rebuild, schedule, make\_live), entry\_id, publication\_id, site\_version\_id, status (waiting, building, done, failed), lease\_until, attempts, error, created\_at | The Cron Trigger re-sends waiting and abandoned jobs |
| `terms`, `entry_terms` | id, kind (category, tag), slug, name; entry\_id, term\_id | Up to 5 tags per post, note or project; posts, notes and projects share one tag list and pages have none |
| `media` | id, r2\_key, filename, mime, bytes, width, height, alt, sha256, uploaded\_by, uploaded\_at, trashed\_at | Trash kept 30 days |
| `media_refs` | media\_id, ref\_kind (working, publication, revision, site\_version, menu, setting), ref\_id | Drives “Used in” and safe delete |
| `menus` | location, items\_json | Header and footer menus |
| `redirects` | from\_path, match (exact, prefix), to\_url, code (301, 302), hits | Copied into each site version’s list |
| `settings` | key, value\_json | Site title, tagline, SEO switches, theme |
| `users` | id, email, name, role (owner, editor, author), created\_at, disabled\_at | Invite only |
| `invites` | id, email, role, token\_hash, delivery\_status, expires\_at, used\_at, invited\_by | 24 hours, single use |
| `passkeys` | id, user\_id, credential\_id, public\_key, sign\_count, transports, label, created\_at, last\_used\_at | Several per user |
| `auth_challenges` | id, purpose (register, sign\_in), session\_id, challenge, expires\_at, used\_at | 5 minutes, single use |
| `sign_in_codes` | id, email\_hash, code\_hash, expires\_at, attempts, used\_at | 10 minutes, 5 tries, single use |
| `sessions` | token\_hash, user\_id, created\_at, last\_seen\_at, expires\_at, user\_agent, sign\_in\_id | Token stored only as a hash |
| `messages` | id, name, email, body, body\_translated, language, spam\_score, status (new, read, spam, archived), created\_at, ip\_hash | From the contact form. Spam and ip\_hash are erased after 30 days |
| `audit_log` | id, user\_id, action, target, outcome (done, refused, failed), ip\_prefix, user\_agent, at | Kept one year |

What each role may do, checked on the server for every request:

| Action | Owner | Editor | Author |
| --- | --- | --- | --- |
| Write, publish and schedule their own posts | Yes | Yes | Yes |
| Edit or publish other people’s entries | Yes | Yes | No |
| Pages and projects | Yes | Yes | No |
| Upload media | Yes | Yes | Yes |
| Delete media | Yes | Yes | Their own uploads |
| Menus, theme | Yes | Yes | No |
| Settings, users, invites, export, earlier site versions | Yes | No | No |

Each API action accepts only the fields that role may set, so an author cannot pin a post or change its author. Editing someone’s entry never changes `created_by`. The last owner cannot be removed, demoted or disabled.

## Media storage

Each site has its own R2 bucket, and inside it each kind of file has its own prefix, so nothing from one site or one purpose mixes with another. A file’s key is fixed at upload and never changes, even if the post’s slug does.

| Prefix | Holds | Example |
| --- | --- | --- |
| `media/<section>/<entry-slug>/` | Images uploaded into a post or page | `media/posts/notes-on-slow-mornings/cover.jpg` |
| `media/projects/` | Project icons | `media/projects/faircrq.png` |
| `media/home/` | Home page images | `media/home/hero.jpg` |
| `media/library/` | Uploads made in Media, not tied to an entry | `media/library/2026-12/flags.jpg` |
| `site/objects/` | Rendered pages and files, named by their content hash | `site/objects/9f2c…e1.html` |
| `site/versions/` | Each site version’s list of paths | `site/versions/2026-12-21-0007.json` |
| `site/live.json` | Which site version visitors see | One small file |

- **Sizes.** The browser makes 2000, 1200 and 600 px wide WebP copies before upload, so no paid image service is needed, and themes use `srcset`. The server does not rely on them: it reads each image’s size from its header, and if the copies are missing the original is served.
- **Limits on the server.** 10 MB a file, counted while the upload streams in. Images up to 8000 by 8000 px, read from the file header. GIFs and animated WebP are read frame by frame with a hard stop: at most 300 frames and 100 million pixels in all. JPEG, PNG, WebP, GIF, AVIF and PDF only. SVG is refused because it can carry script.
- **Type and key.** The server decides the type from the file’s first bytes and stores its own Content-Type, never the browser’s; the server also picks the key. Every file is served with `nosniff`.
- **PDFs.** Served as downloads (`Content-Disposition: attachment`) under `Content-Security-Policy: sandbox`, so a PDF never runs as part of the site. That protects the site, not the reader: a PDF still opens in the visitor’s own PDF app.
- **Half-finished uploads.** The file goes to R2 first, then its D1 row; if the row fails the file is deleted. A daily job removes any R2 file older than a day that has no row.
- **Picking a file.** A cover, a project icon, the site icon and the share image must each be a file in Media that is not in the trash. The server checks a cover on every save; it checks the other three only when they change, as it does for profile photos, so a file trashed later never blocks saving the rest. The check holds inside the save itself, so a file trashed a moment before refuses the save. Restoring a revision whose cover or icon has since left Media keeps the entry's current one.
- **Serving.** `/media/<key>` streams from R2 with a one-year immutable cache header; a replaced image gets a new key. A copy that a browser or proxy cached before the file was trashed stays in that cache; Kaku cannot recall it.
- **Deleting.** A file is in use while any working copy, published copy, profile photo or the site icon or share image refers to it (`media_refs`, and the settings for the last two). A kept revision does not hold a file, as in WordPress: restoring a revision whose cover or icon has since left Media keeps the current one. Deleting an unused file moves it to a trash kept for 30 days; it is removed for good only if it is still unused and has been in the trash for the full 30 days at that moment, so a file restored, or restored and trashed again, while the purge runs stays. A link to a file already in the trash does not count as a use; restoring the file counts every working copy and published copy that links to it again. Only a file in the library and not in the trash is served; a stored object with no library row is not, and a daily sweep removes such objects, carrying on where the last sweep stopped.

## Sign-in and security

There are no passwords. People sign in with a passkey, or, until they add one, with a six-digit code sent to an invited address, and only an owner can invite.

- **Passkeys.** WebAuthn with the admin hostname as the relying party, fixed at install before any passkey is registered; only that origin is accepted, and user verification is required. Each challenge is stored in `auth_challenges` with its purpose (register or sign in), the session it belongs to and a 5-minute expiry, and is used once.
- **Emailed codes.** Turnstile is checked on the server with the secret key, the hostname and the action. Codes are 6 digits, stored hashed, last 10 minutes and work once. Wrong tries are counted in the same statement that checks them, so parallel guesses cannot get past 5.
- **No hints about who is invited.** Every address gets the same answer. Both paths do the same work, a lookup and a stored code (a code for an unknown address is never sent), and the email goes through a queue, so the answer never waits on mail. Limits count per IP and per address, the same for every address, so a refusal says nothing about who is invited. Response times for known and unknown addresses are measured before release; the design does not claim they are identical.
- **Codes stop with the first passkey.** Once a person has a passkey, emailed codes no longer sign them in, so access to their mailbox alone is not enough. Editors and authors may stay on codes; owners may not. Adding the first passkey ends the person’s other sessions, which a code may have opened, cancels the open invites sent from their other emailed-code sign-ins, and moves the session that added it to a new token. Turning emailed codes for owners off ends the sessions codes opened for people who have a passkey, apart from the one saving the change, and cancels any email change those people have not confirmed and the open invites sent from those sessions. Passkeys added in such a session stay. Making someone an owner needs them to have a passkey while emailed codes for owners are off.
- **Passkeys for everyone.** An owner can turn on “Everyone must use a passkey” under Users or Settings › Security, once they have a passkey themselves. A person without one, signed in or not, then sees only the step that adds it: every other admin request is refused until they do. An emailed code still signs them in, owners included, but reaches only that step. Emailed codes for owners are off while the rule is on, and the 7 days below do not apply. During maintenance the step still works, so an owner held at it can go on to turn maintenance off.
- **Owners.** Owners must add a passkey within 7 days of their first sign-in. After that an emailed code still signs in an owner without one, but reaches only the step that adds it. Until they add one, access to their mailbox is enough to add a passkey in their place, and they get an email when that happens. Emailed codes for owners, in Settings, lets owners who have a passkey use codes too.
- **Recovery.** An editor or author who loses every passkey asks an owner to remove them under Users; that ends their sessions, and they then sign in with an emailed code and must add a new passkey. Owners, whose emailed codes are off, recover only with the reset command: `npx kaku reset-owner`, run by someone with access to the Cloudflare account, prints a one-time invite. Opening it removes the account’s old passkeys, ends its sessions and cancels the open invites it sent.
- **Email delivery.** Kaku sends mail with Cloudflare Email Sending (the send\_email binding) from the site’s own onboarded domain. On Workers Paid it reaches any address, with 3,000 emails a month included, so invites, sign-in codes and notices go straight out. A send that fails or bounces shows in Users with a Resend button.
- **Sessions.** A 32-byte random token in a `__Host-hp_session` cookie (`Path=/`, no `Domain`, HttpOnly, Secure, SameSite=Strict), stored only as a SHA-256 hash; 7 days idle or 30 days in all. Every request re-reads the user’s current role and whether they are disabled.
- **Logging out.** Log out ends this session. Log out everywhere, under Users, ends all of a person’s sessions, and so does disabling them or changing their role. Signing out another session under Your account also cancels an email change the person has not confirmed; so does Sign out everywhere else, which works when no other session is open too and moves this session to a new token. Logging out leaves invites alone: each open invite has its own row in Users, with Cancel. Invites an owner sent are cancelled when that owner is disabled, stops being an owner or is reset with the reset command.
- **Recent sign-in.** Adding a passkey, inviting, changing roles, exporting the site and making an older site version live need a sign-in within the last 10 minutes.
- **Requests that change data.** Must be POST, PUT or DELETE, with an `Origin` header matching the site, on top of the SameSite cookie.
- **Rate limits.** The `Limiter` Durable Object counts per IP and per email: 3 sign-in codes per address and 3 per IP whatever the address, then none for 30 minutes; 20 tries an hour per IP at codes, invite links and email changes together, 300 passkey sign-in requests an hour per IP, 3 contact messages in 10 minutes, 60 uploads an hour. An address stops taking codes after 100 wrong guesses at live codes in 30 days; a try with no live code does not count against it, so posting codes nobody asked for does not lock an address out. Someone who passes Turnstile can still ask for codes for an address and guess at them; passkey sign-in is not affected. While an address is blocked, Users shows it to owners, and “Allow codes again” on the person’s page starts the count afresh, ends any pause on asking for codes, emails the person and adds a row to the audit log. Every code request counts before the bot check is asked, 60 in 10 minutes per IP. One made while the check cannot be reached is not a failed check. The public forms count every try, as their limit comes before the bot check.
- **Headers on the site.** `default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com https://www.youtube-nocookie.com https://player.vimeo.com; img-src 'self' data:; style-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`. Turnstile’s host is there only on pages with a form, and the hosts of Cloudflare Web Analytics and Google Analytics are added only while each is on; Google’s are the ones it lists for use without advertising features. The headers also carry HSTS, `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`. The editor and themes write no inline styles, which is checked against real editor and theme output before release. The admin uses the same policy without the video frames, with blob: added to img-src for upload previews and `'self'` added to frame-src for the theme preview, plus `no-store`. The theme preview's pages carry the site's policy with `frame-ancestors 'self'`, so only the admin can show them in its frame, and the admin frames them sandboxed, without scripts.
- **Escaping.** Themes build HTML through one helper that escapes every value for where it lands: text, attribute or URL. Links and redirect targets may only be `https`, `http`, `mailto` or paths on the site. JSON-LD is built with `JSON.stringify` with `<` escaped. Entry text is drawn block by block from its document, with the same escaping and address checks.
- **Audit log.** Records who, what, the target, the outcome (done, refused or failed), the IP prefix, the approximate city and country Cloudflare gives for it, and the browser, failed sign-ins and refused permissions included, and keeps it for a year. Comment moderation and replies, and changes to contact messages, are recorded by id, never with the text; opening a message is not recorded. What the spam checks decide on their own is recorded the same way, with no person. Code requests and failed sign-ins name the account, or a keyed hash of an address that has none. A settings save lists the fields it changed, with the new value of a switch. Sign-in history shows the last 40 sign-ins and the last 10 refused tries, so refused ones cannot push the others out. Rows cannot be changed, so Erase a person’s data leaves the keyed hash of their address in the log until the row expires after a year. Refused permissions, requests refused until someone adds a passkey, and sign-in tries over the limit, are recorded at most 20 times an hour per person or network, so they cannot fill the log. The Cron Trigger deletes used or expired codes and challenges after a day and ended sessions after 30 days.
- **Secrets.** The Turnstile secret key, kept as a Worker secret. Workers AI uses a binding, not a key.

## Privacy policy and cookie notice

Settings › Privacy has a switch for each, and both are off on a new install: what a site shows is its owner's decision.

- **Privacy policy.** A page at `/privacy`, drawn by the theme's page template and linked from the footer. Kaku writes it from what is switched on: comments, the contact form, the newsletter signup, Google Analytics, Cloudflare Web Analytics, Akismet, the AI spam check, translation and the cookie notice each add their part while on and lose it when off. It names the company that runs the AI model in use, such as OpenAI, or only “the site’s AI model” for a custom server, and the note under each form does the same. It says how long comments, messages, spam, the scrambled IP address, sign-in attempts and backups are kept, from the same limits the daily clean-up uses. The owner's own text goes at the end. Under “What the policy covers” the tab has a switch for each of those services. A switch turns the service itself on or off on the whole site, through the same setting as its own page, and the policy follows. Switching on a service that still needs a key, an ID or an AI model opens its setup page instead. Google Analytics and Cloudflare Web Analytics have no paused state, so switching either off removes its ID or token. Videos have no switch, so the policy reads the published pages: it names YouTube or Vimeo while a page embeds one. “Last updated” moves only when a setting the policy depends on changes, or when the video services in use change. While the policy is on, no entry or section can take `/privacy`, and the policy cannot be turned on while something else has that address.
- **Cookie notice.** A small card with Decline and Accept, given equal weight. It starts hidden and a script shows it to a browser that holds no answer; the answer stays in that browser's `localStorage`, so each visitor is asked once. The policy page has a button to change it.
- **Google Analytics.** Integrations › Google Analytics takes a measurement ID. With the notice on, a page loads Google Analytics only after Accept; with it off, it loads for everyone. Changing Accept to Decline removes Google's cookies and reloads the page without it. Its advertising features are off. The draft preview loads no analytics and shows no notice.

## SEO and discovery

Everything search engines and AI answer engines read is generated on publish, so it is never out of date.

- Per entry: title tag, meta description, canonical URL, Open Graph and Twitter card tags, cover as share image.
- Site wide: `sitemap.xml` with images, `robots.txt`, an Atom feed, `llms.txt`, `llms-full.txt` and `/.well-known/security.txt`.
- Structured data: `Person` (with the owner’s social profiles as `sameAs`) and `WebSite` on the home page, `BlogPosting` with author, `datePublished` and `dateModified` on posts, `BreadcrumbList` on sections.

  AI answers (GEO and AEO), in Settings › SEO: two `robots.txt` switches, one for answer engines that cite their sources (OAI-SearchBot, Claude-SearchBot, PerplexityBot; on by default) and one for training crawlers (GPTBot, ClaudeBot, Google-Extended, CCBot; off by default). `llms.txt` opens with an owner-written site summary of up to 300 characters and lists every entry with its address and excerpt; `llms-full.txt` holds the full text of posts and pages. Every post and page opens with its excerpt as a short answer, keeps its headings in order, and names its author and last update, in the text and in its structured data. All of it is rebuilt on every publish, so answer engines never read a stale copy.
- Addresses: posts, projects and pages share one flat address space at the top of the site. A post or a project lives at `/<slug>`, a page at `/<page-name>` and a note at `/notes/<short id>`, so no two entries may share a name; Kaku refuses a slug already held by another entry, a section list (such as `/blog`) or a reserved path, and suggests the next free one. A post’s section only decides which list shows it, so moving a post to another section keeps its address. A trailing slash is redirected to the address without one. When an entry’s address changes, its old address keeps working as a 301 redirect to the new one, owned by that entry. Settings › Reading › Redirects lists the redirects owners add by hand and those an import brings, with the same address checks; making an earlier site version live keeps them. Paths are compared after normalizing (no trailing slash, decoded once), and an old address that would loop or point at a reserved path (`/ctrl`, `/media`, generated files) is dropped. Settings › Security holds the admin address, whether owners may sign in with emailed codes, and an email to each owner when their account signs in on a new device or browser, with the time and where it came from.
- A noindex switch for staging copies of a site.
- Search Console and Bing verification codes as settings.

## Themes

A theme is a folder of templates, stylesheets, fonts, pictures and optional small scripts, described below. It is never code that Kaku runs. The themes that ship with Kaku and the themes an owner uploads use the same format and are read by the same code. Appearance picks a theme and sets its few options; a theme change triggers a full rebuild.

Kaku ships 37 themes, each with one or more categories (Minimal, Editorial, Magazine, Fashion, Portfolio, Photography, Travel, Tech, Art and comic) that Appearance filters by. Their screens are in [design/themes/](design/themes/README.md). The five below set the pattern for the rest.

- **Minimal**: light, dark, or follow the visitor’s setting, which is its default. Text-first: posts grouped by year as a date and a title, a serif reading column, posts-first home page.
- **Night**: dark only. A magazine: tall photo cards with the headline over the photo, serif headlines, a list of recent stories with thumbnails.
- **Iki**: light only. Editorial and photo-led: a centred masthead, Bodoni headlines, drop caps, large pull quotes, and story lists where photo and text swap sides.
- **Ma**: light only. A portfolio: the header menu on the left, wide-spaced capital headings, offset photo grids and a projects-first home page. Photos fade in as they scroll into view, except when the visitor has reduced motion on.
- **Satori**: dark only. Typewriter type with a serif for large titles, a gold accent, lowercase labels ending in an underscore, and the home page's sections as numbered columns.

Templates are read by Kaku's own template reader, which has no expressions and no way to call code, so a template, bundled or uploaded, can only place the data Kaku hands it. Templates never see the bindings. A theme’s public CSS, scripts and fonts are copied into R2 as content-named objects when a site version is built and listed in it, so an earlier site version keeps the exact files it was built with after the Worker is updated.

Each theme declares the colour modes it supports. Appearance shows a mode choice only when the active theme supports more than one; a dark-only theme just says so.

Sections are created by the owner in Settings › Reading (for example a blog at /blog and projects at /work); no section names are built in. "Your home page shows" in Reading has three choices, as in WordPress. Your latest posts makes the home page one section's list, newest first with pinned posts at the top, in that section's layout; its later pages are the section's own, such as /blog/page/2. A static page makes the home page one page written under Pages. Your own mix stacks blocks, top to bottom: intro text, the newest posts of a section, projects, the newest notes, or a page. The blocks are put in order by dragging a handle, or from the keyboard with Space and the arrow keys. Each block appears once: Intro and Notes once, Latest posts once per section, Projects once per project section and Page once per page, so Add block offers only what is not on the home page yet and turns off when everything is. The blocks stay saved while another choice is on. Settings saved before the choice existed read as A static page when the home page was one page block, and as Your own mix otherwise. A theme decides how each block looks and suggests a default order, which the owner can change; a theme switch keeps the home page choice. Every section also keeps its own full list page.

### What a theme is made of

Every theme is one folder with the same layout. The bundled themes live in the repository under `themes/<name>/` and are bundled into the Worker, so they cannot be changed from the admin. An uploaded theme lives in the site's R2 bucket under `themes/<theme>/<version>/`.

```
theme.json            name, version, author, categories, modes, accents, fonts, layouts, options
screenshot.png        1440 x 900, shown on the theme's card in Appearance
templates/
  base.html           the frame around every page: header, menu, footer
  home.html  post.html  page.html  project.html  list.html  tag.html
  author.html  search.html  not-found.html
  partials/           pieces the templates share, such as card.html
assets/
  *.css               stylesheets
  fonts/              WOFF2 files named in theme.json
  images/             PNG, JPEG, WebP or AVIF
  scripts/            optional small scripts
```

`base`, `home`, `post`, `list` and `not-found` are required. A missing template falls back the way WordPress's do: `project` and `page` to `post`; `tag`, `author` and `search` to `list`.

- **`theme.json`** is data the admin reads without running theme code. Appearance builds its choices from it, and shows nothing the active theme does not declare. It declares:
  - `modes` and `defaultMode`: the colour modes the theme draws and the one a new site starts with.
  - `accents`: the accent colours on offer; the first is the default.
  - `accentsOnDark`: a lighter tone for an accent that is too dark on the theme’s dark background. Optional.
  - `fonts`: the heading and body fonts on offer.
  - `layouts`: the list layouts, each with an id, a label and its options. An option is a named choice with a fixed set of values, for example `imageSide` on the alternating layout: alternate, left or right. The first layout is the default for a new section.
  - `imageShape`: the photo shape the layouts crop to, such as `3:2` or `3:4`.
  - `noImage`: what a list shows for an entry without a photo: `text-card` keeps a card with the title and excerpt, `hide-image` drops the photo area.
  - `menuDefault`: where the header menu starts on a new site: `top`, `left`, `right` or `off`.
  - `textCase`: `as-written` or `lower`. With `lower`, the theme sets labels and headings in lowercase through CSS; stored text is never changed.
  - `motion`: `none` or `fade-in`. Motion always stops when the visitor has reduced motion on.
  - `homeDefault`: the default home page blocks.
  - `socialLinks`: where the owner's social links go.
  - `version`, `author` and `categories`: shown on the theme's card and used by the category filter.
  - `options`: a short list of switches and choices the theme offers, such as the side a photo sits on, shown in Appearance › Style and read by templates as `{{options.<name>}}`.
- **Templates** are HTML with placeholders, read by Kaku's template reader: `{{entry.title}}` places a value escaped for HTML, `{{#if}}`, `{{#unless}}` and `{{#each}}` (with `@index`, `@first` and `@last`) choose and repeat, `{{> name}}` places a partial, and a fixed set of helpers formats values: `date`, `asset`, `first-letter` and `plural`. There are no expressions and no other helpers. Escaping cannot be switched off: only values Kaku itself marks as HTML, such as an entry's body, are placed as they are. A value with no match prints nothing. Templates are checked when a theme is uploaded or built, and a mistake is reported with its file and line. Every theme draws its own 404 page: the site’s name and header menu, a short message, a link to the home page and the footer menu. Each site version builds its 404 page with the theme it was built with. The data each template receives (site, menus, entry, list, section, author, comments and so on) is listed field by field in the theme reference that ships with the starter theme.
- **Parts Kaku draws** carry security or privacy rules, so a theme places and styles them but does not write their markup: `{{> kaku/comments}}`, `{{> kaku/contact-form}}`, `{{> kaku/newsletter}}`, `{{> kaku/share}}`, `{{> kaku/search-box}}`, `{{> kaku/cookie-notice}}`, `{{> kaku/pagination}}` and `{{> kaku/contents}}`. Each has stable class names for the stylesheet. Kaku also writes the document head: titles, SEO tags, feeds, structured data, analytics and the CSP.
- **CSS** reads Style settings as CSS variables (accent, fonts, text size, corner rounding, text alignment, photo frame), so changing one rewrites a small generated stylesheet rather than every page. A stylesheet loads only the theme's own files: `url()` and `@import` pointing outside the theme are refused.
- **Scripts** are optional files in `assets/scripts`, loaded with `defer`. Bundled themes use them for things such as the full-screen photo view. The public site and the admin share one origin, so a script in an uploaded theme could act for a signed-in owner: an uploaded theme's scripts are off when it is installed, its check lists every script, and the owner turns them on with a switch that says so plainly. Every theme works with its scripts off.
- **Shared core helpers** build what every theme needs the same way: head tags, structured data, feeds, pagination, menus and social links. A theme owns only its look and its layouts.

```json
{
  "name": "Minimal",
  "version": "1.0.0",
  "author": "Kaku",
  "categories": ["minimal"],
  "modes": ["light", "dark", "auto"],
  "defaultMode": "auto",
  "accents": ["#C2410C", "#1D4ED8", "#1F6B37", "#1D1D1F"],
  "fonts": { "heading": ["Charter", "IBM Plex Sans"], "body": ["Charter", "IBM Plex Serif"] },
  "layouts": [
    { "id": "year-list", "label": "List by year" },
    { "id": "cards", "label": "Cards", "options": { "columns": [2, 3] } },
    { "id": "masonry", "label": "Masonry" }
  ],
  "imageShape": "3:2",
  "noImage": "text-card",
  "menuDefault": "top",
  "textCase": "as-written",
  "motion": "none",
  "homeDefault": ["intro", "latest:blog", "projects:work"],
  "socialLinks": "footer"
}
```

| Theme | Modes (default) | Layouts (default first) | Menu | Image shape | Text case | Motion |
| --- | --- | --- | --- | --- | --- | --- |
| Minimal | light, dark, auto (auto) | list by year, cards, masonry | top | 3:2 | as written | none |
| Night | dark | photo cards, list with thumbnails | top | 3:2 | as written | none |
| Iki | light | alternating (photo side: alternate, left, right), photo grid | top | 3:4 | as written | none |
| Ma | light | offset grid, alternating, journal list | left | 4:5 | as written | fade-in |
| Satori | dark | numbered list, plain list | top | 3:2 | lower | none |

Menus work the same in every theme, so the owner always has the same choices: a header menu and a footer menu, each a list of links, and the header menu placed at the top, on the left, on the right, or off. Every theme must draw all four; on phones a side menu folds into a menu button. With the header menu off, the footer menu is the site’s navigation, still marked up as a navigation landmark, and Kaku warns if both menus are empty. Switching theme changes nothing about the menus. The header menu can hold one level of sub-items: in Appearance › Menus the owner drags an item right to put it under the item above, and left to take it back out (with the keyboard, the right and left arrows on its handle). A top menu shows sub-items in a drop-down, a side menu shows them indented, and the footer menu stays flat. Nesting changes only the menu, never a page’s address.

### Uploading a theme

Appearance › Themes lists uploaded themes under My themes. Its filter row reads All, My themes, a divider, then the categories of the bundled themes, whose counts cover bundled themes only.

- Only owners upload, and Kaku asks for a sign-in within the last 10 minutes first. Rolling back to an earlier version and deleting a theme ask for the same.
- The zip is at most 10 MB, holds at most 500 files, unpacks to at most 40 MB, and no file unpacks to more than 100 times its packed size.
- Allowed files are `.html`, `.css`, `.js`, `.json`, `.woff2`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif` and `.txt`. Anything else is refused, SVG included, since an SVG file can carry script. Absolute paths, paths that leave the folder, links and hidden files are refused.
- The check lists errors with file and line, and warnings such as scripts or a missing dark mode. If the check itself stops on an error in Kaku, the upload is refused with one problem saying the theme could not be checked, every check shows as not run, and nothing is stored. Install is offered only when there are no errors; installing adds the theme, and Use this theme switches to it.
- A zip whose `theme.json` names an uploaded theme is offered as a new version of it. Every version is kept until the owner deletes it, and each site version records the theme version it was built with, so making an older site version live brings back its theme too.
- A theme in use cannot be deleted. Appearance offers Download starter theme: Minimal in this format, with the theme reference.

### Appearance settings

Appearance has four tabs. **Themes** picks the theme. **Style** holds the colour mode (only the modes the theme declares; a one-mode theme shows “Dark only” or “Light only”), one accent colour from the theme’s set, heading and body fonts from those bundled with the theme, text size (small, medium, large) and rounded image corners. **Menus** holds the header menu, the footer menu, the footer text, the Built with Kaku credit and whether the owner’s social links show; items are reordered by dragging a handle or with Move up and Move down. **Layouts** sets, per section, the list layout from those the active theme declares, that layout's options (such as which side the photo sits on), items per page and which details show (covers, excerpts, dates; for projects, icons, one-line descriptions, status).

Each theme declares the layouts it supports. Switching theme maps each section to the nearest layout the new theme offers, by kind: photo layouts (cards, photo cards, photo grid, offset grid, masonry, alternating) map to the new theme's first photo layout, and text layouts (list by year, plain list, numbered list, journal list, list with thumbnails) to its first text layout. A theme with only one kind takes its default layout. Switching theme also sets the home page blocks out in the new theme's order (its `homeDefault`), on the site's own sections: the latest posts come from the post section the theme names or else the first one, projects likewise, a block with no section is left out, and pages the owner placed on the home page stay after them. Kaku lists those changes before the rebuild. Each theme card also has Preview (ThemePreview mockup): the site's own published pages drawn by that theme, with the settings a switch would save, full window under a bar with the themes to flip through (a dot marks the active one), a page picker (home, each section, the newest post and the published pages), a desktop or phone size, and Use <theme>, which puts the theme in the Appearance draft for Save changes. Links in the previewed pages stay in the preview, and nothing is saved until Save changes. Owners and editors can open it; it counts against the same hourly limit as the draft preview. The colour mode changes to the new theme's default when the old mode is not one it draws, and the menu placement the owner chose is kept. Settings › Reading holds the site-wide defaults: posts per page, reading time on posts, feed content and the home page blocks; a section’s Layouts value overrides the per-page default. A single item changes its look only in its Publish step: a post’s cover (full width, inline, none) and a page’s width (standard, wide, full). All of these are site settings, published like any other change.

### Owner profile and admin details

Settings › General keeps the owner’s social profiles: GitHub, Mastodon, LinkedIn, Instagram, Facebook, X (Twitter), Bluesky, Threads, Tumblr and YouTube. Each is a handle stored without the address part, which is added from a fixed table; Mastodon takes `@name@server`. Empty ones are left out. Themes show them where they place social links, and they go into the site’s Person structured data as `sameAs`. The public contact email shows on the contact page only if the owner fills it in; the contact form works without it.

Admin lists show 10, 25, 50 or 100 rows a page, with the page number in the address (`/ctrl/posts?page=3`), so Back, reload and shared links land on the same page. Changing a filter or search returns to page 1. Post and page lists are newest first: by publish date, by last edit for drafts, and by the set time for scheduled entries; projects follow their own manual order. Every admin screen loads behind a skeleton: grey shapes in the screen’s own layout, so nothing moves when the data arrives. It appears only when loading takes longer than 150 ms, shimmers unless the visitor has reduced motion on, and is hidden from screen readers, which hear one status line such as “Loading posts” instead. Each person picks Light, Dark or Automatic for the admin from the rail; the choice is stored on their user row and follows them across devices. Every person has a Your account screen for their name, passkeys and sessions, whatever their role. The newsletter signup uses Buttondown, configured with an API key kept as a Worker secret.

Settings › General sets the site language, used for the page’s `lang` attribute and the feeds; the site time zone, used for schedules and for every date shown on the site; and the date format themes use. Each entry has two optional fields for search and sharing, a preview title and a preview description. Left empty they fall back to the entry’s title and excerpt. They belong to the entry like any other field, so they are saved in its revisions and copied into each publication.

Motion in the admin is small and written in CSS, with no animation library. Switches stretch their knob while pressed and slide across with a slight spring. The sign-in card draws one orange beam around its edge on load, once. The editor header shows a save light: orange and gently pulsing while changes are not yet saved, green with “Saved” once they are. With reduced motion on, nothing stretches, slides or pulses, and the beam is not drawn.

## Install, open source and cost

Kaku installs into the owner’s Cloudflare account with one command: `install.sh` (macOS and Linux) or `install.ps1` (Windows) creates the D1 database, the R2 bucket and the Durable Object, applies the migrations, deploys the Worker and prints the `/ctrl` address with a one-time invite for the owner. A Deploy to Cloudflare button does the same from the browser.

- **Names.** Both ways ask for the Worker’s name. The installer names the database, bucket and queues after it; the button’s form asks for each. The Worker tells its queues apart by what a message carries, so any queue name works.
- **The button.** Cloudflare copies the repository, creates the database, bucket and queues, and runs `npm run deploy` in its own build. That build cannot ask anything, so it reads the form’s answers from `wrangler.jsonc`, stops with the name of any setting that is wrong, makes `HASH_SECRET` on the first run and never replaces it, and makes the owner’s account while the site has no people, from the owner email in the form. The owner opens the admin, types that address and signs in with an emailed code. The account is made only when a code can reach the owner: mail goes out from a domain with Email Sending on and the Turnstile secret is set. Otherwise, for example on workers.dev with `MAIL_DOMAIN` empty or while Email Sending is still off, the build log shows a one-time owner invite instead. Without a domain the site runs on its workers.dev address. Cloudflare cannot send email from workers.dev, so the `MAIL_DOMAIN` setting names a domain on the account with Email Sending turned on, and mail comes from `noreply@` that domain.
- **Licence.** Apache 2.0.
- **First owner.** The installer makes the owner’s account from the email address it asks for, and adds no account to a site that already has one. The owner signs in at the admin with an emailed code, then adds a passkey. When Email Sending cannot be turned on, the installer prints a one-time invite link that works for 24 hours instead. Running the installer again picks up where it stopped, because each step first checks whether its resource already exists.
- **Email.** The installer sets up the site’s domain for Email Sending without turning on inbound Email Routing, so existing MX records stay as they are. Kaku sends from `noreply@` the site’s own domain (for example `noreply@example.com`), worked out from the site address, so the installer does not ask for it.
- **Updates.** `npm run deploy` from a newer release applies its migrations before the new Worker goes live. Migrations only add tables and columns; a column is dropped only in a later release than the one that stopped using it. Downgrades are not supported.
- **Export.** Tools › Export has an Export everything button that downloads a zip with every entry as an HTML file that opens in any browser, the settings and menus as JSON, and all media.
- **Backups.** D1 Time Travel restores the database to any minute in the last 30 days. Site versions and deleted media are kept for 30 days, so a restored database still finds its pages and images. To restore: turn on maintenance mode, a flag kept in the Publisher rather than in D1, which stops admin changes, the Cron Trigger, Queue consumers and clean-up. Restore D1 with Time Travel, which overwrites it in place, and run any migrations the restored copy lacks. Raise the Publisher’s recovery number so queued messages from before the restore are dropped. Rebuild the Publisher’s state from the build input of a kept site version from that time, make that version live with a new generation, then turn maintenance mode off.

Kaku needs the Workers Paid plan, $5 a month, which every Cloudflare product it uses runs on. R2 is billed on its own and has its own free allowance. A personal site stays inside what the plan includes. The figures below were checked against Cloudflare’s documentation on 21 December 2026.

| Product | Included each month (approximate) | A typical personal site |
| --- | --- | --- |
| Workers | 10 million requests and 30 million CPU ms; 30 seconds of CPU, 10,000 subrequests and 1,000 D1 queries per request | A few thousand requests a day |
| D1 | 10 GB per database, 25 billion rows read and 50 million written | Under 5 MB |
| R2 | 10 GB stored, 1 million writes and 10 million reads a month, no fee for traffic out | 22 MB of images |
| Email Service | 3,000 emails to any address | A few emails a week |

## Playground

try.getkaku.org lets anyone use Kaku for 30 minutes with no sign-up. It is its own Worker (`playground/`), with no data or binding shared with the project's website or with anyone's install, and nothing in it runs on a normal install.

- **Starting.** Try Kaku opens a start page with a Turnstile check. Once it passes, the page sends its form and the visitor lands in the admin; the server checks the token before anything starts, and without the Turnstile secret no copy starts at all. The check is the one request the playground Worker sends out.
- **A copy per visitor.** A start makes a copy of Kaku in one Durable Object: Kaku's tables in the object's SQLite, its files in a table beside them, and the Publisher, the limits and the queues inside the same object. Kaku's own code runs unchanged against that copy, with the database and bucket interfaces it already uses. The visitor holds only the copy's random name, signed with the Worker's secret, so a made-up cookie never reaches a copy; the owner's session never leaves the copy.
- **The sample site.** Each copy starts as a sample site in Iki: a journal with covers, notes, a scheduled post, a draft to edit, three projects, pages, comments and messages, and a second person. Dates count back from the moment the copy starts. The ten sample pictures are files of the playground Worker, shared by every copy.
- **What works.** Writing, publishing and scheduling, site versions and Make live, all the bundled themes and their settings, menus, layouts, the media library with the sample pictures, comments and messages, settings and export.
- **What is off.** Uploads, invites, passkeys, signing in and out, changing the sign-in email, the public forms, AI models and other services. The server refuses each one with a sentence that says why. No copy sends email, and the Worker fails any request to another service, so a route missed in the refusals still reaches nothing.
- **The bar.** Every page of a copy has a bar with the time left and Get Kaku, and on the published site a link back to the admin.
- **The end.** After 30 minutes the copy's alarm deletes its storage, and the next request shows that the time is up, with Get Kaku. A copy that grows past 50 MB takes no more changes.
- **Limits.** One network (an IPv4 address or an IPv6 /64) gets one playground a day, and all visitors together 600 an hour. Both are checked before a copy starts and counted once it has, so a start that fails on the server's side costs nothing. Link previews, prefetches and visits sent by other websites get the start page without starting anything. Refused starts, failed bot checks and cookies with a wrong signature are logged by kind, without the visitor's address.

## Limits, AI and comments

- **Rebuild limits.** A Worker request gets 30 seconds of CPU by default (up to 5 minutes when configured), 10,000 subrequests and 1,000 D1 queries. Batch size is set from measurements on the real theme, not assumed.
- **Queues.** The plan includes 1 million Queue operations a month, and full rebuilds run through a Queue. Queue consumers and Durable Objects get 30 seconds of CPU by default, configurable up to 5 minutes; batch sizes are set from measurements against those limits.
- **Repository.** `humanlysystems/kaku`, public from day one or after the first install runs on it. The project site is getkaku.org (registered for ten years); the credit line is “Kaku, by Humanly Systems”, with Humanly Systems LLC in the copyright line and the licence.
- **Velocty.** Both are CMSs in the Humanly portfolio; each page needs one line on the difference (Velocty runs on your own server, Kaku on your Cloudflare account).
- **Editor bundle size.** ProseMirror adds weight to the admin only; it is loaded only on the editor screen.
- **AI models.** Workers AI by default. Integrations › AI models can switch to Claude, OpenAI, Grok, Gemini or Ollama Cloud with the owner’s API key. Each has a menu of its well-known models, with a small, low-cost one chosen, and once a key is saved the menu also lists the other models that key can use. A custom server is given by its OpenAI-compatible base address and an optional key: Check beside the address connects to it, and its models then fill the Model menu, which is off until then. The custom server is how a self-hosted model is used, such as Ollama on the owner’s own machine; because Kaku runs on Cloudflare, that server must be reachable from the internet over HTTPS, for example through Cloudflare Tunnel. One provider is used at a time; keys are stored sealed as Integrations describes and never shown again. Kaku sends the provider only the text of comments and contact messages, to check them for spam and to translate contact messages written in another language, and, when the author uses Write with AI, what they ask plus the title and text of the entry they are writing. Nothing else is sent. If the provider can’t be reached, messages wait in the inbox unchecked.
- **Prompts and guardrails.** Kaku’s prompts are fixed in the code, the same for every provider, and each asks for one narrow job; owners can’t edit them. The text being checked or translated is passed as data between clear markers, and the prompt tells the model to ignore any instruction inside it, so a contact message can’t steer the model. A spam check returns only a label and a score, never prose. A translation keeps the author’s meaning, words, sentence lengths and paragraph breaks; it adds nothing and drops nothing; names, code and links stay exactly as written; and it reads like the author, not like a model: no em dashes, no rhetorical flourishes, no verse or rhyme, no emoji, and no headings, summaries or closing lines the original didn’t have. Kaku checks every reply before using it: a translation with an em dash, a different number of paragraphs, changed links or code, or a length far from the original is rejected and tried once more, then left untranslated with a note in the admin. Nothing a model returns is published without the owner seeing it first.
- **Comments.** Posts and notes take comments; pages and projects never do. Settings › Reading has a switch for the site; an age after which posts close to new comments (never, 30 days, 90 days, a year), counted from the post's date, as in WordPress, so a backdated post can open with comments already closed; Hold first comments for approval, Always (the default; a person’s first comment waits) or None (comments that pass the spam checks go straight up); threaded replies, off or nested 2 to 5 levels deep (5 by default); and an email to each owner when comments are waiting, at most one an hour. Each post can turn comments off in its Publish step. The public form asks for a name, an optional email that is never shown, and the comment, and runs Turnstile; every comment has a Reply link that turns the form into Reply to \<name>, with Cancel reply, and the owner’s replies carry an Author badge. A refused comment or contact message comes back with only an error code in the address, so a small script keeps what the visitor typed in the tab’s `sessionStorage` when they send it, puts it back when the page opens again and drops it once the form went through. A copy older than 10 minutes is deleted instead. Comments show in every theme, each styling the list, the replies and the form. Spam is stopped in layers: Turnstile, a hidden field and a per-visitor rate limit always run, and a comment or contact message from a network with 2 items in Spam from the last 30 days goes to Spam, unless the commenter already has an approved comment; Kaku keeps the network only as a keyed hash, for 30 days; then the first-comment hold when set to Always, and the AI spam check and Akismet when switched on. A comment a check calls spam goes to Spam; one it is unsure about waits. Waiting comments sit in Messages › Comments with Approve, Reply, Mark as spam and Delete; replying to a waiting comment approves it and posts the reply under it. Approving rebuilds that post’s page in the next site version, so the comment shows within about a minute; the public site makes no live requests. Erase a person’s data, in Messages › Comments, takes an email address and finds every comment and contact message from it; Erase then deletes them and the address, which cannot be undone; replies from others stay, marked as replying to a deleted comment. Spam, and the name, address and text of a deleted comment, are erased 30 days after they were discarded; if visitors could once see the comment, the site versions built before it was discarded go with it, as they do after Erase a person’s data. Each comment’s time reads as “now” or “5 minutes ago” in the visitor’s own time zone, with the exact time on hover; after a week it shows the date and time.
- **Spam protection.** Integrations › Spam protection holds both optional checks. The AI spam check uses the AI model in use, with the same fixed prompt and guardrails as everywhere else, and has its own switches for comments and contact messages; when no AI model is set up, both switches are off and cannot be turned on, with a link to AI models, and its card shows Needs an AI model instead of On. Akismet works with the owner’s API key, stored sealed like the AI keys: it checks comments, and optionally contact messages, after Kaku’s own checks, and Mark as spam or Not spam is reported back to it. Akismet receives the commenter’s name, email, IP address, browser and text, which the privacy page says when it is on.

## Before the first release

These are measured on a Workers Paid account before the first release: email setup, the real CPU limits for Queues and Durable Objects, render budgets, how long a new live pointer takes to reach every location, sign-in response times for known and unknown addresses, the content security policy against the real editor and themes, migration from an existing site, and the restore steps. A second Worker on the same account, separate from the live one, is used for staging and testing.
