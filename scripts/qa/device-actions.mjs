// Fixed actions for our synthetic QA profile. No arbitrary script evaluation.
export const actions = {
  version: () => (globalThis.browser || chrome).runtime.getManifest().version,
  ready: async () => {
    const api = globalThis.browser || chrome;
    return Boolean(document.querySelector("#folderRow [data-folder]")) &&
      (await import(api.runtime.getURL("newtab.js"))).updateSafety.getBlockReason() === null;
  },
  raw: () => (globalThis.browser || chrome).storage.sync.get(null),
  seed: async state => {
    const api = globalThis.browser || chrome;
    return (await (await import(api.runtime.getURL("storage-service.mjs"))).createStorageService().save(state)).ok;
  },
  interruptFirstAdd: async ({ initial, site }) => {
    const api = globalThis.browser || chrome;
    const { createStorageService, STORAGE_KEYS } = await import(api.runtime.getURL("storage-service.mjs"));
    const { SYNC_RECORDS } = await import(api.runtime.getURL("sync-records.mjs"));
    const sync = api.storage.sync;
    const key = SYNC_RECORDS.site + site.id;
    // Use native storage for all reads/writes. Inject just the subset of the
    // final set that survived an interrupted publication.
    const service = createStorageService({ logger: null, syncArea: {
      get: keys => sync.get(keys), remove: keys => sync.remove(keys),
      async set(values) {
        if (!Object.hasOwn(values, STORAGE_KEYS.manifest)) return sync.set(values);
        await sync.set({ [key]: values[key] });
        throw new Error("Interrupted first publication");
      }
    } });
    const result = await service.update(initial, state => { state.links.unshift(site); });
    return result.error;
  },
  retryFirstAdd: async ({ initial, site }) => {
    const api = globalThis.browser || chrome;
    const { createStorageService } = await import(api.runtime.getURL("storage-service.mjs"));
    const result = await createStorageService().update(initial, state => { state.links.unshift(site); });
    return result.ok ? "saved" : result.error;
  },
  importJson: async contents => {
    const el = id => document.getElementById(id);
    const waitFor = async condition => {
      for (let i = 0; i < 300; i++) {
        if (!el("importError").hidden) throw Error(el("importError").textContent);
        if (condition()) return;
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      throw Error("Timed out during JSON import");
    };
    el("settingsButton").click();
    el("backupSettingsTab").click();
    const transfer = new DataTransfer();
    transfer.items.add(new File([contents], "recovery.json", { type: "application/json" }));
    el("importBackupInput").files = transfer.files;
    el("importBackupInput").dispatchEvent(new Event("change", { bubbles: true }));
    await waitFor(() => !el("confirmImportButton").hidden);
    el("confirmImportButton").click();
    await waitFor(() => !el("importStatus").hidden);
    document.querySelector('#settingsDialog [data-close="settingsDialog"]').click();
  },
  renameSite: ({ id, title }) => {
    document.querySelector('[data-edit-link="' + CSS.escape(id) + '"]').click();
    const input = document.getElementById("linkTitle");
    input.value = title;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("linkSubmitButton").click();
  },
  restore: async data => {
    const s = (globalThis.browser || chrome).storage.sync;
    const current = await s.get(null);
    const writes = Object.fromEntries(Object.entries(data).filter(([k, v]) => JSON.stringify(current[k]) !== JSON.stringify(v)));
    const obsolete = Object.keys(current).filter(k => !Object.hasOwn(data, k));
    if (Object.keys(writes).length) await s.set(writes);
    if (obsolete.length) await s.remove(obsolete);
  },
  add: name => {
    const el = id => document.getElementById(id);
    el("addLinkButton").click();
    for (const [id, val] of [["linkTitle", name], ["linkUrl", "https://new.invalid/" + name], ["linkFolder", "work"]]) {
      el(id).value = val; el(id).dispatchEvent(new Event("input", { bubbles: true }));
      el(id).dispatchEvent(new Event("change", { bubbles: true }));
    }
    el("linkSubmitButton").click();
  },
  select: id => [...document.querySelectorAll("#folderRow [data-folder]")].find(node => node.dataset.folder === id).click(),
  count: () => Number(document.querySelector('[data-folder="all"] .folder-count')?.textContent),
  titles: () => [...document.querySelectorAll("#linksGrid .link-title")].map(el => el.textContent),
  backup: async () => {
    const el = id => document.getElementById(id);
    el("settingsButton").click(); el("backupSettingsTab").click();
    const create = URL.createObjectURL;
    let timer;
    try {
      // Read the actual bytes of the UI's JSON download.
      const file = new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error("No backup generated")), 5000);
        URL.createObjectURL = blob => { resolve(blob.text()); return create.call(URL, blob); };
      });
      el("exportBackupButton").click();
      return JSON.parse(await file).data;
    } finally {
      clearTimeout(timer); URL.createObjectURL = create;
      document.querySelector('#settingsDialog [data-close="settingsDialog"]').click();
    }
  }
};
