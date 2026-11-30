// Device-local delivery receipt for a folder choice, not a second collection.
// Keep the original head key/opaque token so older open tabs still agree on
// which input wins. Only an unconfirmed choice has a small per-token entry.
const HEAD = "minimalNewTabFolderSelectionIntent";
const entry = token => HEAD + ":" + token;

export function createFolderSelectionJournal(createId, getArea = () => globalThis.localStorage) {
  function finish(token) {
    if (!token) return;
    // An older tab can finish after a newer one: never delete the shared head
    // or any other choice's entry in response to an asynchronous completion.
    try { getArea().removeItem(entry(token)); } catch { /* optional local storage */ }
  }
  return {
    claim(folderId) {
      const token = createId();
      try {
        const area = getArea();
        const previous = area.getItem(HEAD);
        if (folderId) area.setItem(entry(token), folderId);
        try { area.setItem(HEAD, token); }
        catch { finish(token); return null; }
        finish(previous);
        return token;
      } catch { return null; } // in-memory navigation still works
    },
    owns(token) {
      if (!token) return true;
      try { return getArea().getItem(HEAD) === token; } catch { return true; }
    },
    pending() {
      try {
        const area = getArea();
        const intent = area.getItem(HEAD);
        const folderId = intent && area.getItem(entry(intent));
        return folderId ? { intent, folderId } : null;
      } catch { return null; }
    },
    canApply({ intent, folderId }) {
      if (!intent) return true;
      try {
        const area = getArea();
        return area.getItem(HEAD) === intent && area.getItem(entry(intent)) === folderId;
      } catch { return true; }
    },
    finish
  };
}
