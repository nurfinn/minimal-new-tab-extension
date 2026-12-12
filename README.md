# Minimal New Tab by nurfinn

A simple speed dial for Chrome and Firefox. Group your favorite sites into folders, swipe between them on a trackpad, and use emoji to tell similar links apart. No ads or extra account.

[Visit nurfinn.com](https://nurfinn.com/?utm_source=github&utm_medium=referral)

## Browser releases

| Browser | Current version | Source |
| --- | ---: | --- |
| Chrome | 1.7.1 | Shared files in the repository root |
| Firefox | 1.7.1 | Shared root files plus the isolated `firefox/` overlay |

[Download the 1.7.1 packages](https://github.com/nurfinn/minimal-new-tab-extension/releases/tag/v1.7.1) · [Release notes, checksums and verification](docs/release-1.7.1.md)

The release includes a separate ZIP for each browser. The Firefox ZIP is for review or temporary loading, not a signed XPI.

## What's new in 1.7.1

- **Faster navigation.** Switch folders and open a site without waiting for the folder choice to sync.
- **Safer sync.** Switching folders no longer overwrites a site added elsewhere. If you add a site on each of two devices using the same browser and version 1.7.1, both sites are kept when they sync.
- **More reliable editing.** Background saves preserve drafts and keyboard focus. You can start editing another site while the previous save finishes.
- **Clearer backups.** Exports include the latest saved changes from other tabs. Before replacing your collection, compare the current site and folder counts with the backup.
- **Better recovery.** Retry interrupted first saves, rename sites after a large import, and see when browser storage is full. Deleted sites stay deleted after subsequent saves in 1.6.
- **Smaller downloads.** The default background is now packaged once, with no loss of image quality.

Both browser editions use version **1.7.1**. Existing sites and settings are preserved, and permissions have not changed.

| Store materials | English | Русский |
| --- | --- | --- |
| Chrome Web Store | [Description](docs/store/chrome-description-en.txt) | [Описание](docs/store/chrome-description-ru.txt) |
| Firefox Add-ons | [Description](docs/store/firefox-description-en.txt) | [Описание](docs/store/firefox-description-ru.txt) |
| Release notes | [What's new](docs/store/whats-new-en.txt) | [Что нового](docs/store/whats-new-ru.txt) |

[Screenshots and promotional images](design/store/v1.7/README.md)

## Highlights

- Add, edit, delete, and reorder favorite sites.
- Organize sites into folders and arrange folders in your preferred order.
- Switch folders with trackpad swipes and optionally hide the All view.
- Choose emoji from a built-in offline catalog or keep automatic website icons.
- Use a bundled background or choose a local image and overlay.
- Open Add site with `A`, Create folder with `F`, and Settings with `S` on any keyboard layout.
- Keep a visible letter fallback whenever a site icon is unavailable.
- Automatically use English or Russian based on the browser language.
- Export and import sites, folders, their order, and chosen emoji in portable JSON backups.
- Keep the page stable and responsive with larger site and folder collections.

## Site icons

Chrome requests site icons from Google's favicon service first, then tries Chrome's built-in icon source.

Firefox uses built-in icons for popular services and a letter for other sites. **Load missing site icons** is optional and off by default.

## Sync and moving between browsers

With extension sync enabled, the browser can sync sites, folders and lightweight settings between devices. Chrome Sync and Firefox Sync are separate systems. To move between browsers, export a JSON backup in one and import it in the other. Import replaces the current sites and folders; it does not merge collections.

Versions 1.7 and 1.7.1 export backup format v2, which includes emoji. Versions 1.6 and earlier cannot import v2; update the receiving browser's extension first. Older v1 backups can still be imported.

Custom background files stay in local browser storage on the current device. They are never placed in sync storage or JSON backups. If a local image is unavailable, the interface safely falls back to the bundled background.

## Privacy

Minimal New Tab has no account system, backend, Google OAuth, analytics, advertising, or browsing-history feature. Saved sites and preferences remain in browser storage controlled by the user.

In Chrome, cards and address previews that use a website icon first request it from Google's favicon service. The request includes the hostname and icon size, not the saved title, URL path or query. A preview can make this request while you type, even if you later cancel. Chrome's built-in favicon source is the fallback.

Firefox uses bundled icons or a fallback by default. Its optional remote-icon setting uses Mozilla’s data-collection consent model and does not grant tabs or history API access. When enabled, a missing icon for an entered or saved address can be requested from that hostname and, if needed, from Google. The icon requests do not include the entered URL’s path, query, document IDs or saved title.

## Permissions

### Chrome

- `storage` saves sites, folders, settings, and the local custom background.
- `favicon` displays icons for addresses the user has saved.

### Firefox

- `storage` saves sites, folders, settings, and the local custom background.
- Optional `browsingActivity` data consent is requested only if the user enables remote icons.

Neither build requests access to all websites.

## Repository layout

```text
.
├── manifest.json              Chrome manifest
├── newtab.* / services       Shared application source
├── firefox/                  Firefox-only manifest, providers, UI, locales, and icons
├── scripts/build-chrome.mjs  Reproducible Chrome release builder
├── scripts/build-firefox.mjs Deterministic Firefox release builder
├── .github/workflows/        Automated tests and browser release validation
└── tests/                    Shared and browser-isolation tests
```

## Install Chrome locally

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the generated Chrome directory from the build step below. The builder includes the Chrome-specific startup code; loading the shared repository root omits that integration.

## Build Chrome

The output directory and ZIP must be outside the source tree, and the archive name must include `chrome`.

```bash
node scripts/build-chrome.mjs \
  --output-dir /absolute/path/minimal-new-tab-chrome \
  --archive /absolute/path/minimal-new-tab-chrome-v1.7.1.zip
```

Load the generated directory unpacked in Chrome, or submit the root-level ZIP to the Chrome Web Store.

## Build Firefox

The output directory and ZIP must be outside the source tree, and the archive name must include `firefox`.

```bash
node scripts/build-firefox.mjs \
  --output-dir /absolute/path/minimal-new-tab-firefox \
  --archive /absolute/path/minimal-new-tab-firefox-v1.7.1.zip
```

Load the output directory temporarily from `about:debugging#/runtime/this-firefox`,
or submit the ZIP to Firefox Add-ons. The generated ZIP is not a signed installable XPI.

## Validation

GitHub Actions runs the complete tests, builds both browser archives, verifies ZIP integrity, and lints the Firefox package. The same checks can be run locally:

```bash
node --test tests/*.test.mjs
node scripts/build-chrome.mjs \
  --output-dir /absolute/path/minimal-new-tab-chrome \
  --archive /absolute/path/minimal-new-tab-chrome-v1.7.1.zip
node scripts/build-firefox.mjs \
  --output-dir /absolute/path/minimal-new-tab-firefox \
  --archive /absolute/path/minimal-new-tab-firefox-v1.7.1.zip
npx web-ext lint --source-dir /absolute/path/minimal-new-tab-firefox
```

## License

The project source code is licensed under the Mozilla Public License 2.0. See [LICENSE](LICENSE). Third-party site icon assets retain their own notices in `firefox/site-icons/THIRD_PARTY_NOTICES.md`.
