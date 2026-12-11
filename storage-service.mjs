import { getExtensionApi } from "./extension-api.mjs";
import { SYNC_RECORDS, readSiteRecords, applySiteRecords, applyFolderChoice, planSiteRecords } from "./sync-records.mjs";
import { normalizeSiteEmoji } from "./site-icon.mjs";
import { buildFeaturePayload, canonicalFeatureJson } from "./feature-state.mjs";
import {
  FEATURE_KEYS, prepareFeatureGeneration, readFeatureGeneration, readFeatureLayer,
  resolveFeatureState, estimateSyncUsage
} from "./feature-generation.mjs";

export const STORAGE_VERSION = 1;

const CHUNK_MAX_BYTES = 3500;
const ROOT_FOLDER_ID = "root";
const ID_PATTERN = /^[a-z\d][a-z\d._:-]{0,127}$/i;
const COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const IMAGE_DATA_URL_PATTERN = /^data:image\/[a-z\d.+-]+;base64,[a-z\d+/=\s]+$/i;
const encoder = new TextEncoder();
const EDIT_RESERVE_BYTES = 2048;
class StorageCapacityError extends Error {}

export const STORAGE_KEYS = Object.freeze({
  manifest: "minimalNewTabSyncManifest",
  backupManifest: "minimalNewTabSyncManifestBackup",
  chunkPrefix: "minimalNewTabSyncChunk:",
  localBackground: "minimalNewTabLocalBackground",
  pendingBackground: "minimalNewTabLocalBackgroundPending",
  pendingSyncWrites: "minimalNewTabPendingSyncWrites",
  publishedSyncChunks: "minimalNewTabPublishedSyncChunks",
  legacyState: "minimalNewTabState"
});

// Chrome may reorder object properties when persisting storage values. Key
// order is neither a change notification nor evidence that a write failed.
export function sameStorageValue(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => Object.hasOwn(b, key) && sameStorageValue(a[key], b[key]));
}

export function onCollectionChanged(listener, api = getExtensionApi()) {
  api?.storage?.onChanged?.addListener((changes, area) => {
    if (area === "sync" && Object.entries(changes).some(([key, change]) =>
      (key === SYNC_RECORDS.selection || key.startsWith(SYNC_RECORDS.site) || key.startsWith(SYNC_RECORDS.removed) ||
        SYNC_HEAD_KEYS.includes(key) || key.startsWith(STORAGE_KEYS.chunkPrefix) || key.startsWith(FEATURE_KEYS.chunkPrefix)) &&
      !sameStorageValue(change.oldValue, change.newValue))) listener();
  });
}

export function normalizeWebUrl(value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) return "";

  const withProtocol = /^[a-z][a-z\d+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;

  try {
    const url = new URL(withProtocol);
    if (!["http:", "https:"].includes(url.protocol)) return "";
    if (!url.hostname || url.username || url.password) return "";
    if (url.href.length > 4096) return "";
    return url.href;
  } catch {
    return "";
  }
}

export function validateSyncPayload(value) {
  if (!isRecord(value) || value.storageVersion !== STORAGE_VERSION) return false;
  if (!isRecord(value.sites) || !isRecord(value.folders)) return false;
  if (!isRecord(value.layout) || !isRecord(value.theme)) return false;
  if (
    value.preferences !== undefined &&
    (!isRecord(value.preferences) || typeof value.preferences.singleKeyShortcuts !== "boolean")
  ) {
    return false;
  }
  if (!Array.isArray(value.layout.siteOrder) || !Array.isArray(value.layout.folderOrder)) {
    return false;
  }

  const folderIds = Object.keys(value.folders);
  const siteIds = Object.keys(value.sites);
  if (!folderIds.includes(ROOT_FOLDER_ID)) return false;
  if (!hasExactOrder(value.layout.folderOrder, folderIds)) return false;
  if (!hasExactOrder(value.layout.siteOrder, siteIds)) return false;

  for (const [id, folder] of Object.entries(value.folders)) {
    if (!isValidId(id) || !isRecord(folder) || !isNonEmptyString(folder.name, 200)) return false;
  }

  for (const [id, site] of Object.entries(value.sites)) {
    if (!isValidId(id) || !isRecord(site) || !isNonEmptyString(site.title, 500)) return false;
    if (!folderIds.includes(site.folderId)) return false;
    if (normalizeWebUrl(site.url) !== site.url) return false;
  }

  const selectedFolderId = value.layout.selectedFolderId;
  if (
    selectedFolderId !== "all" &&
    selectedFolderId !== ROOT_FOLDER_ID &&
    !folderIds.includes(selectedFolderId)
  ) {
    return false;
  }

  const background = value.theme.background;
  if (!isRecord(background) || !["default", "color", "custom"].includes(background.type)) {
    return false;
  }
  if (background.type === "color" && !COLOR_PATTERN.test(background.value || "")) return false;
  if (background.type === "custom" && !isNonEmptyString(background.localAssetId, 200)) return false;
  if (!Number.isFinite(value.theme.overlay)) return false;
  if (!COLOR_PATTERN.test(value.theme.overlayColor || "")) return false;

  return true;
}

