import test from "node:test";
import assert from "node:assert/strict";
import { createFolderSelectionJournal } from "../folder-selection.mjs";

function profile() {
  const rows = new Map();
  const area = { getItem: k => rows.get(k) ?? null, setItem: (k, v) => rows.set(k, v), removeItem: k => rows.delete(k) };
  let i = 0;
  return { rows, area, tab: () => createFolderSelectionJournal(() => "t" + ++i, () => area) };
}
test("a new document resumes only an unacknowledged choice from the same profile", () => {
  const p = profile(), a = p.tab();
  const intent = a.claim("work"), pending = { intent, folderId: "work" };
  const restored = p.tab();
  assert.deepEqual(restored.pending(), pending);
  restored.finish(intent);
  assert.equal(a.canApply(pending), false);
  assert.equal(p.tab().pending(), null);
  assert.equal(a.owns(intent), true);
});
test("late acknowledgements and old debounced saves never erase the new tab's choice", () => {
  const p = profile(), a = p.tab(), b = p.tab();
  const old = a.claim("work"), current = b.claim("personal");
  a.finish(old);
  assert.equal(a.canApply({ intent: old, folderId: "work" }), false);
  assert.deepEqual(a.pending(), { intent: current, folderId: "personal" });
  b.finish(current);
  assert.equal(p.rows.size, 1, "only the latest token remains");
  // Legacy (pre-journal) code only wrote the opaque token, never a folder ID.
  p.area.setItem("minimalNewTabFolderSelectionIntent", "legacy-token");
  assert.equal(p.tab().pending(), null);
});
test("a site save that selects a folder supersedes an older replay; ordinary reads do not", () => {
  const p = profile(), a = p.tab();
  const old = a.claim("work");
  assert.equal(p.tab().pending().intent, old);
  const edit = p.tab().claim();
  assert.equal(a.canApply({ intent: old, folderId: "work" }), false);
  assert.equal(a.owns(edit), true);
  assert.equal(a.pending(), null);
});
test("disabled localStorage does not disable navigation or the normal sync save", () => {
  const j = createFolderSelectionJournal(() => "t", () => { throw Error("Storage unavailable"); });
  const intent = j.claim("work");
  assert.equal(intent, null);
  assert.equal(j.pending(), null);
  assert.equal(j.canApply({ intent, folderId: "work" }), true);
  assert.doesNotThrow(() => j.finish(intent));
});
