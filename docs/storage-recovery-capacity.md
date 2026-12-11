# Sync recovery and capacity

The core format stays at storage version 1. The protected emoji/visibility layer and published 1.6 reader remain compatible.

## Independent devices (1.7.1)

A folder click or swipe updates only `minimalNewTabSelectedFolderV1`. It does not stage, bootstrap, or publish a collection. A missing, hidden or unrecognized folder choice falls back to the collection's navigation; it cannot invalidate the sites.

Opening a site does not wait for that sync write. The extension origin's localStorage temporarily records just the pending folder ID and an ownership token. After an interrupted write, the next tab in the same profile can retry that choice against a confirmed collection, provided the folder is still visible and the choice has not been superseded. An acknowledged choice is not replayed over later sync changes. If localStorage is unavailable, opening sites still works; only interrupted-write recovery is unavailable.

An ordinary addition publishes a separate `minimalNewTabSiteV1:<id>` item in the same final write as the compatibility snapshot. Distinct IDs have distinct keys. On read (including JSON export), the app includes live records missing from the winning snapshot and deduplicates by ID. A site whose folder has not arrived stays accessible as unfiled. Ready open tabs also reread changed sync data; a dialog, drag or pending save finishes first.

A local receipt (`minimalNewTabPublishedSyncChunks`) remembers only the keys of chunks this installation actually verified. If another device's snapshot wins after the tab has closed, a later edit can reclaim the displaced chunks after checking every active and backup reference. The receipt contains no site data and is not synced or exported. Incomplete references, unknown receipts and foreign staging are not grounds to remove data. Recording this optional cleanup proof cannot invalidate a successful save.

There is no wholesale migration: inherited sites stay inline until individually edited. A missing individual key alone is not evidence of deletion: the compatibility snapshot supplies the site while its key is in transit, including for export. Removing independent sites replaces their live values with ID-only receipts. Small batches are combined into immutable groups of up to 32 IDs; prior groups are retired only after the replacement is verified. Deletion evidence and site records count toward the same storage limits as everything else.

When 1.6 saves a complete list, a site missing from that list but present in its parent is treated as deleted. Once two consecutive 1.6 snapshots omit the site, the reader also checks for a separate modern generation before treating an old record as deleted: 1.6 prunes displaced chunks, but an independently delivered addition can still have its own chunks. This is a compatibility heuristic, not a conflict guarantee between old and new versions. Explicit replacement imports restore the values in the backup even when an old record has the same ID.

The separate-add guarantee applies to updated clients **within the same browser's sync system**, after changes are delivered. Simultaneous edits to the same site or folder choice still compete for the same key. Old versions can read the compatibility snapshot but do not write independent additions or read the new navigation preference. This is not Chrome-to-Firefox sync, and it does not recover items already missing from every copy.

## Failed writes

Before staging, the writer records both new chunk keys and the known chunks whose references may be retired by publication in a local recovery journal (`minimalNewTabPendingSyncWrites`). This applies to normal saves as well as compaction. On the next mutation, including after a restart, it reads fresh sync heads under the mutation lock. Only known chunks that are not referenced by valid heads or retained core feature markers can be removed. Unknown, incomplete or future metadata prevents cleanup; foreign staging is retained.

For the first save the journal also records the staged core descriptor, not a second copy of the user's sites. If publication stops after writing individual keys but before either core head exists, only the original profile can retry against its own matching staged data. The writer rechecks ownership before cleanup. Unconfirmed defaults cannot be exported as a backup. Failure to read/write the journal stops a new mutation; failure to remove completed bookkeeping does not turn a confirmed save into a failure. Existing local wallpaper records are unchanged by the journal.

Historical unreferenced staging without ownership evidence is deliberately not guessed away: a different device may still publish it. A user whose old data already exceeds safe sync capacity can still export it and import a reduced collection.

## Capacity

Admission estimates the escaped JSON/key costs of two complete core/feature snapshots, their heads, unrelated retained data, and 2 KiB of small-edit headroom. New collections, imports and additions must leave this reserve. Edits of existing IDs that grow the core by at most 2 KiB may spend it. Two snapshots and all intermediate writes must still fit. The message distinguishes capacity from a transient storage failure. Capacity depends on bytes, not an arbitrary site/folder count.

If the candidate fits this admission budget but an obsolete third recovery generation blocks staging, the writer first points both recovery heads at the already-verified current snapshot. It verifies those references and payloads before removing any retired chunks. The new snapshot is then staged normally; the current snapshot remains available throughout. Compaction is journaled before its first head write so an interrupted cleanup can finish after restart.

Core-only 1.6 collections can retire redundant recovery generations before their first protected-feature write. Compaction verifies that the feature layer is genuinely absent and omits feature-head writes in that case; unknown feature metadata is not treated as absence.

If core manifests exist but no referenced generation is readable, the loader returns an unsuccessful, read-only fallback. Standard first-install sites may still be displayed, but they are not a confirmed backup and cannot overwrite the unreadable collection. Genuinely empty storage remains writable and exportable.

Export reads the last confirmed collection under the same queue and lock as edits, without forcing a pending folder choice, bootstrapping features, or migrating local legacy data. Failed reads, invalid legacy records, or orphaned chunks without a confirmed collection must not produce a download of default sites. When reducing a local legacy collection, the writer applies the edit before checking capacity and keeps the original until the replacement has been verified.

Folder navigation itself does not require storage capacity: if the current choice cannot fit, it remains visible in that tab with a warning, but is not retried and does not block a Chrome update. A transient storage error still retries the latest selection.

An existing oversized collection may need a sufficiently large reduction to fit alongside its previous snapshot; the sole valid snapshot is never deleted to make room. This is a sync storage limit, not an import-file limit (backup files remain bounded to 1 MiB).

Limits match the [Chrome storage API](https://developer.chrome.com/docs/extensions/reference/api/storage#property-sync): 102,400 total bytes, 8,192 bytes per item, 512 items. No new permissions, version bump, automatic store publication, or change to personal browser profiles is involved.

## Evidence

`tests/storage-recovery-capacity.test.mjs` covers repeated failures/restarts, foreign staging, large collections, rejection before publication, compaction interruption at each boundary, old-writer reduction, protected emoji, and unread/future local recovery metadata. Existing storage, mixed-version and background transaction tests remain required.

`tests/sync-recovery-regressions.test.mjs` covers partial first writes, delayed keys, durable deletions, mixed 1.6 snapshots, explicit ID reuse and editing near quota. `scripts/verify-device-sync.mjs` exercises the five release regressions in both browsers before running the two-profile cases.

`tests/device-sync.test.mjs` exercises separate offline replicas, both delivery orders and two per-key conflict policies. `node scripts/verify-device-sync.mjs` exercises actual browser storage and the new-tab UI in two clean profiles per engine. Set `PLAYWRIGHT_MODULE`, `GECKODRIVER` and optionally `FIREFOX_BINARY` for local binaries; `SYNC_QA_RELEASE_DIR` selects the exact store ZIPs. Firefox uses a test-only page script, excluded from both ZIPs. Transport is replayed locally, not through signed-in accounts.