export function createStorageService({
  syncArea = getExtensionApi()?.storage?.sync,
  localArea = getExtensionApi()?.storage?.local,
  lockManager = globalThis.navigator?.locks,
  logger = console
} = {}) {
  let writable = Boolean(syncArea);
  let lastEffectiveJson = null;
  let lastValidManifest = null;
  let lastFeaturePayload = null;
  let lastFeatureDescriptor = null;
  let needsFeatureRepair = false;
  let lastStored = {};
  let siteRecords = new Map(), legacyDeletes = new Set(), legacyInline = null;
  let pendingBootstrap = false;
  let retryInitialFeatures = false;
  const ownedFeatureChunks = new Set();
  const ownedCoreChunks = new Set();
  const pendingSyncChunks = new Set();
  let pendingJournalReadable = !localArea;
  let initialCore = null, interruptedKeys = [];
  let localBackground = null;
  let saveQueue = Promise.resolve();

  return {
    load(defaultState) {
      return enqueueSave(async () => {
        const loaded = await withMutationLock(() => loadSnapshot(defaultState));
        if (loaded.error !== "lock-failed") return loaded;
        // Reading is safe without the lock; bootstrap and migration writes are not.
        const readOnly = await loadSnapshot(defaultState, { allowWrites: false });
        writable = false;
        return { ...readOnly, ok: false, writable: false, error: "lock-failed" };
      });
    },

    readForExport(defaultState) {
      return enqueueSave(() => withMutationLock(async () => {
        const snapshot = await loadSnapshot(defaultState, { allowWrites: false });
        if (!snapshot.ok) return { ok: false, error: snapshot.error ?? "read-failed" };
        // With no readable head, in-flight chunks are not proof of an empty installation.
        if (snapshot.source === "defaults" && (!snapshot.writable || Object.keys(lastStored).some(key =>
          key.startsWith(STORAGE_KEYS.chunkPrefix) || key.startsWith(FEATURE_KEYS.chunkPrefix)))) {
          return { ok: false, error: "invalid-data" };
        }
        return { ok: true, state: snapshot.state };
      }));
    },

    save(state) {
      const snapshot = structuredClone(state);
      return enqueueSave(() => withMutationLock(async () => {
        const loaded = await loadSnapshot(snapshot, { migrateLegacy: false });
        if (!loaded.ok || !loaded.writable) return { ok: false, changed: false, error: "storage-unavailable" };
        return saveLoadedSnapshot(snapshot, loaded);
      }));
    },

    update(defaultState, transform, options = {}) {
      return enqueueSave(() =>
        withMutationLock(async () => {
          const loaded = await loadSnapshot(defaultState, { migrateLegacy: false, allowWrites: false });
          if (!loaded.ok || !loaded.writable) {
            return {
              ok: false,
              changed: false,
              error: loaded.source === "read-error" ? "read-failed" : "storage-unavailable",
              state: loaded.state
            };
          }

          let candidate = structuredClone(loaded.state);
          try {
            const transformed = await transform(candidate);
            if (transformed !== undefined) candidate = transformed;
          } catch (error) {
            warn(logger, "Не удалось применить изменение настроек.", error);
            return {
              ok: false,
              changed: false,
              error: "mutation-failed",
              state: loaded.state
            };
          }

          const selectionChanged = candidate?.selectedFolderId !== loaded.state.selectedFolderId;
          const selectionOnly = (options.navigationOnly || selectionChanged) && sameExceptSelection(candidate, loaded.state);
          const result = selectionOnly ? await saveSelection(candidate, loaded.state) :
            await saveLoadedSnapshot(candidate, loaded, options);
          return {
            ...result,
            state: structuredClone(result.ok ? candidate : loaded.state)
          };
        })
      );
    }
  };

  async function loadSnapshot(defaultState, { allowWrites = true, migrateLegacy = allowWrites } = {}) {
      const safeDefaults = structuredClone(defaultState);
      if (!syncArea) {
        writable = false;
        return { ok: false, writable: false, source: "unavailable", state: safeDefaults };
      }

      let stored;
      try {
        stored = await syncArea.get(null);
      } catch (error) {
        writable = false;
        warn(logger, "Не удалось прочитать синхронизированные настройки.", error);
        return { ok: false, writable: false, source: "read-error", state: safeDefaults };
      }

      lastStored = stored;
      const records = readSiteRecords(stored, isValidId, isValidSiteRecord);
      siteRecords = records ?? new Map();
      legacyDeletes = new Set();
      legacyInline = null;
      interruptedKeys = [];
      await restorePendingChunks();
      writable = true;
      pendingBootstrap = false;
      let layer = readFeatureLayer(stored);
      const featureKeys = Object.keys(stored).filter(key => key.startsWith("minimalNewTabFeature"));
      // Only staging proved to belong to this installation can be retried.
      // The local journal carries that proof across restarts; foreign chunks do not.
      if ((retryInitialFeatures || pendingSyncChunks.size) && layer.status === "invalid" &&
        !Object.hasOwn(stored, FEATURE_KEYS.manifest) && !Object.hasOwn(stored, FEATURE_KEYS.backupManifest) &&
        featureKeys.every(key => ownedFeatureChunks.has(key))) {
        layer = { status: "absent", payload: null, descriptor: null };
      }
      if (["ready", "recovered"].includes(layer.status)) retryInitialFeatures = false;
      for (const manifest of [stored[FEATURE_KEYS.manifest], stored[FEATURE_KEYS.backupManifest]]) {
        for (const descriptor of [manifest?.active, manifest?.previous]) {
          if (readFeatureGeneration(stored, descriptor)) descriptor.chunkKeys.forEach(key => ownedFeatureChunks.add(key));
        }
      }
      const primaryManifest = normalizeManifest(stored[STORAGE_KEYS.manifest]);
      const backupManifest = normalizeManifest(stored[STORAGE_KEYS.backupManifest]);
      for (const manifest of [primaryManifest, backupManifest]) {
        for (const descriptor of [manifest?.active, manifest?.previous]) {
          if (readGeneration(stored, descriptor)) descriptor.chunkKeys.forEach(key => ownedCoreChunks.add(key));
        }
      }
      const candidates = [
        { descriptor: primaryManifest?.active, source: "sync" },
        { descriptor: primaryManifest?.previous, source: "recovered" },
        { descriptor: backupManifest?.active, source: "recovered" },
        { descriptor: backupManifest?.previous, source: "recovered" }
      ];
      const seenGenerations = new Set();

      for (const candidate of candidates) {
        if (!candidate.descriptor || seenGenerations.has(candidate.descriptor.generationId)) continue;
        seenGenerations.add(candidate.descriptor.generationId);
        const loaded = readGeneration(stored, candidate.descriptor);
        if (!loaded) continue;

        const resolved = await resolveFeatureState(loaded.payload, layer,
          readFeatureLayer(stored, { generationId: loaded.payload.featureState?.generationId ?? "" }));
        const materialized = await payloadToApplicationState(
          resolved.payload,
          safeDefaults,
          localArea,
          logger
        );
        localBackground = materialized.localBackground;
        const version = candidate.descriptor.siteRecordsVersion;
        if (!records || (version !== undefined && version !== 1)) {
          writable = false;
          return { ok: false, writable: false, source: "record-error", error: "invalid-data", state: materialized.state };
        }
        if (version === undefined && siteRecords.size) {
          legacyInline = resolved.payload.sites;
          const parent = candidate.source === "sync" ? primaryManifest?.previous : null;
          const previous = readGeneration(stored, parent);
          if (previous) {
            for (const [id, record] of siteRecords) {
              if (!record?.site || Object.hasOwn(legacyInline, id)) continue;
              // 1.6 replaces the complete list and prunes displaced core chunks.
              // After two such saves, the first deletion has rotated out of
              // previous. A parallel modern publication still has its own
              // immutable generation, so it is not evidence of a 1.6 deletion.
              const parallel = record.generationId && Object.hasOwn(stored, STORAGE_KEYS.chunkPrefix + record.generationId + ":0");
              if (Object.hasOwn(previous.payload.sites, id) || (parent.siteRecordsVersion === undefined && !parallel)) {
                legacyDeletes.add(id);
              }
            }
          }
        }
        materialized.state = applyFolderChoice(
          applySiteRecords(materialized.state, siteRecords, version === 1, legacyDeletes, candidate.source === "recovered"),
          stored[SYNC_RECORDS.selection]);
        writable = resolved.writable;
        lastFeaturePayload = resolved.featurePayload;
        lastFeatureDescriptor = resolved.featureDescriptor;
        needsFeatureRepair = resolved.writable && Object.hasOwn(loaded.payload, "featureState") && !resolved.featureDescriptor;
        pendingBootstrap = resolved.bootstrap;
        lastEffectiveJson = effectivePayloadJson(applicationStateToPayload(materialized.state, loaded.payload.theme.background));
        lastValidManifest = {
          storageVersion: STORAGE_VERSION,
          active: structuredClone(candidate.descriptor),
          previous: null
        };
        if (allowWrites && pendingBootstrap && writable) {
          // The mutation lock is already held. Reread rather than publishing a stale first observation.
          const fresh = await loadSnapshot(safeDefaults, { allowWrites: false });
          if (!fresh.ok || !fresh.writable || !pendingBootstrap) return fresh;
          try {
            await bootstrapFeatures();
            retryInitialFeatures = false;
            return await loadSnapshot(safeDefaults, { allowWrites: false });
          } catch (error) {
            retryInitialFeatures = true;
            writable = false;
            warn(logger, "Не удалось защитить новые настройки.", error);
            return { ...fresh, ok: false, writable: false, source: "feature-error", error: "write-failed" };
          }
        }
        return {
          ok: true,
          writable,
          source: candidate.source,
          state: materialized.state
        };
      }

      lastEffectiveJson = null;
      lastValidManifest = null;
      lastFeaturePayload = null;
      lastFeatureDescriptor = null;
      needsFeatureRepair = false;
      if (!records) {
        writable = false;
        return { ok: false, writable: false, source: "record-error", error: "invalid-data", state: safeDefaults };
      }
      if (layer.status !== "absent" || siteRecords.size) {
        // A rejected first set can leave live records without *either* core
        // head. Only our own fully staged attempt authorizes an explicit retry.
        interruptedKeys = interruptedFirstWrite(stored, initialCore, siteRecords);
        if (!interruptedKeys.length) {
          writable = false;
          return { ok: true, writable: false, source: "defaults", state: safeDefaults };
        }
        siteRecords = new Map();
      }
      if (Object.hasOwn(stored, STORAGE_KEYS.manifest) || Object.hasOwn(stored, STORAGE_KEYS.backupManifest)) {
        // Existing metadata without any readable generation is not a fresh
        // installation. Keep it intact and never present defaults as a backup.
        writable = false;
        return { ok: false, writable: false, source: "defaults", error: "invalid-data", state: safeDefaults };
      }
      const migration = await migrateLegacyState(safeDefaults, migrateLegacy);
      if (migration) return migration;
      return { ok: true, writable: true, source: "defaults", state: applyFolderChoice(safeDefaults, stored[SYNC_RECORDS.selection]) };
  }

  function enqueueSave(callback) {
    const operation = saveQueue.then(callback);
    saveQueue = operation.then(
      () => undefined,
      () => undefined
    );
    return operation;
  }

  async function withMutationLock(callback) {
    if (typeof lockManager?.request !== "function") return callback();

    try {
      return await lockManager.request("minimal-new-tab-state", callback);
    } catch (error) {
      warn(logger, "Не удалось получить блокировку хранилища.", error);
      return { ok: false, changed: false, error: "lock-failed" };
    }
  }

  async function saveSelection(state, previous) {
    const id = state.selectedFolderId;
    if (id === previous.selectedFolderId) return { ok: true, changed: false };
    if (!isValidId(id) || applyFolderChoice(previous, id).selectedFolderId !== id) {
      return { ok: false, changed: false, error: "mutation-failed" };
    }
    try {
      const write = { [SYNC_RECORDS.selection]: id };
      checkWriteBudget([write]);
      await syncArea.set(write);
      return { ok: true, changed: true };
    } catch (error) {
      warn(logger, "Не удалось сохранить выбранную папку.", error);
      return { ok: false, changed: false, error: error instanceof StorageCapacityError ? "capacity-exceeded" : "write-failed" };
    }
  }

  async function saveSnapshot(state, loaded, options) {
    if (!writable || !syncArea) {
      return { ok: false, changed: false, error: "storage-unavailable" };
    }

    const initialFeaturePublication = !lastFeatureDescriptor;
    try {
      const preparedBackground = await prepareBackground(state.background);
      const payload = applicationStateToPayload(state, preparedBackground.descriptor);
      if (!validateSyncPayload(payload)) throw new Error("Invalid application state");
      const effectiveJson = effectivePayloadJson(payload);
      if (effectiveJson === lastEffectiveJson && !needsFeatureRepair) {
        await finalizeBackground(preparedBackground);
        return { ok: true, changed: false };
      }
      const publishedHere = await readPublishedChunks();
      const featurePayload = await buildFeaturePayload({
        sites: payload.sites, showAllFolder: state.showAllFolder !== false
      }, lastFeaturePayload);
      const featureJson = canonicalFeatureJson(featurePayload);
      const featureChanged = !lastFeatureDescriptor || !lastFeaturePayload ||
        featureJson !== canonicalFeatureJson(lastFeaturePayload);
      const feature = featureChanged ? prepareFeatureGeneration(featurePayload, {
        generationId: createGenerationId(), createdAt: Date.now(), previousDescriptor: lastFeatureDescriptor
      }) : null;
      const featureDescriptor = feature?.descriptor ?? lastFeatureDescriptor;
      const generationId = createGenerationId();
      const { writes, retire } = planSiteRecords(payload, loaded.state, siteRecords, {
        replace: options.replaceCollection === true, persisted: Boolean(lastValidManifest), legacyDeletes, legacyInline,
        generationId, stored: lastStored
      });
      if (state.selectedFolderId !== loaded.state.selectedFolderId) writes[SYNC_RECORDS.selection] = payload.layout.selectedFolderId;
      payload.featureState = { version: 1, generationId: featureDescriptor.generationId };
      const json = JSON.stringify(payload);

      const chunks = splitUtf8(json, CHUNK_MAX_BYTES);
      const chunkKeys = chunks.map(
        (_, index) => `${STORAGE_KEYS.chunkPrefix}${generationId}:${index}`
      );

      const descriptor = {
        storageVersion: STORAGE_VERSION,
        siteRecordsVersion: 1,
        generationId,
        chunkKeys,
        chunkCount: chunkKeys.length,
        byteLength: encoder.encode(json).length,
        createdAt: Date.now()
      };
      const manifest = {
        storageVersion: STORAGE_VERSION,
        active: descriptor,
        previous: lastValidManifest?.active || null
      };
      const backupManifest = lastValidManifest ? structuredClone(lastValidManifest) : null;
      const stages = chunks.map((chunk, index) => ({ [chunkKeys[index]]: chunk }));
      if (feature) stages.push(feature.chunks);
      const backups = {
        ...(backupManifest ? { [STORAGE_KEYS.backupManifest]: backupManifest } : {}),
        ...(feature?.backupManifest ? { [FEATURE_KEYS.backupManifest]: feature.backupManifest } : {})
      };
      if (Object.keys(backups).length) stages.push(backups);
      const heads = { ...writes, [STORAGE_KEYS.manifest]: manifest, ...(feature ? { [FEATURE_KEYS.manifest]: feature.manifest } : {}) };
      stages.push(heads);
      // New collections, replacements and additions must leave room to edit.
      // A small change to existing data may use that room; it must still fit
      // two complete generations and every intermediate browser write.
      const existingEdit = lastValidManifest && !options.replaceCollection &&
        descriptor.byteLength <= lastValidManifest.active.byteLength + EDIT_RESERVE_BYTES &&
        containsOnlyExistingIds(state.links, loaded.state.links) &&
        containsOnlyExistingIds(state.folders, loaded.state.folders);
      checkEditCapacity(descriptor, Object.assign({}, ...stages.slice(0, chunks.length)), featurePayload,
        featureDescriptor, feature, writes, existingEdit ? 0 : EDIT_RESERVE_BYTES);
      if (interruptedKeys.length) {
        // The user can retry the same form with a newly generated ID. Do not
        // materialize the uncommitted ID as an extra site. Recheck ownership
        // before removing anything, while the original chunks still exist.
        const fresh = await syncArea.get(null);
        assertSameHeads(lastStored, fresh);
        if (!sameStorageValue(lastStored, fresh)) throw new Error("Initial publication changed during retry");
        await syncArea.remove(interruptedKeys);
        for (const key of interruptedKeys) delete lastStored[key];
        interruptedKeys = [];
      }
      await cleanupOwnedChunks();
      try { checkWriteBudget(stages); }
      catch (error) {
        if (!(error instanceof StorageCapacityError)) throw error;
        await compactRecoveryHeads();
      }
      checkWriteBudget(stages);
      initialCore = lastValidManifest ? null : descriptor;
      await journalPublication([...chunkKeys, ...(feature?.descriptor.chunkKeys ?? [])]);
      await stageBackground(preparedBackground);
      if (feature) feature.descriptor.chunkKeys.forEach(key => ownedFeatureChunks.add(key));
      for (const items of stages) await syncArea.set(items);
      const verified = await syncArea.get(null);
      const readCore = readGeneration(verified, verified[STORAGE_KEYS.manifest]?.active);
      const readFeatures = readFeatureLayer(verified, { generationId: featureDescriptor.generationId });
      if (verified[STORAGE_KEYS.manifest]?.active?.generationId !== generationId ||
        Object.keys(writes).some(key => !sameStorageValue(verified[key], writes[key])) ||
        readCore?.json !== json || !readFeatures.payload || canonicalFeatureJson(readFeatures.payload) !== featureJson) {
        throw new Error("Protected settings readback failed");
      }
      lastStored = verified;
      await rememberPublishedChunks(publishedHere, [...chunkKeys, ...(feature?.descriptor.chunkKeys ?? [])]);
      lastEffectiveJson = effectiveJson;
      lastValidManifest = structuredClone(manifest);
      lastFeaturePayload = featurePayload;
      lastFeatureDescriptor = featureDescriptor;
      needsFeatureRepair = false;
      retryInitialFeatures = false;
      localBackground = preparedBackground.localBackground;
      await finalizeBackground(preparedBackground);
      try { await cleanupOwnedChunks(); }
      catch (error) { warn(logger, "Не удалось очистить прежние поколения настроек.", error); }
      const retiring = Object.keys(retire);
      if (retiring.length) {
        try {
          const fresh = await syncArea.get(retiring);
          const removed = retiring.filter(key => sameStorageValue(fresh[key], retire[key]));
          if (removed.length) await syncArea.remove(removed);
        } catch (error) { warn(logger, "Не удалось очистить записи удалённых сайтов.", error); }
      }
      return { ok: true, changed: true };
    } catch (error) {
      // Rejection can follow partial application. Do not roll back or remove prepared generations.
      if (initialFeaturePublication) retryInitialFeatures = true;
      try { lastStored = await syncArea.get(null); } catch { writable = false; }
      warn(logger, "Не удалось сохранить синхронизированные настройки.", error);
      return { ok: false, changed: false, error: error instanceof StorageCapacityError ? "capacity-exceeded" : "write-failed" };
    }
  }

  function checkWriteBudget(stages) {
    let simulated = lastStored;
    for (const items of stages) {
      const usage = estimateSyncUsage(simulated, items);
      if (usage.totalBytes > 102400 || usage.maxItemBytes > 8192 || usage.itemCount > 512) {
        throw new StorageCapacityError("Sync storage quota exceeded");
      }
      simulated = { ...simulated, ...items };
    }
  }

  async function bootstrapFeatures() {
    const feature = prepareFeatureGeneration(lastFeaturePayload, { generationId: createGenerationId(), createdAt: Date.now() });
    const stages = [feature.chunks, { [FEATURE_KEYS.manifest]: feature.manifest }];
    checkWriteBudget(stages);
    await rememberPendingChunks(feature.descriptor.chunkKeys);
    feature.descriptor.chunkKeys.forEach(key => ownedFeatureChunks.add(key));
    for (const items of stages) await syncArea.set(items);
    const stored = await syncArea.get(null);
    const read = readFeatureLayer(stored, { generationId: feature.descriptor.generationId });
    if (stored[FEATURE_KEYS.manifest]?.active?.generationId !== feature.descriptor.generationId ||
      !read.payload || canonicalFeatureJson(read.payload) !== feature.json) throw new Error("Feature bootstrap readback failed");
    await cleanupFeatureChunks();
  }

  async function restorePendingChunks() {
    if (!localArea) return;
    initialCore = null;
    pendingJournalReadable = false;
    try {
      const journal = (await localArea.get(STORAGE_KEYS.pendingSyncWrites))[STORAGE_KEYS.pendingSyncWrites];
      pendingJournalReadable = journal === undefined || validPendingJournal(journal);
      if (!validPendingJournal(journal)) return;
      initialCore = journal.initialCore ?? null;
      for (const key of journal.chunkKeys) {
        pendingSyncChunks.add(key);
        (key.startsWith(STORAGE_KEYS.chunkPrefix) ? ownedCoreChunks : ownedFeatureChunks).add(key);
      }
    } catch (error) { warn(logger, "Не удалось прочитать журнал незавершённой записи.", error); }
  }

  // A concurrent head on another device can displace our successfully
  // published generation *after this tab closes*. Remember which chunks this
  // installation actually verified so the next edit can reclaim those orphans
  // through the normal fresh head/reference checks. Never guess by age/prefix.
  async function readPublishedChunks() {
    if (!localArea) return null;
    try {
      const receipt = (await localArea.get(STORAGE_KEYS.publishedSyncChunks))[STORAGE_KEYS.publishedSyncChunks];
      if (receipt !== undefined && !validPendingJournal(receipt)) return null;
      const keys = (receipt?.chunkKeys ?? []).filter(key => Object.hasOwn(lastStored, key));
      for (const key of keys) (key.startsWith(STORAGE_KEYS.chunkPrefix) ? ownedCoreChunks : ownedFeatureChunks).add(key);
      return keys;
    } catch (error) { warn(logger, "Не удалось прочитать список опубликованных частей.", error); return null; }
  }

  async function rememberPublishedChunks(previous, published) {
    if (!previous) return;
    const key = STORAGE_KEYS.publishedSyncChunks;
    try {
      const existing = (await localArea.get(key))[key];
      if (existing !== undefined && !validPendingJournal(existing)) return;
      const chunkKeys = [...new Set([...previous, ...(existing?.chunkKeys ?? []), ...published])]
        .filter(k => Object.hasOwn(lastStored, k));
      await localArea.set({ [key]: { version: 1, chunkKeys } });
    } catch (error) {
      // Missing cleanup proof must never turn a verified save into a failure.
      warn(logger, "Не удалось запомнить опубликованные части.", error);
    }
  }

  async function rememberPendingChunks(keys) {
    for (const key of keys) {
      pendingSyncChunks.add(key);
      (key.startsWith(STORAGE_KEYS.chunkPrefix) ? ownedCoreChunks : ownedFeatureChunks).add(key);
    }
    await writePendingJournal();
  }

  // A published head may be the last reference proving an old chunk's ownership.
  // Journal it before either head moves; cleanup rechecks live references before removal.
  function journalPublication(staging = []) {
    const existing = [...ownedCoreChunks, ...ownedFeatureChunks].filter(key => isOwnedChunkKey(key) && Object.hasOwn(lastStored, key));
    return rememberPendingChunks([...existing, ...staging]);
  }

  async function writePendingJournal() {
    if (!localArea) return;
    if (!pendingJournalReadable) throw new Error("Recovery journal could not be read safely");
    const existing = (await localArea.get(STORAGE_KEYS.pendingSyncWrites))[STORAGE_KEYS.pendingSyncWrites];
    if (existing !== undefined && !validPendingJournal(existing)) throw new Error("Unknown pending sync journal");
    if (pendingSyncChunks.size) {
      const journal = { version: 1, chunkKeys: [...pendingSyncChunks] };
      if (initialCore?.chunkKeys.every(key => pendingSyncChunks.has(key))) journal.initialCore = initialCore;
      await localArea.set({ [STORAGE_KEYS.pendingSyncWrites]: journal });
    } else {
      await localArea.remove(STORAGE_KEYS.pendingSyncWrites);
    }
  }

  async function cleanupOwnedChunks() {
    const stored = await syncArea.get(null);
    assertSameHeads(lastStored, stored);
    lastStored = stored;
    const references = chunkReferences(stored);
    if (!references) return;
    const stale = [...ownedCoreChunks, ...ownedFeatureChunks].filter(key =>
      Object.hasOwn(stored, key) && !references.direct.has(key) &&
      !references.featurePrefixes.some(prefix => key.startsWith(prefix)));
    if (stale.length) await syncArea.remove(stale);
    for (const key of stale) delete lastStored[key];
    for (const owned of [ownedCoreChunks, ownedFeatureChunks]) {
      for (const key of owned) if (!Object.hasOwn(lastStored, key)) owned.delete(key);
    }
    // Referenced chunks are discoverable on the next load. Keep journal entries
    // only for staging that could not yet be retired (including partial heads).
    for (const key of pendingSyncChunks) {
      if (!Object.hasOwn(lastStored, key) || references.direct.has(key)) pendingSyncChunks.delete(key);
    }
    if (localArea && (await localArea.get(STORAGE_KEYS.pendingSyncWrites))[STORAGE_KEYS.pendingSyncWrites]) {
      try { await writePendingJournal(); }
      catch (error) { warn(logger, "Не удалось очистить журнал завершённой записи.", error); }
    }
  }

  function checkEditCapacity(descriptor, coreChunks, featurePayload, featureDescriptor, feature, writes, reserveBytes) {
    // Admission reserves two complete snapshots plus small-edit headroom. A
    // collection that merely fits once must not strand its owner afterwards.
    const simulated = { ...lastStored, ...writes };
    for (const key of [...ownedCoreChunks, ...ownedFeatureChunks, ...SYNC_HEAD_KEYS]) delete simulated[key];
    const reserveId = `${descriptor.generationId}-reserve`;
    const reserveKeys = descriptor.chunkKeys.map((_, index) => `${STORAGE_KEYS.chunkPrefix}${reserveId}:${index}`);
    const reserveCore = { ...descriptor, generationId: reserveId, chunkKeys: reserveKeys };
    const currentFeatures = feature?.chunks ?? Object.fromEntries(featureDescriptor.chunkKeys.map(key => [key, lastStored[key]]));
    const reserveFeatures = prepareFeatureGeneration(featurePayload, {
      generationId: `${featureDescriptor.generationId}-reserve`, createdAt: Date.now(), previousDescriptor: featureDescriptor
    });
    Object.assign(simulated, coreChunks, currentFeatures, reserveFeatures.chunks,
      Object.fromEntries(descriptor.chunkKeys.map((key, index) => [reserveKeys[index], coreChunks[key]])), {
        [STORAGE_KEYS.manifest]: { storageVersion: 1, active: reserveCore, previous: descriptor },
        [STORAGE_KEYS.backupManifest]: { storageVersion: 1, active: descriptor, previous: null },
        [FEATURE_KEYS.manifest]: reserveFeatures.manifest,
        [FEATURE_KEYS.backupManifest]: reserveFeatures.backupManifest
      });
    const usage = estimateSyncUsage(simulated, {});
    if (usage.totalBytes + reserveBytes > 102400 || usage.maxItemBytes > 8192 || usage.itemCount > 512) {
      throw new StorageCapacityError("Not enough sync space for subsequent edits");
    }
  }

  async function compactRecoveryHeads() {
    const stored = await syncArea.get(null);
    assertSameHeads(lastStored, stored);
    lastStored = stored;
    const current = lastValidManifest?.active;
    const read = readGeneration(stored, current);
    const features = lastFeatureDescriptor ? readFeatureGeneration(stored, lastFeatureDescriptor) : null;
    const safeFeatures = lastFeatureDescriptor ? Boolean(features) : readFeatureLayer(stored).status === "absent";
    if (!read || !safeFeatures || !chunkReferences(stored)) throw new StorageCapacityError("Cannot safely compact recovery data");
    const coreHead = { storageVersion: 1, active: current, previous: null };
    const featureHead = lastFeatureDescriptor ? { featureVersion: 1, active: lastFeatureDescriptor, previous: null } : null;
    const backups = { [STORAGE_KEYS.backupManifest]: coreHead,
      ...(featureHead ? { [FEATURE_KEYS.backupManifest]: featureHead } : {}) };
    const heads = { [STORAGE_KEYS.manifest]: coreHead,
      ...(featureHead ? { [FEATURE_KEYS.manifest]: featureHead } : {}) };
    // Both references point to already-verified data, never to staging. On any
    // partial rejection, stop before removal; at least the current copy remains.
    // Remember retiring generations before removing their references so a
    // restarted service can finish cleanup after a readback/remove failure.
    await journalPublication();
    await syncArea.set(backups);
    await syncArea.set(heads);
    const verified = await syncArea.get(null);
    for (const [key, value] of Object.entries({ ...backups, ...heads })) {
      if (!sameStorageValue(verified[key], value)) throw new Error("Recovery compaction readback failed");
    }
    if (readGeneration(verified, current)?.json !== read.json ||
      (features ? readFeatureGeneration(verified, lastFeatureDescriptor)?.json !== features.json
        : readFeatureLayer(verified).status !== "absent")) throw new Error("Compaction changed active data");
    lastStored = verified;
    await cleanupOwnedChunks();
  }

  async function cleanupFeatureChunks() {
    try {
      const stored = await syncArea.get(null);
      if (readFeatureLayer(stored).status !== "ready") return;
      const referenced = new Set();
      for (const manifest of [stored[FEATURE_KEYS.manifest], stored[FEATURE_KEYS.backupManifest]]) {
        for (const descriptor of [manifest?.active, manifest?.previous]) {
          if (descriptor && !readFeatureGeneration(stored, descriptor)) return;
          descriptor?.chunkKeys.forEach(key => referenced.add(key));
        }
      }
      const stale = [...ownedFeatureChunks].filter(key => Object.hasOwn(stored, key) && !referenced.has(key));
      if (stale.length) await syncArea.remove(stale);
      stale.forEach(key => ownedFeatureChunks.delete(key));
    } catch (error) { warn(logger, "Не удалось очистить прежние настройки иконок.", error); }
  }

  async function prepareBackground(background) {
    if (
      isNonEmptyString(background?.customAssetId, 200) &&
      background.customAssetAvailable === false
    ) {
      return {
        descriptor: { type: "custom", localAssetId: background.customAssetId },
        localBackground,
        removeLocalAfterCommit: false
      };
    }

    if (background?.type === "color" && COLOR_PATTERN.test(background.value || "")) {
      return {
        descriptor: { type: "color", value: background.value },
        localBackground,
        removeLocalAfterCommit: Boolean(localBackground)
      };
    }

    if (isImageDataUrl(background?.value)) {
      if (
        localBackground &&
        localBackground.dataUrl === background.value &&
        (!background.customAssetId || background.customAssetId === localBackground.id)
      ) {
        return {
          descriptor: { type: "custom", localAssetId: localBackground.id },
          localBackground,
          removeLocalAfterCommit: false
        };
      }

      if (!localArea) throw new Error("Local storage is unavailable for a custom background");
      const nextLocalBackground = {
        storageVersion: STORAGE_VERSION,
        id: createBackgroundId(),
        dataUrl: background.value
      };
      return {
        descriptor: { type: "custom", localAssetId: nextLocalBackground.id },
        localBackground: nextLocalBackground,
        stageLocalBeforeCommit: true,
        removeLocalAfterCommit: false
      };
    }

    if (isNonEmptyString(background?.customAssetId, 200)) {
      return {
        descriptor: { type: "custom", localAssetId: background.customAssetId },
        localBackground,
        removeLocalAfterCommit: false
      };
    }

    return {
      descriptor: { type: "default" },
      localBackground,
      removeLocalAfterCommit: Boolean(localBackground)
    };
  }

  async function stageBackground(prepared) {
    if (!prepared.stageLocalBeforeCommit) return;
    const existing = await localArea.get([STORAGE_KEYS.localBackground, STORAGE_KEYS.pendingBackground]);
    for (const key of [STORAGE_KEYS.localBackground, STORAGE_KEYS.pendingBackground]) {
      if (Object.hasOwn(existing, key) && !isValidLocalBackground(existing[key])) {
        throw new Error("Unsupported local background data");
      }
    }
    // A previous interrupted commit may be readable only from pending. Use the
    // validated core reference, not materialization (which can miss a transient
    // local read failure), to preserve that image before reusing the slot.
    const committed = readGeneration(lastStored, lastValidManifest?.active)?.payload.theme.background;
    const committedImage = committed?.type === "custom"
      ? [existing[STORAGE_KEYS.localBackground], existing[STORAGE_KEYS.pendingBackground]]
        .find(value => isValidLocalBackground(value) && value.id === committed.localAssetId)
      : null;
    if (committedImage && !sameLocalBackground(existing[STORAGE_KEYS.localBackground], committedImage)) {
      await localArea.set({ [STORAGE_KEYS.localBackground]: committedImage });
      const verified = await localArea.get(STORAGE_KEYS.localBackground);
      if (!sameLocalBackground(verified[STORAGE_KEYS.localBackground], committedImage)) {
        throw new Error("Previous local background readback failed");
      }
    }
    await localArea.set({ [STORAGE_KEYS.pendingBackground]: prepared.localBackground });
    const staged = await localArea.get(STORAGE_KEYS.pendingBackground);
    if (!sameLocalBackground(staged[STORAGE_KEYS.pendingBackground], prepared.localBackground)) {
      throw new Error("Staged local background readback failed");
    }
  }

  async function finalizeBackground(prepared) {
    if (!localArea) return;
    try {
      if (prepared.descriptor.type === "custom" && prepared.localBackground) {
        const stored = await localArea.get([STORAGE_KEYS.localBackground, STORAGE_KEYS.pendingBackground]);
        if (!sameLocalBackground(stored[STORAGE_KEYS.localBackground], prepared.localBackground)) {
          if (Object.hasOwn(stored, STORAGE_KEYS.localBackground) && !isValidLocalBackground(stored[STORAGE_KEYS.localBackground])) {
            throw new Error("Unsupported local background cache");
          }
          if (!sameLocalBackground(stored[STORAGE_KEYS.pendingBackground], prepared.localBackground)) {
            throw new Error("Committed local background is unavailable");
          }
          // Sync has been verified (or freshly read as an effective no-op).
          // Promotion is a compatibility cache; the pending copy remains usable
          // if promotion fails, including a partially applied local write.
          await localArea.set({ [STORAGE_KEYS.localBackground]: prepared.localBackground });
          const verified = await localArea.get(STORAGE_KEYS.localBackground);
          if (!sameLocalBackground(verified[STORAGE_KEYS.localBackground], prepared.localBackground)) {
            throw new Error("Committed local background readback failed");
          }
        }
        const pending = await localArea.get(STORAGE_KEYS.pendingBackground);
        if (sameLocalBackground(pending[STORAGE_KEYS.pendingBackground], prepared.localBackground)) {
          await localArea.remove(STORAGE_KEYS.pendingBackground);
        }
      } else if (prepared.removeLocalAfterCommit) {
        const stored = await localArea.get([STORAGE_KEYS.localBackground, STORAGE_KEYS.pendingBackground]);
        const known = [STORAGE_KEYS.localBackground, STORAGE_KEYS.pendingBackground]
          .filter(key => isValidLocalBackground(stored[key]));
        if (known.length) await localArea.remove(known);
        localBackground = null;
      }
    } catch (error) {
      // Cleanup/cache failure does not undo verified sync or erase its pending image.
      warn(logger, "Не удалось завершить сохранение локального фона.", error);
    }
  }

  async function migrateLegacyState(defaultState, publish) {
    if (!localArea) return null;

    let legacy;
    try {
      const stored = await localArea.get(STORAGE_KEYS.legacyState);
      legacy = stored[STORAGE_KEYS.legacyState];
    } catch (error) {
      warn(logger, "Не удалось прочитать данные предыдущей версии.", error);
      writable = false;
      return { ok: false, writable: false, source: "read-error", error: "read-failed", state: defaultState };
    }
    if (legacy === undefined) return null;

    let migratedState;
    try {
      migratedState = applyFolderChoice(normalizeLegacyState(legacy, defaultState), lastStored[SYNC_RECORDS.selection]);
    } catch (error) {
      warn(logger, "Данные предыдущей версии повреждены.", error);
      writable = false;
      return { ok: false, writable: false, source: "legacy", error: "invalid-data", state: defaultState };
    }

    // A mutation can shrink a collection that would not fit before applying its edit.
    if (!publish) return { ok: true, writable: true, source: "legacy", state: migratedState };

    const result = await saveLoadedSnapshot(migratedState, { state: migratedState, source: "legacy" });
    if (!result.ok) {
      return {
        ok: false,
        writable: true,
        source: "migration-error",
        error: result.error,
        state: migratedState
      };
    }

    return { ok: true, writable: true, source: "migrated", state: migratedState };
  }

  async function saveLoadedSnapshot(candidate, loaded, options = {}) {
    const result = await saveSnapshot(candidate, loaded, options);
    if (result.ok && loaded.source === "legacy") {
      try { await localArea.remove(STORAGE_KEYS.legacyState); }
      catch (error) { warn(logger, "Не удалось удалить данные предыдущей версии.", error); }
    }
    return result;
  }
}

