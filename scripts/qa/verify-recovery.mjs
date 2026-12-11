import assert from "node:assert/strict";
import { serializeBackup } from "../../backup-service.mjs";
import { STORAGE_KEYS } from "../../storage-service.mjs";
import { SYNC_RECORDS } from "../../sync-records.mjs";
import { makeArea, makeState } from "../../tests/helpers/feature-storage-fixtures.mjs";
import { createStorageService as published16 } from "../../tests/fixtures/published-v1.6/storage-service.mjs";

// Executed only in the two disposable, unsigned-in extension profiles.
export async function verifyRecovery(a, b, { ready, reload, restore, raw, backup, count, platform }) {
  const checks = [];
  const passed = name => { checks.push(name); console.log("PASS", platform, name); };
  const initial = makeState({ emoji: "", showAllFolder: true, selectedFolderId: "all" });
  const site = { id: "added", title: "Added", url: "https://added.invalid/", folderId: "work", emoji: "🌿" };
  const key = SYNC_RECORDS.site + site.id;
  const expected = [site, ...initial.links];
  assert.equal(await a.run("interruptFirstAdd", { initial, site }), "write-failed");
  const cut = await raw(a);
  assert.ok(cut[key] && !cut[STORAGE_KEYS.manifest]);
  await reload(a);
  assert.equal(await a.run("retryFirstAdd", { initial, site }), "saved");
  await reload(a);
  assert.deepEqual((await backup(a)).links, expected);
  passed("interrupted first add, restart and retry");

  const full = await raw(a), pending = { ...full };
  delete pending[key];
  await restore(a, pending); await reload(a);
  assert.deepEqual((await backup(a)).links, expected);
  await restore(a, full); await reload(a);
  assert.deepEqual((await backup(a)).links, expected);
  passed("JSON export before and after a late site key");

  // Replay actual snapshots produced by the unchanged published 1.6 module.
  const syncArea = makeArea(full);
  const old = published16({ syncArea, localArea: makeArea(), lockManager: null, logger: null });
  assert.ok((await old.update(initial, s => { s.links = s.links.filter(link => link.id !== site.id); })).ok);
  const removed = structuredClone(syncArea.data);
  assert.ok((await old.update(initial, s => { s.shortcutsEnabled = false; })).ok);
  await restore(a, syncArea.data); await reload(a);
  assert.deepEqual((await backup(a)).links, initial.links);
  passed("1.6 delete followed by a second 1.6 save");

  await restore(a, removed); await reload(a);
  const links = [{ ...site, title: "Restored", url: "https://restored.invalid/", folderId: "personal", emoji: "🎉" }, ...initial.links];
  await a.run("importJson", serializeBackup({ ...initial, links })); await ready(a);
  await reload(a);
  assert.deepEqual((await backup(a)).links, links);
  passed("JSON replacement of a previously deleted site ID");

  const large = Array.from({ length: 417 }, (_, i) => ({
    id: "site-" + i, title: "My site", url: "https://example.com/site-" + i, folderId: "work"
  }));
  await b.run("importJson", serializeBackup({ ...initial, links: large })); await ready(b);
  assert.equal(await count(b), 417);
  await b.run("renameSite", { id: "site-0", title: "Hi site" }); await ready(b);
  await reload(b);
  assert.deepEqual((await backup(b)).links, [{ ...large[0], title: "Hi site" }, ...large.slice(1)]);
  passed("417-site UI import, rename, reload and export");
  return checks;
}
