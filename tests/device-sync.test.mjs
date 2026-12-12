import test from "node:test";
import assert from "node:assert/strict";
import { createStorageService, STORAGE_KEYS, onCollectionChanged } from "../storage-service.mjs";
import { SYNC_RECORDS } from "../sync-records.mjs";
import { estimateSyncUsage } from "../feature-generation.mjs";
import { createStorageService as oldWriter } from "./fixtures/published-v1.6/storage-service.mjs";
import { makeArea, makeState } from "./helpers/feature-storage-fixtures.mjs";

const base = () => ({ ...makeState({ showAllFolder: true, selectedFolderId: "all" }),
  links: Array.from({ length: 42 }, (_, n) => ({ id: "site-" + n, title: "Site " + n,
    url: "https://fixture.invalid/" + n, folderId: n % 2 ? "personal" : "work" })) });
const store = sync => createStorageService({ syncArea: sync, localArea: makeArea(), lockManager: null, logger: null });
const add = id => state => { state.links.unshift({ id, title: id, url: "https://new.invalid/" + id, folderId: "work", emoji: "🌿" }); };
const choose = state => { state.selectedFolderId = "personal"; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function deliver(target, initial, replica, model) {
  for (const key of new Set([...Object.keys(initial), ...Object.keys(replica)])) {
    if (same(initial[key], replica[key])) continue;
    if (model === "server-first" && !same(target[key], initial[key])) continue;
    if (Object.hasOwn(replica, key)) target[key] = structuredClone(replica[key]);
    else delete target[key];
  }
}
async function seed() {
  const area = makeArea();
  assert.equal((await store(area).save(base())).ok, true);
  return area.data;
}
async function edit(area, fn) {
  const result = await store(area).update(base(), fn);
  assert.equal(result.ok, true, result.error);
}
async function confirmed(area) {
  const result = await store(area).readForExport(base());
  assert.equal(result.ok, true, result.error);
  return result.state;
}
for (const model of ["last-delivered", "server-first"]) for (const order of ["ab", "ba"]) {
  for (const scenario of ["add + navigate", "two additions"]) {
    test(`${scenario}: independent offline replicas, ${model}, ${order}`, async () => {
      const initial = await seed(), a = makeArea(initial), b = makeArea(initial);
      await edit(a, add("on-a"));
      await edit(b, scenario === "two additions" ? add("on-b") : choose);
      const merged = structuredClone(initial);
      for (const key of order) deliver(merged, initial, (key === "a" ? a : b).data, model);
      const state = await confirmed(makeArea(merged));
      const expected = [...base().links.map(s => s.id), "on-a", ...(scenario === "two additions" ? ["on-b"] : [])];
      assert.deepEqual(state.links.map(s => s.id).sort(), expected.sort());
      assert.ok(state.links.filter(s => s.id.startsWith("on-")).every(s => s.emoji === "🌿" && s.folderId === "work"));
      const receiver = makeArea(merged);
      await edit(receiver, s => { s.shortcutsEnabled = false; });
      assert.deepEqual((await confirmed(receiver)).links, state.links);
    });
  }
}
test("navigation updates only one small sync key; core, features and local files are untouched", async () => {
  const initial = await seed(), area = makeArea(initial), local = makeArea();
  const result = await createStorageService({ syncArea: area, localArea: local, logger: null }).update(base(), choose);
  assert.equal(result.ok, true);
  assert.deepEqual(area.data[STORAGE_KEYS.manifest], initial[STORAGE_KEYS.manifest]);
  const writes = area.calls.filter(c => c.method !== "get");
  assert.equal(writes.length, 1);
  assert.equal(Object.keys(writes[0].items).length, 1);
  assert.ok(JSON.stringify(writes[0].items).length < 256);
  assert.ok(local.calls.every(c => c.method === "get"));
  assert.equal((await confirmed(area)).selectedFolderId, "personal");
});
test("an unrelated stale head cannot resurrect a deleted independent site or cancel its rename", async () => {
  const initial = makeArea(await seed());
  await edit(initial, add("on-a"));
  for (const deletion of [true, false]) {
    const a = makeArea(initial.data), b = makeArea(initial.data);
    await edit(a, s => { if (deletion) s.links = s.links.filter(x => x.id !== "on-a"); else s.links.find(x => x.id === "on-a").title = "Edited"; });
    await edit(b, add("on-b"));
    const merged = structuredClone(initial.data);
    for (const replica of [a, b]) deliver(merged, initial.data, replica.data, "last-delivered");
    const sites = (await confirmed(makeArea(merged))).links;
    assert.equal(sites.find(x => x.id === "on-a")?.title, deletion ? undefined : "Edited");
    assert.ok(sites.some(x => x.id === "on-b"));
  }
});

test("a large reduction protects omitted inherited sites without a key per deletion", async () => {
  const initial = await seed(), a = makeArea(initial), b = makeArea(initial);
  await edit(a, s => { s.links = s.links.slice(0, 3); });
  await edit(b, add("on-b"));
  const merged = structuredClone(initial);
  for (const replica of [a,b]) deliver(merged, initial, replica.data, "last-delivered");
  assert.equal(Object.keys(merged).filter(k => k.startsWith(SYNC_RECORDS.removed)).length, 2);
  assert.deepEqual((await confirmed(makeArea(merged))).links.map(x => x.id), ["on-b", "site-0", "site-1", "site-2"]);
});

test("late individual records and late core data converge without navigation writing an incomplete collection", async () => {
  const initial = await seed(), writer = makeArea(initial);
  await edit(writer, add("on-a"));
  const key = SYNC_RECORDS.site + "on-a", record = writer.data[key];
  const premature = makeArea({ [key]: record });
  assert.equal((await store(premature).readForExport(base())).ok, false);
  assert.equal((await store(premature).update(base(), choose, { navigationOnly: true })).ok, false);
  assert.deepEqual(premature.data, { [key]: record });
  for (const early of [true, false]) {
    const receiver = makeArea(early ? { ...initial, [key]: record } : writer.data);
    if (!early) delete receiver.data[key];
    const heads = structuredClone(receiver.data[STORAGE_KEYS.manifest]);
    await edit(receiver, choose);
    assert.deepEqual(receiver.data[STORAGE_KEYS.manifest], heads);
    Object.assign(receiver.data, writer.data);
    assert.equal((await confirmed(receiver)).links.filter(x => x.id === "on-a").length, 1);
  }
});

test("unknown records refuse mutation and export without clearing previously confirmed storage", async () => {
  for (const extra of [{ [SYNC_RECORDS.site + "x"]: { v: 2 } },
    { [SYNC_RECORDS.site + "x"]: { v: 1, added: true, site: { ...base().links[0], url: "" } } },
    { [SYNC_RECORDS.removed + "x"]: { v: 2 } }]) {
    const area = makeArea({ ...await seed(), ...extra });
    assert.equal((await store(area).readForExport(base())).ok, false);
    assert.deepEqual((await store(area).load({ ...base(), links: [] })).state.links, base().links);
    assert.equal((await store(area).update(base(), add("on-a"))).ok, false);
    assert.ok(area.calls.every(call => call.method === "get"));
  }
});

test("an unreadable or obsolete folder choice cannot hide otherwise healthy sites", async () => {
  for (const choice of [{ unknownVersion: 2 }, "no-longer-a-folder"]) {
    const area = makeArea({ ...await seed(), [SYNC_RECORDS.selection]: choice });
    const state = await confirmed(area);
    assert.deepEqual(state.links, base().links);
    assert.equal(state.selectedFolderId, "all");
    await edit(area, choose);
    assert.equal((await confirmed(area)).selectedFolderId, "personal");
  }
});

test("add/delete churn retires site bodies and batches deletion evidence even after an interrupted cleanup", async () => {
  const initial = await seed(), key = SYNC_RECORDS.site + "on-a";
  let fail = true;
  const area = makeArea(initial, { beforeRemove: keys => {
    if (fail && [].concat(keys).includes(key)) { fail = false; throw Error("interrupted cleanup"); }
  } });
  await edit(area, add("on-a"));
  await edit(area, s => { s.links = s.links.filter(x => x.id !== "on-a"); });
  assert.strictEqual(area.data[key], null);
  assert.equal((await confirmed(area)).links.length, 42);
  await edit(area, s => { s.shortcutsEnabled = false; });
  assert.ok(!Object.hasOwn(area.data, key));
  for (let n = 0; n < 12; n++) {
    await edit(area, add("short-" + n));
    await edit(area, s => { s.links.shift(); });
  }
  assert.equal(Object.keys(area.data).filter(k => k.startsWith(SYNC_RECORDS.site)).length, 0);
  const batches = Object.entries(area.data).filter(([k]) => k.startsWith(SYNC_RECORDS.removed));
  assert.equal(batches.length, 1);
  assert.deepEqual(new Set(batches[0][1]), new Set(["on-a", ...Array.from({ length: 12 }, (_, i) => "short-" + i)]));
  assert.deepEqual((await confirmed(area)).links, base().links);
});

test("upgrading is lazy; an older writer can still read the full mirror, edit and remove a known site", async () => {
  const sync = makeArea(), legacy = oldWriter({ syncArea: sync, localArea: makeArea(), logger: null });
  assert.ok((await legacy.save(base())).ok);
  assert.equal((await store(sync).load(base())).state.links.length, 42);
  assert.ok(!Object.keys(sync.data).some(k => k.startsWith(SYNC_RECORDS.site)));
  await edit(sync, add("on-a"));
  const old = () => oldWriter({ syncArea: sync, localArea: makeArea(), logger: null });
  const reader = old(), oldView = await reader.load(base());
  assert.equal(oldView.state.links.length, 43);
  oldView.state.links.find(s => s.id === "on-a").title = "Old browser";
  assert.ok((await reader.save(oldView.state)).ok);
  assert.equal((await confirmed(sync)).links.find(s => s.id === "on-a").title, "Old browser");
  await edit(sync, s => { s.shortcutsEnabled = false; });
  const deleting = old(), oldAgain = await deleting.load(base());
  oldAgain.state.links = oldAgain.state.links.filter(s => s.id !== "on-a");
  assert.ok((await deleting.save(oldAgain.state)).ok);
  assert.equal((await confirmed(sync)).links.length, 42);
  await edit(sync, add("on-b"));
  assert.deepEqual((await confirmed(sync)).links.filter(s => s.id.startsWith("on-")).map(x => x.id), ["on-b"]);
});

test("storage notifications ignore local writes and equivalent browser-reordered values", () => {
  let listener, called = 0;
  onCollectionChanged(() => called++, { storage: { onChanged: { addListener: fn => { listener = fn; } } } });
  const key = SYNC_RECORDS.site + "x";
  listener({ [key]: { oldValue: { v: 1, site: { title: "A", folderId: "work" } }, newValue: { site: { folderId: "work", title: "A" }, v: 1 } } }, "sync");
  listener({ [key]: { newValue: "X" } }, "local");
  listener({ unrelated: { newValue: "X" } }, "sync");
  assert.equal(called, 0);
  listener({ [key]: { newValue: "X" } }, "sync");
  listener({ [key]: { oldValue: "X" } }, "sync");
  assert.equal(called, 2);
});

for (const model of ["last-delivered", "server-first"]) {
  test("25 offline pairs across restarts do not leak losing snapshots: " + model, async () => {
    const locals = [makeArea(), makeArea()], foreign = STORAGE_KEYS.chunkPrefix + "foreign-staging:0";
    let shared = { ...await seed(), [foreign]: "unconfirmed data from another device" };
    const expected = base().links.map(x => x.id);
    for (let round = 0; round < 25; round++) {
      const initial = shared, replicas = [];
      for (const [device, local] of locals.entries()) {
        const area = makeArea(initial, { beforeSet: items => {
          const u = estimateSyncUsage(area.data, items);
          assert.ok(u.totalBytes <= 102400 && u.itemCount <= 512 && u.maxItemBytes <= 8192);
        } });
        const id = "round-" + round + "-" + device;
        // New tab/service each time, same installation's local storage.
        const result = await createStorageService({ syncArea: area, localArea: local, logger: null }).update(base(), add(id));
        assert.equal(result.ok, true, "round " + round + ": " + result.error);
        expected.push(id); replicas.push(area.data);
      }
      shared = structuredClone(initial);
      for (const replica of round % 2 ? replicas.reverse() : replicas) deliver(shared, initial, replica, model);
      assert.ok(estimateSyncUsage(shared, {}).totalBytes <= 102400, "merged data exceeds quota at round " + round);
      assert.deepEqual((await confirmed(makeArea(shared))).links.map(x => x.id).sort(), [...expected].sort());
      assert.equal(shared[foreign], "unconfirmed data from another device");
    }
  });
}

test("unavailable or future cleanup receipts cannot remove foreign chunks or reject a verified site", async () => {
  const key = STORAGE_KEYS.publishedSyncChunks, foreign = STORAGE_KEYS.chunkPrefix + "foreign-staging:0";
  for (const mode of ["future", "failed-write"]) {
    const sync = makeArea({ ...await seed(), [foreign]: "leave intact" });
    const future = { version: 2, chunkKeys: [foreign] };
    const local = makeArea(mode === "future" ? { [key]: future } : {}, {
      beforeSet: items => { if (mode === "failed-write" && Object.hasOwn(items, key)) throw Error("receipt unavailable"); }
    });
    const result = await createStorageService({ syncArea: sync, localArea: local, logger: null }).update(base(), add("on-a"));
    assert.equal(result.ok, true);
    assert.equal((await confirmed(sync)).links.length, 43);
    assert.equal(sync.data[foreign], "leave intact");
    assert.deepEqual(local.data[key], mode === "future" ? future : undefined);
    assert.ok(!Object.hasOwn(sync.data, key));
  }
});
