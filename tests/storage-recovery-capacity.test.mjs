import test from "node:test";
import assert from "node:assert/strict";
import { createStorageService, STORAGE_KEYS } from "../storage-service.mjs";
import { estimateSyncUsage, FEATURE_KEYS } from "../feature-generation.mjs";
import { createStorageService as releasedService } from "./fixtures/published-v1.6/storage-service.mjs";
import { corePayload, makeArea, makeState, seedCore } from "./helpers/feature-storage-fixtures.mjs";

const collection = count => ({ ...makeState({ emoji: "", showAllFolder: true }),
  links: Array.from({ length: count }, (_, i) => ({ id: `site-${i}`, title: `Example ${i}`,
    url: `https://example.com/${i}`, folderId: "work" })) });
const service = (syncArea, localArea) => createStorageService({ syncArea, localArea, logger: null });
function limitedArea(hooks = {}) {
  return makeArea({}, { ...hooks, async beforeSet(items, area) {
    const usage = estimateSyncUsage(area.data, items);
    if (usage.totalBytes > 102400 || usage.itemCount > 512 || usage.maxItemBytes > 8192) throw new Error("Browser sync quota");
    await hooks.beforeSet?.(items, area);
  } });
}
const core = area => {
  const head = area.data[STORAGE_KEYS.manifest].active;
  return JSON.parse(head.chunkKeys.map(key => area.data[key]).join(""));
};

for (const interruption of ["backup", "heads", "cleanup"]) {
  test(`restart after normal publication interruption at ${interruption} reclaims only owned chunks`, async () => {
    let interrupt = false, hit = false;
    function stop() { hit = true; throw new Error("Interrupted"); }
    const area = limitedArea({
      afterSet(items) {
        if (interrupt && Object.hasOwn(items, interruption === "backup" ? STORAGE_KEYS.backupManifest : STORAGE_KEYS.manifest)
          && interruption !== "cleanup") stop();
      },
      beforeRemove() { if (interrupt && interruption === "cleanup") stop(); }
    }), local = makeArea(), state = collection(10);
    const foreign = { [STORAGE_KEYS.chunkPrefix + "other-device:0"]: "in flight",
      [FEATURE_KEYS.chunkPrefix + "other-device:0"]: "in flight" };
    for (const emoji of ["🚀", "🎉"]) {
      state.links[0].emoji = emoji;
      assert.equal((await service(area, local).save(state)).ok, true);
    }
    Object.assign(area.data, foreign);
    interrupt = true;
    state.links[0].emoji = "🌿";
    await service(area, local).save(state);
    assert.equal(hit, true);
    interrupt = false;
    const expected = interruption === "backup" ? "🎉" : "🌿";
    assert.equal((await service(area, local).load(state)).state.links[0].emoji, expected);
    assert.equal((await service(area, local).update(state, draft => { draft.links[0].title = "After restart"; })).ok, true);
    const referenced = new Set([STORAGE_KEYS.manifest, STORAGE_KEYS.backupManifest, FEATURE_KEYS.manifest, FEATURE_KEYS.backupManifest]
      .flatMap(key => [area.data[key].active, area.data[key].previous].flatMap(desc => desc?.chunkKeys ?? [])));
    const remaining = Object.keys(area.data).filter(key => key.startsWith(STORAGE_KEYS.chunkPrefix) || key.startsWith(FEATURE_KEYS.chunkPrefix));
    assert.deepEqual(new Set(remaining), new Set([...referenced, ...Object.keys(foreign)]));
    for (const [key, bytes] of Object.entries(foreign)) assert.equal(area.data[key], bytes);
    const restored = await service(area, local).load(state);
    assert.equal(restored.state.links[0].emoji, expected);
    assert.equal(restored.state.links.length, 10);
    assert.equal(local.data[STORAGE_KEYS.pendingSyncWrites], undefined);
  });
}

test("a confirmed backup reads a large local legacy collection without migrating it", async () => {
  const state = collection(500), sync = limitedArea(), local = makeArea({ [STORAGE_KEYS.legacyState]: state });
  assert.equal((await service(sync, local).load(collection(0))).source, "migration-error");
  for (const area of [sync, local]) area.calls.length = 0;
  const snapshot = await service(sync, local).readForExport(collection(0));
  assert.equal(snapshot.ok, true);
  assert.deepEqual(snapshot.state.links, state.links);
  assert.deepEqual(local.data[STORAGE_KEYS.legacyState], state);
  for (const area of [sync, local]) assert.ok(area.calls.every(call => call.method === "get"));
});

