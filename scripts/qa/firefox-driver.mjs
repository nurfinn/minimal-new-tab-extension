// Test-only entry point. It is not in either shipping allowlist.
import { actions } from "./device-actions.mjs";
const endpoint = await (await fetch(new URL("./qa-config.json", import.meta.url))).json();
const reloadKey = "qa-sync-reload";
let reply = { seq: Number(sessionStorage.getItem(reloadKey)) || 0, ok: true };
sessionStorage.removeItem(reloadKey);
for (;;) {
  const response = await fetch(endpoint, { method: "POST", body: JSON.stringify(reply), cache: "no-store", credentials: "omit" });
  if (!response.ok) break;
  const { seq, action, arg } = await response.json();
  if (action === "close") break;
  if (action === "reload") { sessionStorage.setItem(reloadKey, String(seq)); location.reload(); break; }
  try {
    if (!Object.hasOwn(actions, action)) throw Error("Unknown QA action");
    reply = { seq, ok: true, value: await actions[action](arg) };
  } catch (error) { reply = { seq, ok: false, error: error.message }; }
}
