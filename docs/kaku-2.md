# Kaku 2.0 publishing and recovery

## Write and preview

Use **New post** or resume a draft from Dashboard. Posts and pages share a writing view with optional website typography and an **Edit in site** view. The second view uses a script-disabled, sandboxed theme preview for layout. The editor owns the actual controls, selection, undo stack and autosave in both views. Use Preview for a final visual check, especially with a custom theme. A template that omits the article body falls back to the writing view.

Signed-in writers get shortcuts on public documents. Kaku checks the session, the published entry ID and the author's capabilities before adding the controls to a private response. Cached anonymous HTML contains neither controls nor drafts.

## What a save does

1. The post and page editor saves the working copy after 500 ms without typing. Command+S or Control+S starts a save immediately. Version checks protect edits made in another tab.
2. Publish writes a frozen copy, a numbered operation and its job to D1 together. The editor can acknowledge the transaction immediately. It reports publication after the job has a live release. If the response is lost, the saved job and the publisher alarm allow recovery.
3. The Publisher checks every operation since the active release. For an ordinary post change it reads the affected copies and updates the sorted lists, archive membership, search records, address changes and adjacent article references. Offset and rank lookups resolve pages without renumbering stored archive files. Unpublishing hides the original copy even if it is still present in an older snapshot.
4. A title change, a new theme, a colour, a font or a menu can reuse the content directory. A mixed change containing a post and a presentation edit can share one activation. The Publisher verifies the homepage against the pending release before a conditional R2 write makes it live. Each public request reads a single release. An already-open document changes on navigation or reload.
5. Feeds and discovery files have a separate queue task. Each cache belongs to one release. Before it is ready the Worker derives the requested file from that same release, including removals. The scheduled dispatcher retries missed jobs. Large sitemaps use an index of parts. Large text exports stream as requested. Search uses the published index immediately and retains a bounded result window for large sites.

First conversion, explicit repairs, larger imports, structural settings and changes involving other content types can require a fresh snapshot. For more than 4,096 entries the publisher processes posts in batches and saves a checkpoint. A changed operation sequence or renderer invalidates the checkpoint. Existing pages stay up until activation. Explicit comparison and restoration of historical versions can still load the entire version. Large archives of projects, high tag counts, large individual posts and unusually large comment threads need separate capacity testing.

## Upgrade and recovery

- Before a production update, retain a recoverable D1 point, the corresponding R2 objects and the running Worker version. Confirm the service bindings and connected domains on the intended account. Use a separate test installation for migration and performance exercises.
- Apply migrations 0034 and 0035 before starting the new Worker. Keep the previous database migrations. The first visit to an older release requests a snapshot rebuild. Its existing static pages remain available during that build. The initial conversion is separate from the time taken by subsequent edits. Check the active generation, public homepage, a deep article and an archive before measuring switches.
- Keep all readers on a release that understands the shared format when activating it. A 1.x Worker cannot follow a design record or render a route window. Rolling back the Worker alone after conversion can make pages unavailable.
- For an editorial rollback use **Settings › Site versions › Make live** and review the differences. The content root is retained while any kept design needs it. The restore process consults current restrictions on erased data. Never delete old R2 objects by hand.
- For a storage failure, keep a compatible Worker, follow the maintenance procedure in [Export and backups](../README.md#export-and-backups) and confirm the root, its packs and assets are present. An unavailable object can give a temporary error until it is repaired. A content export alone cannot restore operational state.

## Local verification

Use the offline configuration described in the [README](../README.md). Run the build, checks, Worker tests, playground tests and browser suites. The hybrid tests compare public output with a complete render and exercise page resizing, repeated saves and writing slots. Browser checks cover keyboard and phone use, visits from an anonymous browser and theme controls. For timings, separate initial conversion from ordinary changes, use the same data for comparisons and verify both a signed-out homepage and a deep article. Count the delay from Save and report the preparation interval separately. Local timings are specific to the machine and simulator.

After `npm run build`, run `node scripts/measure-publishing.mjs 100000 20` to start a disposable local site with 100,000 synthetic posts. Substitute 100 or 10000 for smaller sizes. Add `--rich` to seed longer bodies, two tags per post, permuted dates and one pinned post per 10,000 entries. At 100,000 entries the ten pinned posts occupy the first archive page, so the script looks for a newly published article on page two. The second argument is the number of complete writing cycles. The script times the database acknowledgement and first matching public HTTP response separately, then verifies the relevant lists and feeds. It checks a pre-existing post before running the repeated cycles. It alternates direct theme switches with a preview followed by Save one second later. The latter interval starts at Save. Do not run two copies on the same port.