function containsOnlyExistingIds(next, previous) {
  const existing = new Set(previous.map(item => item.id));
  return next.every(item => existing.has(item.id));
}

function isValidSiteRecord(site) {
  return isRecord(site) && Object.keys(site).every(key => ["title","url","folderId","emoji"].includes(key)) &&
    isNonEmptyString(site.title, 500) && Boolean(site.url) && normalizeWebUrl(site.url) === site.url &&
    isValidId(site.folderId) && (site.emoji === undefined || (Boolean(site.emoji) && normalizeSiteEmoji(site.emoji) === site.emoji));
}

function sameExceptSelection(a, b) {
  if (!a || !b || !a.background || !b.background) return false;
  // Compare the potentially multi-megabyte local wallpaper by value without serializing it.
  return sameStorageValue(a.background, b.background) &&
    sameStorageValue(a.links, b.links) && sameStorageValue(a.folders, b.folders) &&
    (a.shortcutsEnabled !== false) === (b.shortcutsEnabled !== false) && (a.showAllFolder !== false) === (b.showAllFolder !== false);
}

function effectivePayloadJson(payload) {
  const value = structuredClone(payload);
  delete value.featureState;
  if (value.preferences?.singleKeyShortcuts !== false && value.preferences?.showAllFolder !== false) {
    delete value.preferences;
  } else {
    value.preferences = {
      singleKeyShortcuts: value.preferences.singleKeyShortcuts !== false,
      ...(value.preferences.showAllFolder === false ? { showAllFolder: false } : {})
    };
  }
  return JSON.stringify(value);
}