test("an oversized local legacy collection can be reduced without replacing it on failure", async () => {
  const state = collection(500), sync = limitedArea(), local = makeArea({ [STORAGE_KEYS.legacyState]: state });
  const store = service(sync, local);
  assert.equal((await store.update(collection(0), draft => { draft.links[0].title = "Edited"; })).error, "capacity-exceeded");
  assert.deepEqual(local.data[STORAGE_KEYS.legacyState], state);
  assert.deepEqual(sync.data, {});
  assert.equal((await store.update(collection(0), draft => { draft.selectedFolderId = "personal"; })).ok, true);
  assert.deepEqual(local.data[STORAGE_KEYS.legacyState], state);
  assert.equal((await store.update(collection(0), draft => { draft.links = draft.links.slice(0, 25); })).ok, true);
  assert.equal(local.data[STORAGE_KEYS.legacyState], undefined);
  assert.deepEqual((await service(sync, local).load(collection(0))).state.links, state.links.slice(0, 25));
});

test("exporting unmarked inline emoji never bootstraps a feature generation", async () => {
  const sync = makeArea(), local = makeArea(), state = makeState();
  await seedCore(sync, corePayload(state));
  const result = await service(sync, local).readForExport(collection(0));
  assert.equal(result.ok, true);
  assert.deepEqual(result.state.links, state.links);
  for (const area of [sync, local]) assert.ok(area.calls.every(call => call.method === "get"));
});

for (const scenario of ["empty", "unreadable legacy", "invalid legacy", "feature without core", "core chunks without head"]) {
  test(`read-only export distinguishes ${scenario} from a valid collection`, async () => {
    const sync = makeArea(scenario === "feature without core" ? { [FEATURE_KEYS.manifest]: {} }
      : scenario === "core chunks without head" ? { [STORAGE_KEYS.chunkPrefix + "in-flight:0"]: "partial" } : {});
    const local = makeArea(scenario === "invalid legacy" ? { [STORAGE_KEYS.legacyState]: {} } : {}, {
      beforeGet(key) { if (scenario === "unreadable legacy" && key === STORAGE_KEYS.legacyState) throw new Error("Local storage unavailable"); }
    });
    const result = await service(sync, local).readForExport(collection(2));
    assert.equal(result.ok, scenario === "empty");
    if (result.ok) assert.equal(result.state.links.length, 2);
    for (const area of [sync, local]) assert.ok(area.calls.every(call => call.method === "get"));
  });
}

test("failed staged writes remain recoverable after repeated restarts", async () => {
  let fail = false;
  const area = limitedArea({ beforeSet(items) {
    if (fail && Object.hasOwn(items, STORAGE_KEYS.manifest)) throw new Error("Transient head failure");
  } }), local = makeArea(), state = collection(80);
  assert.equal((await service(area, local).save(state)).ok, true);
  fail = true;
  for (let i = 0; i < 12; i++) {
    state.links[0].title = `Rejected ${i}`;
    assert.equal((await service(area, local).save(state)).ok, false);
    assert.equal((await service(area, local).load(state)).state.links[0].title, "Example 0");
  }
  fail = false;
  const renamed = await service(area, local).update(state, current => { current.links[0].title = "Recovered"; });
  assert.equal(renamed.ok, true);
  const deleted = await service(area, local).update(state, current => { current.links.pop(); });
  assert.equal(deleted.ok, true);
  assert.equal((await service(area, local).load(state)).state.links.length, 79);
  assert.ok(estimateSyncUsage(area.data, {}).totalBytes < 40000);
});

test("recovery preserves foreign staged core and feature chunks", async () => {
  const area = limitedArea(), local = makeArea();
  assert.equal((await service(area, local).save(collection(80))).ok, true);
  const foreign = {
    [STORAGE_KEYS.chunkPrefix + "another-device:0"]: "remote pending core",
    [FEATURE_KEYS.chunkPrefix + "another-device:0"]: "remote pending features"
  };
  Object.assign(area.data, foreign);
  assert.equal((await service(area, local).update(collection(80), current => { current.links[0].title = "Changed"; })).ok, true);
  for (const [key, value] of Object.entries(foreign)) assert.equal(area.data[key], value);
});

test("an accepted 300-site collection stays editable and deletable across restarts", async () => {
  const area = limitedArea(), local = makeArea(), state = collection(300);
  assert.equal((await service(area, local).save(state)).ok, true);
  for (let i = 0; i < 6; i++) {
    assert.equal((await service(area, local).update(state, current => { current.links[0].title = `Changed ${i}`; })).ok, true);
    assert.equal((await service(area, local).load(state)).state.links[0].title, `Changed ${i}`);
  }
  assert.equal((await service(area, local).update(state, current => { current.links.pop(); })).ok, true);
  assert.equal((await service(area, local).load(state)).state.links.length, 299);
});

