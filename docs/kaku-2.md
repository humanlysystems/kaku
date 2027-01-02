# Kaku 2.0 publishing and recovery

## Write and preview

Posts and pages open in the same editor from the dashboard and the public site. The writing layout stays the same across themes. Choose **More › Preview** to see the full page in your site’s theme. Edits to published work save privately. Choose **Review changes**, then **Update live post** or **Update live page** to show them to readers.

Signed-in writers get shortcuts on public documents. Kaku checks the session, the published entry ID and the author's capabilities before adding the controls to a private response. Cached anonymous HTML contains neither controls nor drafts.

## What a save does

1. The post and page editor saves the working copy after two seconds without typing. Command+S or Control+S starts a save immediately. Version checks protect edits made in another tab.
2. Publishing writes a frozen copy, a numbered operation, a backup job and the public revision to D1 as one transaction. An error rolls back the group. A draft save leaves the public revision untouched. The API reports whether the revision is visible. The editor follows a pending job when an import, restore or upgrade must finish first.
3. The transaction updates the changed article’s route, list memberships, counts, search record and redirects. Changes to the title, theme, colours, fonts, menus or Reading settings update the public settings independently of the article count. Unpublishing removes the public copy even while an import holds the publication queue. An already-open page shows the change on navigation or reload.
4. The Worker reads the current revision from D1 before checking the anonymous HTML cache. On a miss it loads the requested page and the published copies it needs. It rechecks the revision before caching. A new revision makes old cached HTML unreachable. A database error returns a temporary failure so removed content cannot reappear from a stale archive.
5. Feeds, sitemaps, search and text exports read the published index. Large sitemaps use numbered parts. Downloads are prepared in batches and checked against the public revision before transfer. Files over 512 KiB require edge cache space. A failed preparation returns a temporary error before the download starts.
6. The Publisher records site history asynchronously. A backup can lag behind what visitors see. New roots use D1 publication intervals and a compact R2 record above 64 publications or 512 KiB of publication data. Large comment, media, user and term tables also select the indexed path. Comparisons list up to 100 changed entries and show the total. Restoring a version rebuilds a private index and activates it together.

First conversion, structural changes and bulk restores may still process the entire collection. A durable cursor limits each batch to 64 copies or 256 KiB of stored data, with a single oversized copy processed alone. Most batches stop after 16 iterations per alarm. A changed source sequence restarts the private index. Large individual posts, very high tag and author counts and very long comment threads need separate capacity testing.

## Upgrade and recovery