function applicationStateToPayload(state, backgroundDescriptor = null) {
  if (!isRecord(state) || !Array.isArray(state.folders) || !Array.isArray(state.links)) {
    throw new TypeError("Invalid application state");
  }

  const folders = {};
  const folderOrder = [];
  for (const folder of state.folders) {
    if (!isRecord(folder) || !isValidId(folder.id) || !isNonEmptyString(folder.name, 200)) {
      throw new TypeError("Invalid folder");
    }
    if (Object.hasOwn(folders, folder.id)) throw new TypeError("Duplicate folder id");
    folders[folder.id] = { name: folder.name.trim() };
    folderOrder.push(folder.id);
  }

  const sites = {};
  const siteOrder = [];
  for (const link of state.links) {
    const normalizedUrl = normalizeWebUrl(link?.url);
    if (
      !isRecord(link) ||
      !isValidId(link.id) ||
      !isNonEmptyString(link.title, 500) ||
      !normalizedUrl ||
      !Object.hasOwn(folders, link.folderId)
    ) {
      throw new TypeError("Invalid site");
    }
    if (Object.hasOwn(sites, link.id)) throw new TypeError("Duplicate site id");
    const emoji = normalizeSiteEmoji(link.emoji);
    sites[link.id] = {
      title: link.title.trim(),
      url: normalizedUrl,
      folderId: link.folderId,
      ...(emoji ? { emoji } : {})
    };
    siteOrder.push(link.id);
  }

  if (!Object.hasOwn(folders, ROOT_FOLDER_ID)) throw new TypeError("Missing root folder");

  const selectedFolderId =
    (state.selectedFolderId === ROOT_FOLDER_ID && state.showAllFolder !== false) ||
    (state.selectedFolderId !== "all" && !Object.hasOwn(folders, state.selectedFolderId))
      ? "all"
      : state.selectedFolderId;

  const overlay = clampOverlay(state.background?.overlay);
  const overlayColor = COLOR_PATTERN.test(state.background?.overlayColor || "")
    ? state.background.overlayColor
    : "#f4f6f3";
  const background =
    backgroundDescriptor ||
    (state.background?.type === "color" && COLOR_PATTERN.test(state.background.value || "")
      ? { type: "color", value: state.background.value }
      : { type: "default" });
  const preferences =
    typeof state.shortcutsEnabled === "boolean" || state.showAllFolder === false
      ? {
          singleKeyShortcuts: state.shortcutsEnabled !== false,
          ...(state.showAllFolder === false ? { showAllFolder: false } : {})
        }
      : null;

  return {
    storageVersion: STORAGE_VERSION,
    sites,
    folders,
    layout: { siteOrder, folderOrder, selectedFolderId },
    theme: { background, overlay, overlayColor },
    ...(preferences ? { preferences } : {})
  };
}