test("a collection too large for a later edit is rejected before replacing valid data", async () => {
  const area = limitedArea(), local = makeArea(), initial = collection(2);
  initial.links[0].emoji = "🗺️";
  initial.background = { type: "image", value: "data:image/png;base64,YWJjZA==", overlay: 12, overlayColor: "#141026" };
  assert.equal((await service(area, local).save(initial)).ok, true);
  const before = structuredClone(area.data), wallpaper = structuredClone(local.data[STORAGE_KEYS.localBackground]);
  const rejected = await service(area, local).save(collection(500));
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, "capacity-exceeded");
  assert.deepEqual(area.data, before);
  assert.deepEqual(local.data[STORAGE_KEYS.localBackground], wallpaper);
  assert.equal((await service(area, local).load(initial)).state.links[0].emoji, "🗺️");
});

test("a fresh oversized collection does not leave partially initialized data", async () => {
  const area = limitedArea(), local = makeArea();
  const result = await service(area, local).save(collection(500));
  assert.equal(result.ok, false);
  assert.equal(result.error, "capacity-exceeded");
  assert.deepEqual(area.data, {});
});

test("a large collection from the old writer can be safely reduced", async () => {
  const area = limitedArea(), local = makeArea(), state = collection(500);
  assert.equal((await releasedService({ syncArea: area, localArea: local, logger: null }).save(state)).ok, true);
  const reduced = await service(area, local).update(state, current => { current.links = current.links.slice(0, 300); });
  assert.equal(reduced.ok, true);
  assert.equal((await service(area, local).load(state)).state.links.length, 300);
  assert.equal((await service(area, local).update(state, current => { current.links.pop(); })).ok, true);
});

test("a two-snapshot 1.6 collection can shrink before its first protected-feature write", async () => {
  const area = limitedArea(), local = makeArea(), state = collection(300);
  const old = releasedService({ syncArea: area, localArea: local, logger: null });
  assert.equal((await old.save(state)).ok, true);
  state.links[0].title = "Saved by 1.6";
  assert.equal((await old.save(state)).ok, true);
  assert.equal(area.data[FEATURE_KEYS.manifest], undefined);
  const reduced = await service(area, local).update(state, current => { current.links.pop(); });
  assert.equal(reduced.ok, true);
  const loaded = await service(area, local).load(state);
  assert.equal(loaded.state.links.length, 299);
  assert.equal(loaded.state.links[0].title, "Saved by 1.6");
  assert.ok(area.data[FEATURE_KEYS.manifest]);
});

for (const writerName of ["current", "published 1.6"]) for (const phase of ["backup", "head", "readback", "remove"]) {
  test(`interrupted ${writerName} capacity compaction at ${phase} preserves the last confirmed collection`, async () => {
    let enabled = false, readFailure = false, triggered = false;
    const area = limitedArea({
      beforeSet(items) {
        if (!enabled) return;
        const compact = key => items[key]?.active && items[key].previous === null;
        if ((phase === "backup" && compact(STORAGE_KEYS.backupManifest)) ||
            (phase === "head" && compact(STORAGE_KEYS.manifest))) { triggered = true; throw new Error("Compaction interrupted"); }
      },
      afterSet(items) {
        if (enabled && phase === "readback" && items[STORAGE_KEYS.manifest]?.previous === null) { triggered = true; readFailure = true; }
      },
      beforeGet() { if (readFailure) throw new Error("Read unavailable"); },
      beforeRemove() { if (enabled && phase === "remove") { triggered = true; throw new Error("Removal unavailable"); } }
    }), local = makeArea(), state = collection(300);
    const writer = writerName === "current" ? service(area, local)
      : releasedService({ syncArea: area, localArea: local, logger: null });
    assert.equal((await writer.save(state)).ok, true);
    state.links[0].title = "Last confirmed";
    assert.equal((await writer.save(state)).ok, true);
    enabled = true;
    const failed = await service(area, local).update(state, current => { current.links[0].title = "Not confirmed"; });
    assert.equal(failed.ok, false);
    assert.equal(triggered, true);
    if (writerName === "published 1.6") assert.equal(area.data[FEATURE_KEYS.manifest], undefined);
    enabled = false; readFailure = false;
    assert.equal((await service(area, local).load(state)).state.links[0].title, "Last confirmed");
    assert.equal(core(area).sites["site-0"].title, "Last confirmed");
    assert.equal((await service(area, local).update(state, current => { current.links.pop(); })).ok, true);
  });
}

