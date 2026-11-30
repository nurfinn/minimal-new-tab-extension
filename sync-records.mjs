// Independent keys are the unit of conflict resolution in browser sync. The
// core remains a complete compatibility snapshot for clients that predate them.
export const SYNC_RECORDS = Object.freeze({
  site: "minimalNewTabSiteV1:",
  removed: "minimalNewTabRemovedV1:",
  selection: "minimalNewTabSelectedFolderV1"
});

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
    if (!validId(id) || (value !== null && (value?.v !== 1 ||
      !(value.deleted === true ? Object.keys(value).length === 2 :
        typeof value.added === "boolean" && Object.keys(value).length === 3 && validSite(value.site))))) {
      return null; // Do not erase or export an unknown/incomplete collection.
    }
    records.set(id, value);
  }
  for (const id of retiredInline) if (!records.has(id)) records.set(id, { v: 1, deleted: true });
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

export function applySiteRecords(state, sites, records, modern, legacyDeletes, recovered) {
  const folderIds = new Set(state.folders.map(f => f.id));
  const materialize = (id, { site }) => ({ id, title: site.title, url: site.url,
    folderId: folderIds.has(site.folderId) ? site.folderId : "root", ...(site.emoji ? { emoji: site.emoji } : {}) });
  const seen = new Set();
  const links = [];
  for (const site of state.links) {
    seen.add(site.id);
    const record = records.get(site.id);
    if (record === null || record?.deleted || (!record && sites[site.id].siteRecord === 1)) continue;
    // A legacy edit is visible through the inline copy. A modern snapshot is
    // only a mirror of a managed site: an unrelated writer may have an old copy.
    links.push(record && modern && (record.added || !recovered) ? materialize(site.id, record) : site);
  }
  const additions = [...records.keys()].filter(id => !seen.has(id) && !legacyDeletes.has(id) && records.get(id)?.site).sort();
  return { ...state, links: [...additions.map(id => materialize(id, records.get(id))), ...links] };
}

const sameSite = (a, b) => a.title === b.title && a.url === b.url &&
  a.folderId === b.folderId && (a.emoji ?? "") === (b.emoji ?? "");

export function planSiteRecords(payload, previous, records, { replace, persisted, legacyDeletes, legacyInline, generationId }) {
  const writes = {}, retire = [], removedInline = [];
  for (const [id, record] of records) if (record === null && !Object.hasOwn(payload.sites, id)) retire.push(SYNC_RECORDS.site + id);
  const before = new Map(previous.links.map(site => [site.id, site]));
  for (const [id, site] of Object.entries(payload.sites)) {
    const prior = before.get(id), record = records.get(id);
    const changed = prior && !sameSite(prior, site);
    const manage = record !== undefined || (!replace && (!prior || (persisted && changed)));
    if (!manage) continue;
    const born = record?.added ?? (!record?.deleted && !prior);
    if (!record?.site || changed || (legacyInline && !sameSite(record.site, site) && Object.hasOwn(legacyInline, id))) {
      writes[SYNC_RECORDS.site + id] = { v: 1, added: born, site: { ...site } };
    }
    // An inherited site remains readable inline if only its core head reached
    // this replica. For a newly born site, a retired key means removal.
    if (born) site.siteRecord = 1;
  }
  for (const id of new Set([...before.keys(), ...legacyDeletes])) {
    if (Object.hasOwn(payload.sites, id)) continue;
    const record = records.get(id), key = SYNC_RECORDS.site + id;
    if (record?.added) {
      // All modern mirrors of an independently born site require its live key.
      // Its removal therefore needs no permanent tombstone, even on a stale head.
      writes[key] = null;
      retire.push(key);
    } else if (record?.site) {
      // A pre-upgrade inline site can still occur in an unmarked stale snapshot.
      writes[key] = { v: 1, deleted: true };
    } else if (persisted && !replace && !record) {
      removedInline.push(id);
    }
  }
  // Old inline IDs need durable deletion markers. Group bulk reductions by
  // generation, not a shared array: concurrent batches cannot overwrite each
  // other, and shrinking a large old collection actually frees quota.
  for (let i = 0; i < removedInline.length; i += 32) {
    writes[SYNC_RECORDS.removed + generationId + ":" + i] = removedInline.slice(i, i + 32);
  }
  return { writes, retire };
}