async function payloadToApplicationState(payload, defaultState, localArea, logger) {
  const folders = payload.layout.folderOrder.map((id) => ({ id, name: payload.folders[id].name }));
  const links = payload.layout.siteOrder.map((id) => {
    const site = payload.sites[id];
    const emoji = normalizeSiteEmoji(site.emoji);
    return {
      id,
      title: site.title,
      url: site.url,
      folderId: site.folderId,
      ...(emoji ? { emoji } : {})
    };
  });
  const defaultBackground = structuredClone(defaultState.background);
  let background;
  let materializedLocalBackground = null;
  if (payload.theme.background.type === "color") {
    background = {
      type: "color",
      value: payload.theme.background.value,
      overlay: 0,
      overlayColor: payload.theme.overlayColor
    };
  } else if (payload.theme.background.type === "custom") {
    const localAssetId = payload.theme.background.localAssetId;
    materializedLocalBackground = await readLocalBackground(localArea, localAssetId, logger);
    background = {
      ...defaultBackground,
      type: materializedLocalBackground ? "image" : defaultBackground.type,
      value: materializedLocalBackground?.dataUrl || defaultBackground.value,
      overlay: clampOverlay(payload.theme.overlay),
      overlayColor: payload.theme.overlayColor,
      customAssetId: localAssetId,
      customAssetAvailable: Boolean(materializedLocalBackground)
    };
  } else {
    background = {
      ...defaultBackground,
      overlay: clampOverlay(payload.theme.overlay),
      overlayColor: payload.theme.overlayColor
    };
  }

  return {
    localBackground: materializedLocalBackground,
    state: {
      selectedFolderId:
        payload.layout.selectedFolderId === ROOT_FOLDER_ID && payload.preferences?.showAllFolder !== false
          ? "all"
          : payload.layout.selectedFolderId,
      folders,
      links,
      background,
      shortcutsEnabled: payload.preferences?.singleKeyShortcuts !== false,
      // Optional display data: malformed values fall back without discarding sites.
      ...(Object.hasOwn(defaultState, "showAllFolder") || Object.hasOwn(payload.preferences || {}, "showAllFolder")
        ? { showAllFolder: payload.preferences?.showAllFolder !== false }
        : {})
    }
  };
}