for (const damage of ["missing chunks", "corrupt payload", "unknown manifest"]) {
  test(`unreadable 1.6 data (${damage}) is not a successful default snapshot`, async () => {
    const area = limitedArea(), local = makeArea(), state = collection(2);
    assert.equal((await releasedService({ syncArea: area, localArea: local, logger: null }).save(state)).ok, true);
    const head = area.data[STORAGE_KEYS.manifest];
    if (damage === "missing chunks") head.active.chunkKeys.forEach(key => delete area.data[key]);
    if (damage === "corrupt payload") area.data[head.active.chunkKeys[0]] = "corrupted";
    if (damage === "unknown manifest") head.storageVersion = 99;
    const before = structuredClone(area.data);
    const loaded = await service(area, local).load(collection(0));
    assert.equal(loaded.ok, false);
    assert.equal(loaded.writable, false);
    assert.equal((await service(area, local).update(collection(0), current => current)).ok, false);
    assert.deepEqual(area.data, before);
  });
}

test("capacity compaction never removes the active snapshot before a replacement is verified", async () => {
  let capture = false;
  const snapshots = [];
  const area = limitedArea({ afterSet(_, area) { if (capture) snapshots.push(structuredClone(area.data)); },
    beforeRemove(keys, area) {
      if (!capture) return;
      const active = area.data[STORAGE_KEYS.manifest].active.chunkKeys;
      assert.equal(keys.some(key => active.includes(key)), false);
    }
  }), local = makeArea(), state = collection(300);
  assert.equal((await service(area, local).save(state)).ok, true);
  state.links[0].title = "Second";
  assert.equal((await service(area, local).save(state)).ok, true);
  capture = true;
  assert.equal((await service(area, local).update(state, current => { current.links[0].title = "Third"; })).ok, true);
  for (const snapshot of snapshots) {
    const loaded = await service(makeArea(snapshot), local).load(state);
    assert.equal(loaded.ok, true);
    assert.equal(loaded.state.links.length, 300);
    assert.ok(["Second", "Third"].includes(loaded.state.links[0].title));
  }
});

test("unknown recovery metadata is preserved without publishing a new collection", async () => {
  const area = limitedArea(), local = makeArea(), state = collection(80);
  assert.equal((await service(area, local).save(state)).ok, true);
  const before = structuredClone(area.data);
  const future = { version: 2, chunkKeys: ["future-data"] };
  local.data[STORAGE_KEYS.pendingSyncWrites] = structuredClone(future);
  assert.equal((await service(area, local).update(state, current => { current.links[0].title = "Changed"; })).ok, false);
  assert.deepEqual(area.data, before);
  assert.deepEqual(local.data[STORAGE_KEYS.pendingSyncWrites], future);
});

test("a failed local recovery journal write stops before any sync staging", async () => {
  const area = limitedArea(), local = makeArea({}, { beforeSet() { throw new Error("Local write unavailable"); } });
  assert.equal((await service(area, local).save(collection(80))).ok, false);
  assert.deepEqual(area.data, {});
});

test("large protected emoji collections survive compaction of both layers", async () => {
  const area = limitedArea(), local = makeArea(), state = collection(180);
  state.showAllFolder = false;
  state.links.forEach(site => { site.emoji = "🗺️"; });
  assert.equal((await service(area, local).save(state)).ok, true);
  for (const emoji of ["🚀", "🎉", "🌿", "🗺️"]) {
    assert.equal((await service(area, local).update(state, current => { current.links[0].emoji = emoji; })).ok, true);
    const loaded = await service(area, local).load(state);
    assert.equal(loaded.state.links[0].emoji, emoji);
    assert.equal(loaded.state.links[179].emoji, "🗺️");
    assert.equal(loaded.state.showAllFolder, false);
  }
});

test("an unread recovery journal is not discarded by a later successful local read", async () => {
  let fail = false;
  const area = limitedArea(), local = makeArea({}, { beforeGet() {
    if (fail) { fail = false; throw new Error("Transient local read failure"); }
  } }), state = collection(80);
  assert.equal((await service(area, local).save(state)).ok, true);
  const pendingKey = STORAGE_KEYS.chunkPrefix + "previous-attempt:0";
  area.data[pendingKey] = "old staged bytes";
  local.data[STORAGE_KEYS.pendingSyncWrites] = { version: 1, chunkKeys: [pendingKey] };
  const before = structuredClone(local.data);
  fail = true;
  assert.equal((await service(area, local).update(state, current => { current.links[0].title = "Changed"; })).ok, false);
  assert.deepEqual(local.data, before);
  assert.equal(core(area).sites["site-0"].title, "Example 0");
});
