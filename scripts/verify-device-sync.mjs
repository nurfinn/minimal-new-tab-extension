import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildChromeRelease } from "./build-chrome.mjs";
import { buildFirefoxRelease } from "./build-firefox.mjs";
import { firefoxReplica } from "./qa/firefox-replica.mjs";
import { actions } from "./qa/device-actions.mjs";
import { verifyRecovery } from "./qa/verify-recovery.mjs";

const output = await mkdtemp(join(tmpdir(), "minimal-tab-device-sync-"));
const reports = [];
const recovery = [];
const seed = { selectedFolderId: "work", showAllFolder: true, shortcutsEnabled: true,
  folders: [{ id: "root", name: "Favorites" }, { id: "work", name: "Work" }, { id: "personal", name: "Personal" }],
  links: Array.from({ length: 42 }, (_, n) => ({ id: "base-" + n, title: "Seed " + n, url: "https://fixture.invalid/" + n,
    folderId: n % 2 ? "personal" : "work", ...(n === 0 ? { emoji: "🌿" } : {}) })),
  background: { type: "image", value: "images/default-background.png", overlay: 0, overlayColor: "#17122b" } };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const until = async (read, message) => {
  for (let n = 0; n < 200; n++) { if (await read()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.fail(message);
};
const ready = p => until(() => p.run("ready"), "Extension did not become idle");
const raw = p => p.run("raw");

async function chromeReplica(extension, profile) {
  const { chromium } = createRequire(process.env.PLAYWRIGHT_MODULE || import.meta.url)("playwright");
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true,
    args: ["--disable-background-networking", "--proxy-server=http://127.0.0.1:9", "--disable-extensions-except=" + extension, "--load-extension=" + extension] });
  try {
    await context.route(/^https?:/, route => route.abort());
    const page = context.pages()[0] || await context.newPage(); await page.goto("chrome://newtab/");
    return { version: context.browser().version(), close: () => context.close(),
      run: (action, arg) => page.evaluate(actions[action], arg), reload: () => page.reload() };
  } catch (error) { await context.close(); throw error; }
}

const restore = (p, data) => p.run("restore", data);
const reload = async p => { await p.reload(); await ready(p); };
const add = async (p, name) => { await p.run("add", name); await ready(p); };
const count = p => p.run("count");
const backup = p => p.run("backup");
function merge(base, list, serverFirst) {
  const result = structuredClone(base);
  for (const replica of list) for (const key of new Set([...Object.keys(base), ...Object.keys(replica)])) {
    if (same(replica[key], base[key]) || (serverFirst && !same(result[key], base[key]))) continue;
    if (Object.hasOwn(replica, key)) result[key] = replica[key]; else delete result[key];
  }
  return result;
}
function verify(data, added) {
  assert.deepEqual(data.links.map(x => x.url).sort(), [...seed.links.map(x => x.url), ...added.map(x => "https://new.invalid/" + x)].sort());
  for (const link of seed.links) assert.deepEqual(data.links.find(x => x.id === link.id), link);
  for (const name of added) assert.equal(data.links.find(x => x.title === name)?.folderId, "work");
}
const platforms = process.argv[2] ? [process.argv[2]] : ["chrome", "firefox"];
for (const platform of platforms) {
  assert.ok(["chrome", "firefox"].includes(platform));
  const extension = join(output, platform);
  const archive = process.env.SYNC_QA_RELEASE_DIR
    ? join(process.env.SYNC_QA_RELEASE_DIR, "minimal-new-tab-" + platform + "-v1.7.1.zip") : join(output, platform + ".zip");
  if (!process.env.SYNC_QA_RELEASE_DIR) await (platform === "chrome" ? buildChromeRelease : buildFirefoxRelease)({
    outputDir: join(output, "built-" + platform), archivePath: archive
  });
  const sha256 = createHash("sha256").update(await readFile(archive)).digest("hex");
  execFileSync("unzip", ["-q", archive, "-d", extension]);
  const replicas = [];
  try {
    for (const id of ["A", "B"]) {
      const profile = join(output, platform + "-" + id); await mkdir(profile);
      const p = platform === "chrome" ? await chromeReplica(extension, profile) : await firefoxReplica(extension, profile);
      replicas.push(p); await ready(p);
      assert.equal(await p.run("version"), "1.7.1");
    }
    const [a, b] = replicas;
    console.log(platform, a.version, "two native extension profiles ready");
    const checks = await verifyRecovery(a, b, { ready, reload, restore, raw, backup, count, platform });
    recovery.push(...checks.map(scenario => ({ platform, version: a.version, sha256, scenario })));
    // These are separate fixtures, not a sync delivery. Discard both before
    // seeding: the 417-site profile intentionally leaves no room for a third head.
    for (const p of replicas) { await restore(p, {}); await reload(p); }
    assert.equal(await a.run("seed", seed), true);
    const base = await raw(a);
    for (const scenario of ["add+folder", "add+add"]) for (const order of ["AB", "BA"]) {
      for (const p of replicas) { await restore(p, base); await reload(p); assert.equal(await count(p), 42); }
      await add(a, "on-a");
      if (scenario === "add+folder") { await b.run("select", "personal"); await ready(b); }
      else await add(b, "on-b");
      const before = await Promise.all(replicas.map(backup));
      verify(before[0], ["on-a"]); verify(before[1], scenario === "add+folder" ? [] : ["on-b"]);
      const local = await Promise.all(replicas.map(raw));
      const data = merge(base, order === "AB" ? local : local.reverse(), platform === "firefox");
      const added = scenario === "add+folder" ? ["on-a"] : ["on-a", "on-b"];
      let agreed;
      for (const p of replicas) {
        await restore(p, data);
        await until(async () => await count(p) === 42 + added.length, "Open tab did not reflect remote sites");
        for (const refresh of [false, true]) {
          if (refresh) await reload(p);
          const result = await backup(p); verify(result, added);
          if (agreed) assert.deepEqual(result, agreed); else agreed = result;
          if (scenario === "add+folder") assert.equal(result.selectedFolderId, "personal");
        }
        await p.run("select", "work"); await ready(p);
        assert.deepEqual((await p.run("titles")).sort(),
          [...seed.links.filter(x => x.folderId === "work").map(x => x.title), ...added].sort());
      }
      reports.push({ platform, version: a.version, sha256, scenario, order, sites: 42 + added.length });
      console.log("PASS", platform, scenario, order, 42 + added.length, "sites on both devices, open / reloaded / JSON");
    }
  } finally { await Promise.allSettled(replicas.map(p => p.close())); }
}
await writeFile(join(output, "report.json"), JSON.stringify({ transport: "local replay; native storage, two unsigned-in profiles per browser", reports, recovery }, null, 2));
console.log("Report:", join(output, "report.json"));