function readGeneration(stored, descriptor) {
  if (!isValidDescriptor(descriptor)) return null;
  const chunks = descriptor.chunkKeys.map((key) => stored[key]);
  if (chunks.some((chunk) => typeof chunk !== "string")) return null;

  const json = chunks.join("");
  if (encoder.encode(json).length !== descriptor.byteLength) return null;

  try {
    const payload = JSON.parse(json);
    return validateSyncPayload(payload) ? { json, payload } : null;
  } catch {
    return null;
  }
}

function isValidDescriptor(value) {
  return (
    isRecord(value) &&
    value.storageVersion === STORAGE_VERSION &&
    isNonEmptyString(value.generationId, 200) &&
    Array.isArray(value.chunkKeys) &&
    value.chunkKeys.length > 0 &&
    value.chunkKeys.length === value.chunkCount &&
    value.chunkKeys.every(
      (key, index) =>
        key === `${STORAGE_KEYS.chunkPrefix}${value.generationId}:${index}`
    ) &&
    Number.isSafeInteger(value.byteLength) &&
    value.byteLength > 0 &&
    Number.isFinite(value.createdAt)
  );
}

function normalizeManifest(value) {
  if (!isRecord(value) || value.storageVersion !== STORAGE_VERSION) return null;
  if (!isValidDescriptor(value.active)) return null;
  if (value.previous !== null && value.previous !== undefined && !isValidDescriptor(value.previous)) {
    return null;
  }
  return {
    storageVersion: STORAGE_VERSION,
    active: structuredClone(value.active),
    previous: value.previous ? structuredClone(value.previous) : null
  };
}

