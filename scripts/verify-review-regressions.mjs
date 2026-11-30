import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildChromeRelease } from "./build-chrome.mjs";
import { buildFirefoxRelease } from "./build-firefox.mjs";
import { createStorageService, STORAGE_KEYS } from "../storage-service.mjs";
import { estimateSyncUsage } from "../feature-generation.mjs";
import { serializeBackup } from "../backup-service.mjs";
import { makeArea } from "../tests/helpers/feature-storage-fixtures.mjs";
import { createStorageService as releasedService } from "../tests/fixtures/published-v1.6/storage-service.mjs";

const require = createRequire(process.env.PLAYWRIGHT_MODULE || import.meta.url);
const { chromium, firefox } = require("playwright");
const sourceRoot = process.env.REVIEW_SOURCE_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), "..");
const output = await mkdtemp(join(tmpdir(), "minimal-tab-review-regressions-"));
const group = process.argv[2] || "all";
const results = [];
const mime = { ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml" };
const server = createServer(async (req, res) => {
  const path = resolve(output, "." + decodeURIComponent(new URL(req.url, "http://localhost").pathname));
  if (!path.startsWith(output + sep)) { res.writeHead(403); res.end(); return; }
  try { const body = await readFile(path); res.writeHead(200, { "content-type": mime[extname(path)] || "application/octet-stream" }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function idle(page) {
  await until(() => page.evaluate(async () => (await import("./newtab.js")).updateSafety.getBlockReason() === null));
}
async function until(predicate) {
  for (let i = 0; i < 200; i++) { if (await predicate()) return; await pause(25); }
  assert.fail("Timed out waiting for the operation to finish");
}
const seed = () => ({ selectedFolderId: "all", showAllFolder: true, shortcutsEnabled: true,
  folders: [{ id: "root", name: "Favorites" }, { id: "work", name: "Work" }, { id: "personal", name: "Personal" }],
  links: [{ id: "alpha", title: "Alpha", url: "https://example.com/alpha", folderId: "work" },
    { id: "beta", title: "Beta", url: "https://example.org/beta", folderId: "personal" }],
  background: { type: "image", value: "images/default-background.png", overlay: 0, overlayColor: "#17122b" } });
const largeLegacy = () => ({ ...seed(), links: Array.from({ length: 500 }, (_, i) => ({
  id: `site-${i}`, title: `Example ${i}`, url: `https://example.com/${i}`, folderId: "work"
})) });

try {
  for (const platform of ["chrome", "firefox"]) {
    const build = platform === "chrome" ? buildChromeRelease : buildFirefoxRelease;
    await build({ sourceRoot, outputDir: join(output, platform), archivePath: join(output, `review-${platform}.zip`) });
    const browser = await (platform === "chrome" ? chromium : firefox).launch({ headless: true });
    async function fresh() {
      const sync = makeArea(), local = makeArea();
      const service = createStorageService({ syncArea: sync, localArea: local, logger: null });
      assert.equal((await service.save(seed())).ok, true);
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: "reduce" });
      context.setDefaultTimeout(5000);
      let gate = null, held = false, activeRequests = 0, failedWrites = 0;
      const faults = { write: false, read: false };
      await context.exposeBinding("__reviewStorage", async (_, area, method, data) => {
        activeRequests++;
        try {
          if (area === "sync" && method === "get" && gate) { held = true; await gate.promise; }
          if (area === "sync" && method === "get" && faults.read) throw new Error("Injected read failure");
          if (area === "sync" && method === "set" && faults.write) { failedWrites++; throw new Error("Injected write failure"); }
          return await { sync, local }[area][method](data);
        } finally { activeRequests--; }
      });
      await context.addInitScript(platform => {
        const area = name => Object.fromEntries(["get", "set", "remove"].map(method => [method, value => globalThis.__reviewStorage(name, method, value)]));
        const api = { storage: { sync: area("sync"), local: area("local") },
          runtime: { getURL: path => new URL(path, location.href).href },
          permissions: { getAll: async () => ({ data_collection: [] }) } };
        Object.defineProperty(globalThis, platform === "chrome" ? "chrome" : "browser", { configurable: true, value: api });
      }, platform);
      await context.route("**/*", route => route.request().url().startsWith(origin) ? route.continue() : route.abort());
      const errors = [];
      context.on("page", p => p.on("pageerror", error => errors.push(error.message)));
      async function page() {
        const p = await context.newPage(); await p.goto(`${origin}/${platform}/newtab.html`);
        await p.locator('[data-edit-link="alpha"]').waitFor({ state: "attached" });
        return p;
      }
      return { context, page, service, errors, sync, local, faults,
        current: async () => (await service.load(seed())).state,
        hold() { held = false; let release; const promise = new Promise(resolve => { release = resolve; }); gate = { promise, release }; },
        held: () => until(() => held),
        release() { const old = gate; gate = null; old?.release(); },
        async settled(p, predicate) {
          await until(predicate);
          await until(() => activeRequests === 0);
          await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        },
        failed: () => failedWrites > 0
      };
    }
    async function check(category, name, action) {
      if (group !== "all" && group !== category) return;
      const f = await fresh();
      try { await action(f); assert.deepEqual(f.errors, []); results.push({ platform, name, ok: true }); }
      catch (error) { results.push({ platform, name, ok: false, error: error.stack }); }
      finally { f.release(); await f.context.close(); }
      console.log(`${results.at(-1).ok ? "PASS" : "FAIL"} ${platform}: ${name}`);
      if (!results.at(-1).ok) console.log(results.at(-1).error);
    }
    try {
      await check("audit", "the lossless wallpaper retains size, alpha and colors in the browser renderer", async f => {
        const p = await f.page(), png = await readFile(join(sourceRoot, "images/default-background.png"));
        const result = await p.evaluate(async original => {
          const shown = document.documentElement.style.getPropertyValue("--bg-image");
          const source = shown.match(/^url\("([^"]+)"\)$/)?.[1];
          if (!source) return { shown, equal: false };
          async function decode(url) {
            const img = new Image(); img.src = url; await img.decode();
            const canvas = document.createElement("canvas");
            canvas.width = img.naturalWidth; canvas.height = img.naturalHeight;
            const ctx = canvas.getContext("2d"); ctx.drawImage(img, 0, 0);
            return { w: canvas.width, h: canvas.height, rgba: ctx.getImageData(0, 0, canvas.width, canvas.height).data };
          }
          const [a, b] = await Promise.all([decode(source), decode(original)]);
          let different = 0, maxTranslucentDelta = 0, opaqueOrAlphaChanged = false;
          for (let i = 0; i < a.rgba.length; i += 4) {
            const delta = Math.max(...[0, 1, 2].map(k => Math.abs(a.rgba[i + k] - b.rgba[i + k])));
            if (delta) different++;
            if (a.rgba[i + 3] !== b.rgba[i + 3] || (b.rgba[i + 3] === 255 && delta)) opaqueOrAlphaChanged = true;
            else maxTranslucentDelta = Math.max(maxTranslucentDelta, delta);
          }
          return { source, dimensions: [a.w, a.h, b.w, b.h], different, opaqueOrAlphaChanged, maxTranslucentDelta };
        }, "data:image/png;base64," + png.toString("base64"));
        assert.equal(result.source, "images/default-background.webp");
        assert.deepEqual(result.dimensions, [1472, 963, 1472, 963]);
        assert.equal(result.opaqueOrAlphaChanged, false);
        // The assets decode to identical straight RGBA. Canvas premultiplies
        // one translucent border column differently in Chromium's two decoders.
        assert.ok(result.different <= (platform === "chrome" ? 963 : 0), JSON.stringify(result));
        assert.ok(result.maxTranslucentDelta <= 1, JSON.stringify(result));
      });
      await check("audit", "a regular link opens natively and its folder survives an interrupted save", async f => {
        const p = await f.page();
        await f.context.route("https://example.com/alpha", r => r.fulfill({ contentType: "text/html", body: "Local destination" }));
        await p.locator(".content").dispatchEvent("wheel", { deltaX: 80, deltaY: 0, bubbles: true, cancelable: true });
        await p.locator('[data-folder="work"][aria-pressed="true"]').waitFor();
        f.hold(); // The closing document cannot finish its storage read.
        const prevented = await p.evaluate(() => {
          let cancelled;
          document.addEventListener("click", e => { cancelled = e.defaultPrevented; }, { once: true });
          document.querySelector('[data-open-link="alpha"]').click();
          return cancelled;
        });
        assert.equal(prevented, false, "a normal anchor must not wait for sync");
        await p.waitForURL("https://example.com/alpha");
        f.release();
        await f.service.update(seed(), s => { s.links.push({ id: "peer", title: "Peer", url: "https://example.org/new", folderId: "work" }); });
        await p.goto(`${origin}/${platform}/newtab.html`);
        await p.locator('[data-folder="work"][aria-pressed="true"]').waitFor();
        await idle(p);
        assert.equal((await f.current()).selectedFolderId, "work");
        assert.equal(await p.locator('[data-open-link="peer"]').count(), 1);
        // Once acknowledged, the local choice must not override another device on each restart.
        await f.service.update(seed(), s => { s.selectedFolderId = "personal"; });
        await p.reload();
        await p.locator('[data-folder="personal"][aria-pressed="true"]').waitFor();
      });
      await check("audit", "the folder manager is named and each card's first tab stop opens the site", async f => {
        const p = await f.page();
        assert.equal(await p.locator("#addFolderButton").getAttribute("aria-label"), "Manage folders");
        await p.locator("#settingsButton").focus(); await p.keyboard.press("Tab");
        assert.equal(await p.evaluate(() => document.activeElement.dataset.openLink), "alpha");
        await p.keyboard.press("Tab");
        assert.equal(await p.evaluate(() => document.activeElement.dataset.dragLink), "alpha");
      });
      await check("audit", "import uses one filename, compares counts, and rechecks a changed collection", async f => {
        const p = await f.page(), input = p.locator("#importBackupInput");
        await p.locator("#settingsButton").click(); await p.locator("#backupSettingsTab").click();
        assert.equal(await input.isVisible(), false, "the empty native filename must not contradict the preview");
        const choose = p.getByRole("button", { name: "Choose a JSON file" });
        const opened = p.waitForEvent("filechooser"); await choose.focus(); await p.keyboard.press("Enter");
        const incoming = seed(); incoming.links.pop(); incoming.folders.pop();
        const file = { name: "chosen.json", mimeType: "application/json", buffer: Buffer.from(serializeBackup(incoming)) };
        await (await opened).setFiles(file);
        await p.locator("#importPreview").waitFor();
        assert.match(await p.locator("#importPreviewSites").textContent(), /2.*1/);
        assert.match(await p.locator("#importPreviewFolders").textContent(), /2.*1/);
        assert.match(await p.locator("#importSelectedFile").textContent(), /chosen\.json/);
        await f.service.update(seed(), s => { s.links.push({ id: "new", title: "New", url: "https://example.org/added", folderId: "work" }); });
        await p.locator("#confirmImportButton").click();
        await until(async () => /3.*1/.test(await p.locator("#importPreviewSites").textContent()));
        assert.equal((await f.current()).links.length, 3);
        await p.locator("#cancelImportButton").click();
        await input.setInputFiles(file); await p.locator("#importPreview").waitFor();
        await f.service.update(seed(), s => { s.links[0].title = "Edited, same count"; });
        await p.locator("#confirmImportButton").click();
        await p.locator("#importError").waitFor();
        assert.equal((await f.current()).links[0].title, "Edited, same count");
        await p.locator("#confirmImportButton").click();
        await p.locator("#importPreview").waitFor({ state: "hidden" });
        assert.equal((await f.current()).links.length, 1);
      });
      await check("forms", "a pending site save cannot overwrite a reopened site or its draft", async f => {
        const p = await f.page();
        await p.locator('[data-edit-link="alpha"]').click();
        await p.locator("#linkTitle").fill("Alpha changed");
        f.hold();
        await p.locator("#linkSubmitButton").click();
        await f.held();
        await p.locator("#linkDialog .modal-header [data-close]").click();
        await p.locator('[data-edit-link="beta"]').click();
        await p.locator("#linkTitle").fill("Beta draft");
        f.release();
        await f.settled(p, async () => (await f.current()).links.some(s => s.title === "Alpha changed"));
        const saved = await f.current();
        assert.equal(saved.links.find(s => s.id === "alpha").title, "Alpha changed");
        assert.equal(saved.links.find(s => s.id === "beta").title, "Beta");
        assert.equal(saved.links.find(s => s.id === "beta").url, "https://example.org/beta");
        assert.equal(await p.locator("#linkDialog").evaluate(node => node.open), true);
        assert.equal(await p.locator("#linkTitle").inputValue(), "Beta draft");
        assert.equal(await p.locator("#linkFolder").inputValue(), "personal");
        assert.equal(await p.locator("#linkSubmitButton").isEnabled(), true);
        await p.locator("#linkSubmitButton").click();
        await p.locator("#linkDialog").waitFor({ state: "hidden" });
        assert.equal((await f.current()).links.find(s => s.id === "beta").title, "Beta draft");
      });
      await check("forms", "an old failed save cannot add errors to a new dialog", async f => {
        const p = await f.page();
        await p.locator('[data-edit-link="alpha"]').click();
        await p.locator("#linkTitle").fill("Alpha changed");
        f.hold();
        await p.locator("#linkSubmitButton").click(); await f.held();
        await p.locator("#linkDialog .modal-header [data-close]").click();
        await p.locator('[data-edit-link="beta"]').click();
        await p.locator("#linkTitle").fill("Beta draft");
        f.faults.write = true; f.release();
        await f.settled(p, f.failed);
        assert.equal(await p.locator("#linkFormError").isVisible(), false);
        assert.equal(await p.locator("#linkTitle").inputValue(), "Beta draft");
        assert.equal((await f.current()).links.find(s => s.id === "beta").title, "Beta");
      });
      await check("forms", "swipe autosave preserves the open site's chosen folder", async f => {
        const p = await f.page();
        await p.locator(".content").dispatchEvent("wheel", { deltaX: 80, deltaY: 0, bubbles: true, cancelable: true });
        await p.locator('[data-edit-link="alpha"]').click();
        await p.locator("#linkFolder").selectOption("personal");
        await f.settled(p, async () => (await f.current()).selectedFolderId === "work");
        assert.equal(await p.locator("#linkFolder").inputValue(), "personal");
        await p.locator("#linkSubmitButton").click();
        await p.locator("#linkDialog").waitFor({ state: "hidden" });
        assert.equal((await f.current()).links.find(s => s.id === "alpha").folderId, "personal");
      });
      await check("forms", "swipe autosave preserves inline rename text and focus", async f => {
        const p = await f.page();
        await p.locator(".content").dispatchEvent("wheel", { deltaX: 80, deltaY: 0, bubbles: true, cancelable: true });
        await p.locator("#addFolderButton").click();
        await p.locator('[data-rename-folder="work"]').click();
        const input = p.locator('[data-folder-rename-input="work"]');
        await input.fill("Work draft");
        await input.evaluate(node => node.setSelectionRange(2, 6));
        await f.settled(p, async () => (await f.current()).selectedFolderId === "work");
        assert.equal(await input.inputValue(), "Work draft");
        assert.deepEqual(await input.evaluate(node => [document.activeElement === node, node.selectionStart, node.selectionEnd]), [true, 2, 6]);
        await p.locator('[data-save-folder-rename="work"]').click();
        await until(async () => (await f.current()).folders.find(x => x.id === "work").name === "Work draft");
      });
      await check("forms", "failed inline rename restores focus and a keyboard-only retry", async f => {
        const p = await f.page();
        await p.locator("#addFolderButton").click();
        await p.locator('[data-rename-folder="work"]').click();
        const input = p.locator('[data-folder-rename-input="work"]');
        await input.fill("Work draft");
        await input.evaluate(node => node.setSelectionRange(2, 6));
        f.faults.write = true;
        await p.keyboard.press("Enter");
        await p.locator("#folderFormError").waitFor({ state: "visible" });
        assert.deepEqual(await input.evaluate(node => [node.value, node.disabled, document.activeElement === node, node.selectionStart, node.selectionEnd]),
          ["Work draft", false, true, 2, 6]);
        f.faults.write = false;
        await p.keyboard.press("Enter");
        await until(async () => (await f.current()).folders.find(x => x.id === "work").name === "Work draft");
      });
      await check("forms", "a rejected rename cannot refocus or mark a reopened folder dialog", async f => {
        const p = await f.page();
        await p.locator("#addFolderButton").click();
        await p.locator('[data-rename-folder="work"]').click();
        await p.locator('[data-folder-rename-input="work"]').fill("Old draft");
        f.hold();
        await p.keyboard.press("Enter"); await f.held();
        await p.locator("#folderDialog .modal-header [data-close]").click();
        await p.locator("#addFolderButton").click();
        await p.locator("#folderName").fill("New folder draft");
        f.faults.write = true; f.release();
        await f.settled(p, f.failed);
        assert.equal(await p.locator("#folderFormError").isVisible(), false);
        assert.equal(await p.locator("#folderName").evaluate(n => document.activeElement === n), true);
        assert.equal(await p.locator("#folderName").inputValue(), "New folder draft");
      });
      await check("backups", "export reads changes already saved by a different tab", async f => {
        const oldPage = await f.page(), newPage = await f.page();
        await newPage.locator("#addLinkButton").click();
        await newPage.locator("#linkTitle").fill("Gamma");
        await newPage.locator("#linkUrl").fill("https://example.net/gamma");
        await newPage.locator("#linkSubmitButton").click();
        await newPage.locator("#linkDialog").waitFor({ state: "hidden" });
        await oldPage.locator("#settingsButton").click();
        await oldPage.locator("#backupSettingsTab").click();
        const waiting = oldPage.waitForEvent("download");
        await oldPage.locator("#exportBackupButton").click();
        const download = await waiting;
        const contents = JSON.parse(await readFile(await download.path(), "utf8"));
        assert.deepEqual(contents.data.links.map(s => s.title), ["Gamma", "Alpha", "Beta"]);
      });
      await check("backups", "a failed export read reports an error without downloading defaults", async f => {
        const p = await f.page();
        await p.locator("#settingsButton").click();
        await p.locator("#backupSettingsTab").click();
        const downloads = [];
        p.on("download", download => downloads.push(download));
        f.faults.read = true;
        await p.locator("#exportBackupButton").click();
        await p.locator("#importError").waitFor({ state: "visible" });
        assert.equal(downloads.length, 0);
        assert.equal(await p.locator("#exportBackupButton").isEnabled(), true);
      });
      await check("backups", "a 500-site local legacy collection exports without writing or migrating", async f => {
        const p = await f.page(), legacy = largeLegacy();
        f.sync.data = {};
        f.local.data = { [STORAGE_KEYS.legacyState]: structuredClone(legacy) };
        await p.locator("#settingsButton").click();
        await p.locator("#backupSettingsTab").click();
        for (const area of [f.sync, f.local]) area.calls.length = 0;
        const [download] = await Promise.all([p.waitForEvent("download", { timeout: 5000 }), p.locator("#exportBackupButton").click()]);
        const backup = JSON.parse(await readFile(await download.path(), "utf8"));
        assert.deepEqual(backup.data.links, legacy.links);
        assert.deepEqual(f.local.data[STORAGE_KEYS.legacyState], legacy);
        for (const area of [f.sync, f.local]) assert.ok(area.calls.every(call => call.method === "get"));
      });
      await check("backups", "incomplete legacy data cannot be exported as a successful default backup", async f => {
        const p = await f.page(), legacy = makeArea();
        assert.equal((await releasedService({ syncArea: legacy, localArea: makeArea(), logger: null }).save(seed())).ok, true);
        legacy.data[STORAGE_KEYS.manifest].active.chunkKeys.forEach(key => delete legacy.data[key]);
        f.sync.data = structuredClone(legacy.data);
        const before = structuredClone(f.sync.data), downloads = [];
        p.on("download", download => downloads.push(download));
        await p.locator("#settingsButton").click();
        await p.locator("#backupSettingsTab").click();
        await p.locator("#exportBackupButton").click();
        await p.locator("#importError").waitFor({ state: "visible" });
        assert.equal(downloads.length, 0);
        assert.deepEqual(f.sync.data, before);
      });
      await check("backups", "a genuinely empty installation can export its default sites", async f => {
        const p = await f.page();
        f.sync.data = {};
        await p.reload();
        await p.locator('[data-edit-link="default-google"]').waitFor({ state: "attached" });
        await p.locator("#settingsButton").click();
        await p.locator("#backupSettingsTab").click();
        const pending = p.waitForEvent("download");
        await p.locator("#exportBackupButton").click();
        const document = JSON.parse(await readFile(await (await pending).path(), "utf8"));
        assert.equal(document.data.links.length, 5);
        assert.equal(document.data.links[0].id, "default-google");
      });
      await check("capacity", "oversized import explains the capacity limit and preserves current sites", async f => {
        const p = await f.page(), large = seed();
        large.links = Array.from({ length: 500 }, (_, i) => ({ id: `site-${i}`, title: `Example ${i}`,
          url: `https://example.com/${i}`, folderId: "work" }));
        await p.locator("#settingsButton").click();
        await p.locator("#backupSettingsTab").click();
        await p.locator("#importBackupInput").setInputFiles({ name: "large-backup.json", mimeType: "application/json", buffer: Buffer.from(serializeBackup(large)) });
        await p.locator("#confirmImportButton").click();
        await p.locator("#importError").waitFor({ state: "visible" });
        assert.match(await p.locator("#importError").textContent(), /sync space/i);
        assert.deepEqual((await f.current()).links.map(s => s.title), ["Alpha", "Beta"]);
        assert.equal(await p.locator("#confirmImportButton").isEnabled(), true);
      });
      await check("navigation", "a new selection in a stale tab wins on the first click", async f => {
        const first = await f.page(), second = await f.page();
        await first.locator('[data-folder="work"]').click(); await idle(first);
        await second.locator('[data-folder="personal"]').click(); await idle(second);
        assert.equal((await f.current()).selectedFolderId, "personal");
        assert.equal(await second.locator('[data-folder][aria-pressed="true"]').getAttribute("data-folder"), "personal");
      });
      await check("navigation", "a capacity-rejected folder choice stops retrying and releases the update guard", async f => {
        const p = await f.page(), normal = structuredClone(f.sync.data), old = makeArea();
        assert.ok((await releasedService({ syncArea: old, localArea: makeArea(), logger: null }).save(largeLegacy())).ok);
        f.sync.data = old.data;
        // A large collection alone no longer blocks navigation. Fill available
        // sync quota with legitimate, unrelated items to reject the small key.
        let remaining = 102400 - estimateSyncUsage(f.sync.data, {}).totalBytes;
        for (let n = 0; remaining > 24; n++) {
          const key = "other-" + n, size = Math.min(8000, remaining - key.length - 2);
          f.sync.data[key] = "x".repeat(size);
          remaining -= key.length + 2 + size;
        }
        await p.clock.install();
        await p.locator('[data-folder="work"]').click();
        await p.locator("#appStatus").waitFor({ state: "visible" });
        assert.match(await p.locator("#appStatus").textContent(), /sync space/i);
        await idle(p);
        assert.equal(await p.locator('[data-folder="work"]').getAttribute("aria-pressed"), "true");
        const reads = f.sync.calls.length;
        await p.clock.fastForward(61_000);
        assert.equal(f.sync.calls.length, reads);
        f.sync.data = normal;
        await p.locator('[data-folder="personal"]').click(); await idle(p);
        assert.equal((await f.current()).selectedFolderId, "personal");
      });
      await check("navigation", "a transient failure still retries the same choice after sync recovers", async f => {
        const p = await f.page();
        await p.clock.install();
        f.faults.write = true;
        await p.locator('[data-folder="work"]').click();
        await p.locator("#appStatus").waitFor({ state: "visible" });
        assert.equal(await p.evaluate(async () => (await import("./newtab.js")).updateSafety.getBlockReason()), "selection");
        f.faults.write = false;
        await p.clock.fastForward(61_000); await idle(p);
        assert.equal((await f.current()).selectedFolderId, "work");
      });
      await check("navigation", "an older deferred swipe cannot overwrite a newer selection", async f => {
        const first = await f.page(), second = await f.page();
        await first.locator(".content").dispatchEvent("wheel", { deltaX: 80, deltaY: 0, bubbles: true, cancelable: true });
        await second.locator('[data-folder="personal"]').click(); await idle(second);
        await idle(first);
        assert.equal((await f.current()).selectedFolderId, "personal");
      });
      await check("navigation", "a new explicit choice of the already-visible folder supersedes an older swipe", async f => {
        const first = await f.page(), second = await f.page();
        await first.locator(".content").dispatchEvent("wheel", { deltaX: 80, deltaY: 0, bubbles: true, cancelable: true });
        await second.locator('[data-folder="all"]').click();
        await idle(second); await idle(first);
        assert.equal((await f.current()).selectedFolderId, "all");
      });
      await check("navigation", "the last rapid local choice survives an in-flight save", async f => {
        const p = await f.page(); f.hold();
        await p.locator('[data-folder="work"]').click(); await f.held();
        await p.locator('[data-folder="personal"]').click();
        await p.locator('[data-folder="work"]').click();
        await p.locator('[data-folder="personal"]').click();
        f.release(); await idle(p);
        assert.equal((await f.current()).selectedFolderId, "personal");
        await p.reload(); await idle(p);
        assert.equal(await p.locator('[data-folder][aria-pressed="true"]').getAttribute("data-folder"), "personal");
      });
      await check("navigation", "a deferred selection cannot resurrect a deleted folder", async f => {
        const p = await f.page();
        await p.locator(".content").dispatchEvent("wheel", { deltaX: 80, deltaY: 0, bubbles: true, cancelable: true });
        assert.equal((await f.service.update(seed(), latest => ({
          ...latest, selectedFolderId: "all",
          folders: latest.folders.filter(folder => folder.id !== "work"),
          links: latest.links.map(site => site.folderId === "work" ? { ...site, folderId: "root" } : site)
        }))).ok, true);
        await idle(p);
        assert.equal((await f.current()).selectedFolderId, "all");
        assert.equal(await p.locator('[data-folder="work"]').count(), 0);
      });
      await check("navigation", "a deferred selection cannot reopen hidden All", async f => {
        const p = await f.page();
        await p.locator('[data-folder="work"]').click(); await idle(p);
        await p.locator(".content").dispatchEvent("wheel", { deltaX: -80, deltaY: 0, bubbles: true, cancelable: true });
        assert.equal((await f.service.update(seed(), latest => ({
          ...latest, showAllFolder: false, selectedFolderId: "work"
        }))).ok, true);
        await idle(p);
        assert.equal((await f.current()).selectedFolderId, "work");
        assert.equal(await p.locator('[data-folder="all"]').count(), 0);
      });
      await check("navigation", "saving a site in another tab supersedes an older swipe", async f => {
        const first = await f.page(), second = await f.page();
        await second.locator("#addLinkButton").click();
        await second.locator("#linkTitle").fill("New personal site");
        await second.locator("#linkUrl").fill("https://example.net/new");
        await second.locator("#linkFolder").selectOption("personal");
        await first.locator(".content").dispatchEvent("wheel", { deltaX: 80, deltaY: 0, bubbles: true, cancelable: true });
        await second.locator("#linkSubmitButton").click();
        await second.locator("#linkDialog").waitFor({ state: "hidden" });
        await idle(first);
        const state = await f.current();
        assert.equal(state.selectedFolderId, "personal");
        assert.equal(state.links.find(site => site.title === "New personal site").folderId, "personal");
      });
      await check("navigation", "deferred folder reveal cannot steal newer keyboard focus", async f => {
        const p = await f.page();
        await p.evaluate(() => {
          document.querySelector('[data-folder="work"]').click();
          document.querySelector('[data-folder="personal"]').focus();
        });
        await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        assert.equal(await p.evaluate(() => document.activeElement?.dataset.folder), "personal");
        await p.keyboard.press("Enter");
        await idle(p);
        assert.equal((await f.current()).selectedFolderId, "personal");
      });
    } finally { await browser.close(); }
  }
} finally {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await writeFile(join(output, "report.json"), JSON.stringify(results, null, 2));
  console.log(`Report: ${output}/report.json`);
}
if (!results.length || results.some(result => !result.ok)) process.exitCode = 1;
