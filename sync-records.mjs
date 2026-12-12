// Independent keys are the unit of conflict resolution in browser sync. The
// core remains a complete compatibility snapshot for clients that predate them.
export const SYNC_RECORDS = Object.freeze({
  site: "minimalNewTabSiteV1:",
  removed: "minimalNewTabRemovedV1:",
  selection: "minimalNewTabSelectedFolderV1"
});

function validRecord(value, validId, validSite) {
  if (value === null) return true;
  if (value?.v !== 1) return false;
  const size = Object.keys(value).length;
  if (value.deleted === true) return size === 2;
  return typeof value.added === "boolean" && validSite(value.site) &&
    (size === 3 || (size === 4 && validId(value.generationId)));
}

export function readSiteRecords(stored, validId, validSite) {
  const records = new Map();
  const retiredInline = new Set();
  for (const [key, value] of Object.entries(stored)) {
    if (key.startsWith(SYNC_RECORDS.removed)) {
      if (!Array.isArray(value) || !value.length || !value.every(validId)) return null;
      for (const id of value) retiredInline.add(id);
      continue;
    }
    if (!key.startsWith(SYNC_RECORDS.site)) continue;
    const id = key.slice(SYNC_RECORDS.site.length);
    if (!validId(id) || !validRecord(value, validId, validSite)) {
      return null; // Do not erase or export an unknown/incomplete collection.
    }
    records.set(id, value);
  }
  for (const id of retiredInline) {
    // A late original addition cannot undo a confirmed delete. A deliberate
    // re-import of that ID is a restoration, not another original addition.
    if (!records.get(id) || records.get(id).added) records.set(id, { v: 1, deleted: true });
  }
  return records;
}

export function applyFolderChoice(state, id) {
  if (typeof id !== "string" || id === state.selectedFolderId) return state;
  const hasFolders = state.folders.some(folder => folder.id !== "root");
  const valid = id === "all" ? state.showAllFolder !== false || !hasFolders
    : id === "root" ? hasFolders && state.showAllFolder === false && state.links.some(site => site.folderId === id)
    : state.folders.some(folder => folder.id === id);
  return valid ? { ...state, selectedFolderId: id } : state;
}

export function applySiteRecords(state, records, modern, legacyDeletes, recovered) {
  const folderIds = new Set(state.folders.map(f => f.id));
  const materialize = (id, { site }) => ({ id, title: site.title, url: site.url,
    folderId: folderIds.has(site.folderId) ? site.folderId : "root", ...(site.emoji ? { emoji: site.emoji } : {}) });
  const seen = new Set();
  const links = [];
  for (const site of state.links) {
    seen.add(site.id);
    const record = records.get(site.id);
    // The head and individual keys can arrive in either order. Only explicit
    // removal evidence may suppress a valid copy in the compatibility mirror.
    if (record === null || record?.deleted) continue;
    // A legacy edit is visible through the inline copy. A modern snapshot is
    // only a mirror of a managed site: an unrelated writer may have an old copy.
    links.push(record && modern && (record.added || !recovered) ? materialize(site.id, record) : site);
  }
  const additions = [...records.keys()].filter(id => !seen.has(id) && !legacyDeletes.has(id) && records.get(id)?.site).sort();
  return { ...state, links: [...additions.map(id => materialize(id, records.get(id))), ...links] };
}

const sameSite = (a, b) => a.title === b.title && a.url === b.url &&
  a.folderId === b.folderId && (a.emoji ?? "") === (b.emoji ?? "");

export function planSiteRecords(payload, previous, records, { replace, persisted, legacyDeletes, legacyInline, generationId, stored }) {
  const writes = {}, retire = {}, removed = new Set();
  for (const [id, record] of records) {
    const key = SYNC_RECORDS.site + id;
    if (Object.hasOwn(payload.sites, id)) continue;
    // A null received before its batch is the only proof of this deletion.
    // Persist the ID before clearing the key, even on an unrelated edit.
    if (record === null) removed.add(id);
    if (stored[key] === null || (record?.deleted && stored[key]?.added)) retire[key] = stored[key];
  }
  const before = new Map(previous.links.map(site => [site.id, site]));
  for (const [id, site] of Object.entries(payload.sites)) {
    const prior = before.get(id), record = records.get(id);
    const changed = prior && !sameSite(prior, site);
    const manage = record !== undefined || (!replace && (!prior || (persisted && changed)));
    if (!manage) continue;
    const born = record?.added ?? (record === undefined && !prior);
    // A replacement can restore an ID hidden by an old writer. In that case
    // there is no prior visible site to compare, but its old record still wins.
    const authoritative = replace || (legacyInline && Object.hasOwn(legacyInline, id));
    if (!record?.site || changed || (authoritative && !sameSite(record.site, site))) {
      writes[SYNC_RECORDS.site + id] = { v: 1, added: born, site: { ...site }, generationId };
    }
    // Also identifies which records belong to a staged first publication.
    if (born) site.siteRecord = 1;
  }
  for (const id of new Set([...before.keys(), ...legacyDeletes])) {
    if (Object.hasOwn(payload.sites, id)) continue;
    const record = records.get(id), key = SYNC_RECORDS.site + id;
    if (record?.added) {
      // Keep an ID-only receipt after the larger live value has been retired.
      writes[key] = null;
      retire[key] = null;
      removed.add(id);
    } else if (record?.site) {
      // A pre-upgrade inline site can still occur in an unmarked stale snapshot.
      writes[key] = { v: 1, deleted: true };
    } else if (persisted && !replace && !record) {
      removed.add(id);
    }
  }
  // Pack small deletions into immutable batches. A concurrent writer can
  // retire the same old batch: both successors still contain all of its IDs.
  // Never remove the predecessor until its successor has been read back.
  if (removed.size) {
    for (const [key, ids] of Object.entries(stored)) {
      if (!key.startsWith(SYNC_RECORDS.removed) || ids.length >= 32) continue;
      for (const id of ids) removed.add(id);
      retire[key] = ids;
    }
  }
  const ids = [...removed];
  for (let i = 0; i < ids.length; i += 32) {
    writes[SYNC_RECORDS.removed + generationId + ":" + i] = ids.slice(i, i + 32);
  }
  return { writes, retire };
}
