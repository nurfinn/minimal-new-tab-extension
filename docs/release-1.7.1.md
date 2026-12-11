# Minimal New Tab 1.7.1

A stability and reliability patch for Chrome and Firefox, following 1.7.
This is the user's selected version for the fixes in PR #8. The release does not
add new product features or change the approved design, icon, wallpaper or media.

## Changes

- Bind delayed site saves to the original site and dialog so they cannot overwrite
  a different site or close a newly opened editor.
- Preserve site-folder choices, inline folder rename drafts and keyboard focus
  during background saves.
- Export the latest confirmed collection, including changes saved by another tab.
  Failed or unreadable storage no longer produces a misleading default backup.
- Align backup limits with the file-size bound instead of conflicting item caps.
- Recover safely from owned interrupted writes and reserve room for later edits.
  Explain storage-capacity errors before replacing a valid collection.
- Let the original profile retry a partially published first save. Preserve a site
  in exports while its key is in transit, respect 1.6 deletions across later saves,
  and restore the values in a replacement backup when it reuses a deleted ID.
- Respect newer folder choices across tabs, including deferred swipe saves.
- Keep a folder switch from rewriting the sites; merge independent site additions from two updated devices.
- Navigate to a site without waiting for folder sync. Only an unconfirmed folder ID and its input token are kept in a device-local journal; the next tab retries just that choice.
- Show the current and incoming counts before import. If the saved sites or folders change before confirmation, show the revised preview and ask again. A single file picker status replaces the contradictory native filename.
- Make the link the first keyboard stop in a card, name the folder manager explicitly, and ship the same default artwork as lossless WebP. Favicon sources, preview requests and permissions are unchanged.
- Handle core-only 1.6 collections and incomplete legacy storage safely.
- Reclaim sync space after a normal save is interrupted just after publication.
- Export large legacy collections without migrating them; keep the original until a reduced replacement is saved.
- Keep the chosen folder open when sync is full, without indefinitely blocking a Chrome update.
- Restore keyboard focus and the original text selection if renaming a folder fails.

## Compatibility

JSON backup format v2 is unchanged; default export `appVersion` is now `1.7.1`.
Existing 1.7 backups remain importable, and older v1 backups are still supported.
Versions 1.6 and earlier cannot import v2. Local backgrounds remain excluded from
JSON and sync storage. The core sync schema remains version 1.

Permissions and browser identities are unchanged. No additional network service,
analytics or host access is introduced. Published 1.7 folders and archives remain unchanged.

## Packages

- Chrome: `minimal-new-tab-chrome-v1.7.1/` and `minimal-new-tab-chrome-v1.7.1.zip`.
- Firefox: `minimal-new-tab-firefox-v1.7.1/` and `minimal-new-tab-firefox-v1.7.1.zip`.

These packages are for testing and store submission; a Firefox submission ZIP is
not a signed installable XPI. A version change does not publish or install either
package. Manual use of the candidate and store delivery remain separate checks.

## Verification

See the [fix verification report](review-fixes-verification-2026-10-22.md) for the
seven original findings, additional review fixes and the full pre-version-bump
427-test / 332-browser-scenario run, including its stated limitations. The 1.7.1
metadata change adds a release-notes contract test and is checked again with the
full unit suite, both builds, package validation and the targeted browser runners.
The October candidate's runtime delta from `65e874c` was limited to the two manifests and backup
`appVersion`; all behavior fixes are already in that reviewed checkpoint.

Fresh 1.7.1 checks on 22 October 2026:

- 428/428 unit and contract tests.
- 55/55 targeted browser scenarios: 34 cross-browser review regressions, four
  native unpacked Chromium regressions and 17 Chrome update-lifecycle checks.
- Both packages build; Firefox validation has zero errors, warnings and notices.
- All 45 Chrome and 114 Firefox ZIP entries match their generated folders.
  Both packaged manifests and JSON exporters identify version 1.7.1.
- Published 1.7 checksums remain unchanged. Both packaged manifests differ from
  published 1.7 only in the version field.

Superseded 22 October candidate ZIP SHA-256 (do not submit):

| Package | SHA-256 |
| --- | --- |
| Chrome 1.7.1 | `8cbe4d76f418fb7b5b60d4c2bd7dab0f3cdfad4b3a3ddf2ad9474a103d60224b` |
| Firefox 1.7.1 | `4f1a61475cf7c38678d0c6646da1432bafaca888e0fb81560f537edfffe775be` |

### Superseded pre-sync candidate — 30 November 2026 (do not submit)

These were the packages before the independent-device fix:

| Package | SHA-256 |
| --- | --- |
| Chrome 1.7.1 | `fa0b47366900ed7e56b9cb4c960405720f066a700e005e78e99e13ffd5db99a5` |
| Firefox 1.7.1 | `6bb52052d66c1c98dbcf7ca8fc5983ca6fd8796dcd12574e827d2dad01c849a9` |

The four review findings were reproduced on the previous candidate. Verification on the revised code includes:

