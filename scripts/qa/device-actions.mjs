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
