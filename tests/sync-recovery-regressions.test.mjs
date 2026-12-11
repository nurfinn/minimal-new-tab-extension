import assert from "node:assert/strict";
import test from "node:test";
import { createStorageService, STORAGE_KEYS } from "../storage-service.mjs";
import { FEATURE_KEYS, estimateSyncUsage } from "../feature-generation.mjs";
import { SYNC_RECORDS } from "../sync-records.mjs";
import { buildImportedState, parseBackupText, serializeBackup } from "../backup-service.mjs";
import { createStorageService as published16 } from "./fixtures/published-v1.6/storage-service.mjs";
import { makeArea, makeState } from "./helpers/feature-storage-fixtures.mjs";

const defaults = () => makeState({ emoji: "", showAllFolder: true, selectedFolderId: "all" });
const site = { id: "new-1", title: "Added", url: "https://added.example/", folderId: "work", emoji: "🌿" };
const siteKey = SYNC_RECORDS.site + site.id;
const store = (syncArea, localArea = makeArea(), factory = createStorageService) =>
  factory({ syncArea, localArea, lockManager: null, logger: null });
const add = state => { state.links.unshift({ ...site }); };
const remove = state => { state.links = state.links.filter(link => link.id !== site.id); };
const preference = state => { state.shortcutsEnabled = !state.shortcutsEnabled; };
async function write(service, change, options) {
  const result = await service.update(defaults(), change, options);
  assert.equal(result.ok, true, result.error);
}
async function exported(sync, local) {
  const result = await store(sync, local).readForExport(defaults());
  assert.equal(result.ok, true, result.error);
  return result.state.links;
}
async function withAddition() {
  const sync = makeArea();
  assert.ok((await store(sync).save(defaults())).ok);
  await write(store(sync), add);
  return sync;
}

async function interruptedFirstWrite(includeFeatures = false) {
  let fail = true;
  const local = makeArea(), sync = makeArea({}, { beforeSet(items, area) {
    if (!fail || !Object.hasOwn(items, STORAGE_KEYS.manifest)) return;
    fail = false;
    area.data[siteKey] = structuredClone(items[siteKey]);
    if (includeFeatures) area.data[FEATURE_KEYS.manifest] = structuredClone(items[FEATURE_KEYS.manifest]);
    throw Error("connection lost after applying part of the first publication");
  } });
  assert.equal((await store(sync, local).update(defaults(), add)).error, "write-failed");
  assert.ok(sync.data[siteKey]);
  assert.ok(!sync.data[STORAGE_KEYS.manifest]);
  return { sync, local };
}