- 439 passing unit/contract tests, including interrupted saves, conservative cleanup and read-only legacy backup.
- 44 cross-browser form, export, capacity and navigation checks, plus five in an actual unpacked Chromium extension with native storage and locking.
- A 500-site local legacy collection exported intact and a reduced backup survived reload. An unreadable collection did not produce a default backup.
- All 45 Chrome and 114 Firefox ZIP entries match their release folders. Each packaged manifest differs from its published 1.7 counterpart only in its version. Firefox package lint: zero errors, warnings or notices.

The package checks use isolated profiles and storage fixtures, not live cross-device sync or store delivery.

### Superseded sync-only ZIPs (30 November 2026; do not submit)

| Package | SHA-256 |
| --- | --- |
| Chrome 1.7.1 | `ef37910e0577969bb807298b73e7fd9cb0af22e3af31e45174dbae2d258794ce` |
| Firefox 1.7.1 | `d6a11fe1e7a2c0617b2e71f754ce16cd69f33ff7911891d1eda9d63658a8d2fd` |

Two initially identical 42-site profiles made changes before seeing each other's writes. In Chrome and Firefox, in both delivery orders, adding a site on A and selecting another folder on B produced **43** sites on both profiles; adding a site on each produced **44**. Checked the open tab, reloaded tab and exported JSON. Browser storage and UI were real; the transport replay was local. No Google or Mozilla account or store rollout was involved.

459 unit and contract tests passed. A quota-constrained stress test ran 25 pairs of disconnected additions with a restarted service for each edit, under both conflict policies: all 92 sites survived, storage stayed within budget, and an unrelated staged chunk was left alone. Data from the published 1.7 ZIPs loaded without a sync rewrite. The 46 Chrome and 115 Firefox files match their ZIP entries byte-for-byte; manifests differ from 1.7 only by version. See [sync behavior and mixed-version limits](storage-recovery-capacity.md#independent-devices-171).

### Superseded ZIPs — navigation, import and packaging (30 November 2026; do not submit)

| Package | Bytes | SHA-256 |
| --- | ---: | --- |
| Chrome 1.7.1 | 621438 | `e82ba7026ba58bf11d5aae7701ac69dcbd43edfd4b0ee63740cf3075bc2956ad` |
| Firefox 1.7.1 | 668795 | `e21f07248ad0821ca8b5c99c491313942eb4bede8c38b37e7acb3ff54335ea80` |

Both archives passed integrity and unpacked-file comparison. Validation included 465 unit/contract tests, 52 Chromium/Firefox browser regressions, 95 settings checks, and the same eight two-profile sync cases described above, rerun against these ZIPs. With an artificial 800 ms storage delay in Chrome, the median time from clicking a site just after changing folders to the start of navigation fell from 502.8 ms to 0.3 ms (five runs per build; not page load time).

The PNG stays as an authoring/QA reference, not a second packaged wallpaper. Both decoded assets have identical straight RGBA data; canvas compositing is identical in the Firefox test, while Chromium can round RGB by one level in one translucent edge column (alpha and all opaque pixels match). Release notes for planned features are separate: [roadmap after 1.7.1](roadmap-after-1.7.1.md).

### Current store ZIPs — sync recovery (12 December 2026)

| Package | Bytes | SHA-256 |
| --- | ---: | --- |
| Chrome 1.7.1 | 622910 | `8673209db044fa02353348eefa0e6a84b482dd60016b0929d4626e535349376a` |
| Firefox 1.7.1 | 670267 | `f754639c4e1d0301651dea03d48562e4bf9891d9e190ef209faccc81b42b33f0` |

All 47 Chrome and 116 Firefox files matched their unpacked folders byte-for-byte.
Only `storage-service.mjs` and `sync-records.mjs` changed in the packages since
the previous candidate. Firefox lint reported no errors, warnings or notices.
480 unit/contract tests, 52 cross-browser regressions, five native Chrome cases
and 95 settings checks passed.

The exact ZIPs passed nine scenarios each in Chrome 151 and Firefox 158:
retry after an interrupted first save, export with a delayed key, a deletion
followed by another save from the published 1.6 writer, restoring the same ID
from JSON, importing and renaming within a 417-site collection, plus four
two-profile cases (add + folder switch and add + add, each in both orders).
The two-profile checks used native browser storage with local replay, not
live vendor accounts. See [sync recovery and limits](storage-recovery-capacity.md).

## What's new — English

This update improves saving and backup reliability. Site and folder drafts stay
intact during background saves, exports include the latest changes from other
tabs, and switching folders no longer overwrites sites added on another device.
Add sites on two updated devices and both are kept when they sync. We also improved
recovery after interrupted saves and handling of larger collections. Sites now
open without waiting for your folder choice to sync. Backup import shows what
will be replaced, and the same default background takes less space.

## Что нового — Русский

Повысили надёжность сохранения и резервного копирования. Черновики сайтов и папок
больше не сбрасываются при фоновом сохранении, экспорт учитывает последние
изменения из других вкладок, а переключение папки больше не затирает сайт,
добавленный на другом устройстве. Если добавить по сайту на двух устройствах
с новой версией, после синхронизации сохранятся оба. Также улучшили восстановление после прерванного сохранения
и работу с большими коллекциями. Сайты теперь открываются без ожидания
синхронизации выбранной папки. При импорте видно, что будет заменено,
а прежний стандартный фон занимает меньше места.