- Before a production update, retain a recoverable D1 point, the corresponding R2 objects and the running Worker version. Confirm the service bindings and connected domains on the intended account. Use a separate test installation for migration and performance exercises.
- Apply migrations 0034 through 0037 before starting the new Worker. Keep the previous database migrations. The first visit to an older renderer requests a rebuild. Its existing static pages remain available during that build. The initial conversion is separate from the time taken by subsequent edits. Check the active generation, public homepage, a deep article and an archive before measuring switches.
- Keep all readers on a release that understands the shared format when activating it. A 1.x Worker cannot follow a design record or render a route window. Rolling back the Worker alone after conversion can make pages unavailable.
- For an editorial rollback use **Settings › Site versions › Make live** and review the differences. The content root is retained while any kept design needs it. The restore process consults current restrictions on erased data. Never delete old R2 objects by hand.
- For a storage failure, keep a compatible Worker, follow the maintenance procedure in [Export and backups](../README.md#export-and-backups) and confirm the root, its packs and assets are present. An unavailable object can give a temporary error until it is repaired. A content export alone cannot restore operational state.

## Local verification

Use the offline configuration described in the [README](../README.md). Run the build, checks, Worker tests, playground tests and browser suites. The hybrid tests compare public output with a complete render and exercise page resizing, repeated saves and writing slots. Browser checks cover keyboard and phone use, visits from an anonymous browser and theme controls. For timings, separate initial conversion from ordinary changes, use the same data for comparisons and verify both a signed-out homepage and a deep article. Count the delay from Save and report the preparation interval separately. Local timings are specific to the machine and simulator.

After `npm run build`, run `node scripts/measure-publishing.mjs 100000 20` to start a disposable local site with 100,000 synthetic posts. Substitute 100 or 10000 for smaller sizes. Add `--rich` to seed longer bodies, two tags per post, permuted dates and one pinned post per 10,000 entries. At 100,000 entries the ten pinned posts occupy the first archive page, so the script looks for a newly published article on page two. The second argument is the number of complete writing cycles. The script times the database acknowledgement and first matching public HTTP response separately, then verifies the relevant lists and feeds. It checks a pre-existing post before running the repeated cycles. It alternates direct theme switches with a preview followed by Save one second later. The latter interval starts at Save. Add `--verify-history` to compare and restore the initial version after editing a deep article. Do not run two copies on the same port.

### Worker memory

The local target is a sampled JavaScript heap below 64 MiB for normal requests and below 80 MiB during conversion and restore. Track backing storage, embedder memory and sampling gaps separately. The 64 MiB planning budget allocates 24 MiB to runtime, 4 MiB to compiled themes, 4 MiB to content and route caches, 8 MiB to request work, 8 MiB to background work and 16 MiB to headroom. Cache limits charge estimates of decoded sizes. Only measurement can establish the actual footprint.

Bundled themes keep their metadata, CSS and executable templates separate. A page loads its view, the base, the error view and their referenced partials. The full template set is available for whole-site builds. A preview can supply an immutable asset list to Save. Save checks its expiry, asset identities and settings, and repeats homepage validation if the underlying version or presentation changed. A save that gets there first still works. Each isolate reserves separate capacity for readers and previews. Editor writes and cached responses bypass render admission.

Compiled templates are generated into private Worker assets. The manifest catalogue remains available before the first preview. New publication archives share validated immutable assets whenever the design inputs match. Authors with saved slugs use indexed lookups. Long comment sections and tag directories have navigation. Feeds, sitemaps and discovery files stream with revision checks. A concurrent publication can end a stream early. Retry that download against the new revision. Large ZIP exports temporarily store central directory blocks in D1. Completed downloads remove them and the daily cleanup removes abandoned blocks.

Use `--verify-history` to edit an existing post, check a historical comparison and restore it. Add `--stress` for 32 writers, extra tags, a long article, 120 comments, simultaneous reads, and colour and font changes. Use `--all-themes` for a complete pass through the compiled assets. Use a fresh offline simulator for each size. A suspended machine invalidates the timing run.

For the memory check, use the local inspector with a new output path for each run. The following command uses two rounds per theme. The second round saves immediately after choosing every theme. The first round alternates direct changes and changes saved after a one-second preview.

```sh
results=$(mktemp -d "${TMPDIR:-/tmp}/kaku-memory.XXXXXXXX")
for posts in 100 1000 3000 10000 50000 100000
do
  KAKU_MEMORY="$results/$posts.heap" node scripts/measure-publishing.mjs "$posts" 20 \
    --stress --verify-history --all-themes --rounds=2 --rapid >"$results/$posts.log" || break
done
```

Repeat 100,000 without `--verify-history` in a fresh site to distinguish restore work from steady use. Each heap file contains JSON lines with timestamps, phases, cache charges, work counters and the inspector's byte counts. Use `usedSize` for the sampled JS target. Check `totalSize`, `backingStorageSize`, `embedderHeapUsedSize` and gaps between samples separately. The local inspector targets one sample every 100 ms. Short peaks can fall between samples. This does not measure hosted memory or CPU.

Use `KAKU_PROFILE=all` together with `KAKU_MEMORY` on a separate diagnostic run to sample allocation sites from the writing phase onwards. Use `KAKU_PROFILE=live` to sample surviving allocations. Allocation totals are estimates across the run and cannot be compared directly with a point-in-time heap peak.