for (const features of [false, true]) {
  test("a partial first publication can be retried after restart, with feature head: " + features, async () => {
    const { sync, local } = await interruptedFirstWrite(features);
    await write(store(sync, local), add);
    assert.deepEqual(await exported(sync, local), [site, ...defaults().links]);
    assert.equal(local.data[STORAGE_KEYS.pendingSyncWrites], undefined);
  });
}
test("a retry from the Add form uses a fresh ID, not a duplicate from the failed publication", async () => {
  const { sync, local } = await interruptedFirstWrite(true);
  const before = structuredClone(sync.data);
  assert.equal((await store(sync, local).readForExport(defaults())).ok, false);
  assert.deepEqual(sync.data, before);
  const retry = { ...site, id: "retry-id" };
  await write(store(sync, local), state => { state.links.unshift(retry); });
  assert.deepEqual(await exported(sync, local), [retry, ...defaults().links]);
});
test("the first publication receipt never claims foreign or changed records", async () => {
  for (const mode of ["other profile", "other site", "changed value"]) {
    const { sync, local } = await interruptedFirstWrite();
    if (mode === "other site") sync.data[SYNC_RECORDS.site + "foreign"] = structuredClone(sync.data[siteKey]);
    if (mode === "changed value") sync.data[siteKey].site.title = "Remote";
    const before = structuredClone(sync.data);
    const current = store(sync, mode === "other profile" ? makeArea() : local);
    assert.equal((await current.update(defaults(), preference)).ok, false);
    assert.equal((await current.readForExport(defaults())).ok, false);
    assert.deepEqual(sync.data, before);
  }
});
test("a delayed individual key cannot silently truncate export, even after an unrelated write", async () => {
  const sync = await withAddition();
  const delayed = sync.data[siteKey];
  delete sync.data[siteKey];
  const expected = [site, ...defaults().links];
  assert.deepEqual(await exported(sync), expected);
  await write(store(sync), preference);
  assert.deepEqual(await exported(sync), expected);
  sync.data[siteKey] = delayed;
  assert.deepEqual(await exported(sync), expected);
});
test("a confirmed delete wins over a delayed mirror even after more edits and restart", async () => {
  const sync = await withAddition(), stale = structuredClone(sync.data);
  await write(store(sync), remove);
  await write(store(sync), preference);
  for (const [key, value] of Object.entries(stale)) {
    if (key.startsWith(STORAGE_KEYS.chunkPrefix) || key === STORAGE_KEYS.manifest) sync.data[key] = value;
  }
  assert.deepEqual(await exported(sync), defaults().links);
});
test("a null removal arriving ahead of its batch survives cleanup and a stale head", async () => {
  const sync = await withAddition(), stale = structuredClone(sync.data);
  sync.data[siteKey] = null;
  await write(store(sync), preference);
  for (const [key, value] of Object.entries(stale)) {
    if (key.startsWith(STORAGE_KEYS.chunkPrefix) || key === STORAGE_KEYS.manifest) sync.data[key] = value;
  }
  assert.deepEqual(await exported(sync), defaults().links);
});
test("a late original key does not reverse a delete made from the mirror; an explicit restore still works", async () => {
  const sync = await withAddition(), delayed = sync.data[siteKey];
  delete sync.data[siteKey];
  await write(store(sync), remove);
  sync.data[siteKey] = delayed;
  assert.deepEqual(await exported(sync), defaults().links);
  const links = [{ ...site, title: "Restored" }, ...defaults().links];
  await write(store(sync), state => { state.links = links; }, { replaceCollection: true });
  assert.deepEqual(await exported(sync), links);
});
test("two independent deletes that pack the same prior receipt keep all three deletions", async () => {
  const sync = await withAddition();
  await write(store(sync), remove);
  const a = makeArea(sync.data), b = makeArea(sync.data);
  await write(store(a), s => { s.links.shift(); });
  await write(store(b), s => { s.links.pop(); });
  for (const [k, v] of Object.entries(b.data)) if (k.startsWith(SYNC_RECORDS.removed)) a.data[k] = v;
  assert.deepEqual(await exported(a), []);
});
for (const readsBetweenWrites of [false, true]) {
  test("1.6 deletion survives multiple 1.6 writes, intervening export: " + readsBetweenWrites, async () => {
    const sync = await withAddition();
    const old = store(sync, makeArea(), published16);
    await write(old, remove);
    if (readsBetweenWrites) assert.deepEqual(await exported(sync), defaults().links);
    for (let n = 0; n < 3; n++) await write(old, preference);
    assert.deepEqual(await exported(sync), defaults().links);
    await write(store(sync), preference);
    assert.deepEqual(await exported(sync), defaults().links);
  });
}
test("a 1.6 preference write cannot discard a parallel addition absent from its modern parent", async () => {
  const sync = makeArea();
  assert.ok((await store(sync).save(defaults())).ok);
  const other = makeArea(sync.data);
  await write(store(other), add);
  await write(store(sync, makeArea(), published16), preference);
  sync.data[siteKey] = other.data[siteKey];
  assert.deepEqual(await exported(sync), [site, ...defaults().links]);
});
test("a stale, unrelated addition delivered after two 1.6 writes is not discarded with its modern snapshot", async () => {
  const sync = makeArea();
  assert.ok((await store(sync).save(defaults())).ok);
  const other = makeArea(sync.data);
  await write(store(other), add);
  const old = store(sync, makeArea(), published16);
  await write(old, preference);
  await write(old, preference);
  // The modern head lost the conflict, but its independent record and
  // immutable chunks were delivered after the old writer finished.
  for (const key of [...other.data[STORAGE_KEYS.manifest].active.chunkKeys, siteKey]) sync.data[key] = other.data[key];
  assert.deepEqual(await exported(sync), [site, ...defaults().links]);
  await write(store(sync), preference);
  assert.deepEqual(await exported(sync), [site, ...defaults().links]);
});
test("explicit JSON replacement reuses an ID with its imported values after a 1.6 deletion", async () => {
  const sync = await withAddition();
  await write(store(sync, makeArea(), published16), remove);
  const restored = { ...site, title: "Restored", url: "https://restored.example/", folderId: "personal", emoji: "🎉" };
  const links = [restored, ...defaults().links];
  const file = parseBackupText(serializeBackup({ ...defaults(), links }));
  assert.ok(file.ok);
  await write(store(sync), state => buildImportedState(state, file.data), { replaceCollection: true });
  assert.deepEqual(await exported(sync), links);
});
test("a near-limit accepted import can spend its edit reserve without exceeding a real quota", async () => {
  const sync = makeArea({}, { beforeSet(items, area) {
    const usage = estimateSyncUsage(area.data, items);
    if (usage.totalBytes > 102400 || usage.itemCount > 512 || usage.maxItemBytes > 8192) throw Error("sync quota");
  } });
  const links = Array.from({ length: 417 }, (_, i) => ({
    id: "site-" + i, title: "My site", url: "https://example.com/site-" + i, folderId: "work"
  }));
  await write(store(sync), state => { state.links = links; }, { replaceCollection: true });
  await write(store(sync), state => { state.links[0].title = "Hi site"; });
  assert.deepEqual(await exported(sync), [{ ...links[0], title: "Hi site" }, ...links.slice(1)]);
  const before = structuredClone(sync.data);
  const enlarged = await store(sync).update(defaults(), state => {
    for (const link of state.links) link.title = "X".repeat(500);
  });
  assert.equal(enlarged.error, "capacity-exceeded");
  assert.deepEqual(sync.data, before);
});