function normalizeLegacyState(legacy, defaultState) {
  if (!isRecord(legacy) || !Array.isArray(legacy.folders) || !Array.isArray(legacy.links)) {
    throw new TypeError("Invalid legacy state");
  }

  const folders = [];
  const folderIds = new Set();
  for (const folder of legacy.folders) {
    if (!isRecord(folder) || !isValidId(folder.id) || !isNonEmptyString(folder.name, 200)) {
      throw new TypeError("Invalid legacy folder");
    }
    if (folderIds.has(folder.id)) throw new TypeError("Duplicate legacy folder");
    folderIds.add(folder.id);
    folders.push({ id: folder.id, name: folder.name.trim() });
  }
  if (!folderIds.has(ROOT_FOLDER_ID)) {
    folders.unshift(structuredClone(defaultState.folders[0]));
    folderIds.add(ROOT_FOLDER_ID);
  }

  const linkIds = new Set();
  const links = legacy.links.map((link) => {
    const url = normalizeWebUrl(link?.url);
    if (
      !isRecord(link) ||
      !isValidId(link.id) ||
      linkIds.has(link.id) ||
      !isNonEmptyString(link.title, 500) ||
      !url
    ) {
      throw new TypeError("Invalid legacy site");
    }
    linkIds.add(link.id);
    return {
      id: link.id,
      title: link.title.trim(),
      url,
      folderId: folderIds.has(link.folderId) ? link.folderId : ROOT_FOLDER_ID
    };
  });

  const background = normalizeLegacyBackground(legacy.background, defaultState.background);
  const selectedFolderId =
    legacy.selectedFolderId === "all" ||
    (legacy.selectedFolderId !== ROOT_FOLDER_ID && folderIds.has(legacy.selectedFolderId))
      ? legacy.selectedFolderId
      : "all";

  return { selectedFolderId, folders, links, background };
}

function normalizeLegacyBackground(background, defaultBackground) {
  if (!isRecord(background)) return structuredClone(defaultBackground);
  const overlay = clampOverlay(background.overlay);
  const overlayColor = COLOR_PATTERN.test(background.overlayColor || "")
    ? background.overlayColor
    : defaultBackground.overlayColor;

  if (background.type === "color" && COLOR_PATTERN.test(background.value || "")) {
    return { type: "color", value: background.value, overlay: 0, overlayColor };
  }
  if (background.type === "image" && isImageDataUrl(background.value)) {
    return { type: "image", value: background.value, overlay, overlayColor };
  }
  return { ...structuredClone(defaultBackground), overlay, overlayColor };
}

async function readLocalBackground(localArea, localAssetId, logger) {
  if (!localArea) return null;
  try {
    const stored = await localArea.get([STORAGE_KEYS.localBackground, STORAGE_KEYS.pendingBackground]);
    const candidate = [stored[STORAGE_KEYS.localBackground], stored[STORAGE_KEYS.pendingBackground]]
      .find(value => isValidLocalBackground(value) && value.id === localAssetId);
    return candidate ? structuredClone(candidate) : null;
  } catch (error) {
    warn(logger, "Не удалось прочитать локальный фон.", error);
    return null;
  }
}

function isValidLocalBackground(value) {
  return (
    isRecord(value) &&
    value.storageVersion === STORAGE_VERSION &&
    isNonEmptyString(value.id, 200) &&
    isImageDataUrl(value.dataUrl)
  );
}

function sameLocalBackground(candidate, expected) {
  return isValidLocalBackground(candidate) && candidate.id === expected.id && candidate.dataUrl === expected.dataUrl;
}

function isImageDataUrl(value) {
  return typeof value === "string" && IMAGE_DATA_URL_PATTERN.test(value);
}

function splitUtf8(value, maxBytes) {
  const chunks = [];
  let chunk = "";
  let bytes = 0;

  for (const character of value) {
    const characterBytes = encoder.encode(character).length;
    if (chunk && bytes + characterBytes > maxBytes) {
      chunks.push(chunk);
      chunk = "";
      bytes = 0;
    }
    chunk += character;
    bytes += characterBytes;
  }

  if (chunk) chunks.push(chunk);
  return chunks;
}

const SYNC_HEAD_KEYS = [STORAGE_KEYS.manifest, STORAGE_KEYS.backupManifest, FEATURE_KEYS.manifest, FEATURE_KEYS.backupManifest];

function assertSameHeads(before, after) {
  if (SYNC_HEAD_KEYS.some(key => !sameStorageValue(before[key], after[key]))) {
    throw new Error("Stored generations changed while preparing a write");
  }
}

function isOwnedChunkKey(key) {
  return typeof key === "string" && /^minimalNewTab(?:Sync|Feature)Chunk:[a-z\d._:-]{1,200}:\d+$/i.test(key);
}

function validPendingJournal(value) {
  return isRecord(value) && value.version === 1 && Array.isArray(value.chunkKeys) &&
    value.chunkKeys.length <= 1024 && value.chunkKeys.every(isOwnedChunkKey) &&
    (value.initialCore === undefined || (isValidDescriptor(value.initialCore) &&
      value.initialCore.chunkKeys.every(key => value.chunkKeys.includes(key))));
}

function interruptedFirstWrite(stored, descriptor, records) {
  if (!descriptor || [STORAGE_KEYS.manifest, STORAGE_KEYS.backupManifest, FEATURE_KEYS.backupManifest]
    .some(key => Object.hasOwn(stored, key))) return [];
  const staged = readGeneration(stored, descriptor)?.payload;
  if (!staged?.featureState?.generationId) return [];
  const keys = [];
  const feature = stored[FEATURE_KEYS.manifest];
  if (Object.hasOwn(stored, FEATURE_KEYS.manifest)) {
    if (feature?.featureVersion !== 1 || feature.previous !== null ||
      feature.active?.generationId !== staged.featureState.generationId ||
      !readFeatureGeneration(stored, feature.active)) return [];
    keys.push(FEATURE_KEYS.manifest);
  }
  for (const key of Object.keys(stored)) {
    if (key.startsWith(FEATURE_KEYS.chunkPrefix) && !key.startsWith(FEATURE_KEYS.chunkPrefix + staged.featureState.generationId + ":")) return [];
  }
  for (const [id, record] of records) {
    if (!record?.added || record.generationId !== descriptor.generationId ||
      !Object.hasOwn(staged.sites, id) || staged.sites[id].siteRecord !== 1) return [];
    const { siteRecord, ...site } = staged.sites[id];
    if (!sameStorageValue(site, record.site)) return [];
    keys.push(SYNC_RECORDS.site + id);
  }
  return keys;
}

function chunkReferences(stored) {
  const direct = new Set(), featurePrefixes = new Set();
  for (const key of [STORAGE_KEYS.manifest, STORAGE_KEYS.backupManifest]) {
    if (!Object.hasOwn(stored, key)) continue;
    const manifest = normalizeManifest(stored[key]);
    if (!manifest) return null;
    for (const descriptor of [manifest.active, manifest.previous]) {
      if (!descriptor) continue;
      const read = readGeneration(stored, descriptor);
      if (!read) return null;
      descriptor.chunkKeys.forEach(key => direct.add(key));
      if (read.payload.featureState?.generationId) {
        featurePrefixes.add(`${FEATURE_KEYS.chunkPrefix}${read.payload.featureState.generationId}:`);
      }
    }
  }
  for (const key of [FEATURE_KEYS.manifest, FEATURE_KEYS.backupManifest]) {
    if (!Object.hasOwn(stored, key)) continue;
    const manifest = stored[key];
    if (manifest?.featureVersion !== 1 || !manifest.active) return null;
    for (const descriptor of [manifest.active, manifest.previous]) {
      if (!descriptor) continue;
      if (!readFeatureGeneration(stored, descriptor)) return null;
      descriptor.chunkKeys.forEach(key => direct.add(key));
    }
  }
  return { direct, featurePrefixes: [...featurePrefixes] };
}

function hasExactOrder(order, ids) {
  return (
    order.length === ids.length &&
    new Set(order).size === order.length &&
    order.every((id) => typeof id === "string" && ids.includes(id))
  );
}

function isValidId(value) {
  return typeof value === "string" && ID_PATTERN.test(value);
}

function isNonEmptyString(value, maxLength) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clampOverlay(value) {
  const numericValue = Number(value);
  return Number.isFinite(numericValue) ? Math.min(100, Math.max(0, numericValue)) : 0;
}

function createGenerationId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function createBackgroundId() {
  return `bg-${createGenerationId()}`;
}

function warn(logger, message, error) {
  if (typeof logger?.warn === "function") logger.warn(message, error);
}
