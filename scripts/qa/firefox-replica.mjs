import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Gecko blocks WebDriver script execution in extension pages. Install a test
// copy with one extra static QA script in the page instead: the shipping JS,
// manifest, permissions and native storage are unmodified. The only transport
// is loopback in a disposable profile; neither Firefox Sync nor a real account
// is involved.
export async function firefoxReplica(extension, profileRoot) {
  const token = "/" + randomUUID(), report = createServer();
  let inbox, next, pending, seq = 0;
  function dispatch() {
    if (!next || !inbox || inbox.destroyed) return;
    inbox.end(JSON.stringify(next)); next = inbox = null;
  }
  report.on("request", async (req, res) => {
    if (req.url !== token || req.method !== "POST") { res.writeHead(404).end(); return; }
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const reply = JSON.parse(Buffer.concat(chunks));
    if (pending && reply.seq === pending.seq) {
      const prior = pending; pending = null; clearTimeout(prior.timer);
      if (reply.ok) prior.resolve(reply.value); else prior.reject(new Error(reply.error));
    }
    res.writeHead(200, { "access-control-allow-origin": "*", "content-type": "application/json", "cache-control": "no-store" });
    inbox = res; dispatch();
  });
  report.listen(0, "127.0.0.1"); await once(report, "listening");
  const testDir = join(profileRoot, "instrumented-addon");
  let driver, session, origin, log = "", startupError;
  async function request(path, method = "GET", body) {
    // A cold native Firefox profile on a hosted runner can take more than 30s
    // before the add-on is even installed. Do not extend the actual QA actions.
    const starting = method === "POST" && path === "/session";
    const deadline = AbortSignal.timeout(starting ? 90_000 : 30_000);
    let res;
    try {
      res = await fetch(origin + path, { method, headers: { "content-type": "application/json" },
        body: JSON.stringify(body), signal: deadline });
    } catch (error) {
      if (starting && deadline.aborted) throw new Error("Firefox did not start a WebDriver session within 90s: " + log, { cause: error });
      throw error;
    }
    const { value } = await res.json();
    if (!res.ok) throw Error(value.message || res.statusText);
    return value;
  }
  async function close() {
    if (inbox && !inbox.destroyed) inbox.end(JSON.stringify({ action: "close" }));
    report.close(); report.closeAllConnections();
    try { if (session) await request("/session/" + session, "DELETE"); } finally { driver?.kill(); }
  }
  try {
    await cp(extension, testDir, { recursive: true });
    for (const name of ["device-actions.mjs", "firefox-driver.mjs"]) await cp(new URL(name, import.meta.url), join(testDir, name));
    const html = await readFile(join(extension, "newtab.html"), "utf8");
    await writeFile(join(testDir, "newtab.html"), html.replace("</body>", '<script type="module" src="firefox-driver.mjs"></script></body>'));
    await writeFile(join(testDir, "qa-config.json"), JSON.stringify("http://127.0.0.1:" + report.address().port + token));
    driver = spawn(process.env.GECKODRIVER || "geckodriver", ["--host", "127.0.0.1", "--port", "0", "--profile-root", profileRoot],
      { stdio: ["ignore", "pipe", "pipe"] });
    driver.on("error", e => { startupError = e; });
    for (const stream of [driver.stdout, driver.stderr]) stream.on("data", data => {
      log = (log + data).slice(-4000);
      const match = log.match(/Listening on (127\.0\.0\.1:\d+)/); if (match) origin = "http://" + match[1];
    });
    for (let i = 0; i < 150 && !origin; i++) {
      if (startupError) throw startupError;
      if (driver.exitCode !== null) throw Error(log);
      await new Promise(r => setTimeout(r, 40));
    }
    if (!origin) throw Error("GeckoDriver did not start: " + log);
    const caps = await request("/session", "POST", { capabilities: { alwaysMatch: { browserName: "firefox",
      "moz:firefoxOptions": { args: ["-headless", "-no-remote"], ...(process.env.FIREFOX_BINARY ? { binary: process.env.FIREFOX_BINARY } : {}), prefs: {
        "network.proxy.type": 1, "network.proxy.http": "127.0.0.1", "network.proxy.http_port": 9,
        "network.proxy.ssl": "127.0.0.1", "network.proxy.ssl_port": 9, "network.proxy.no_proxies_on": "localhost, 127.0.0.1",
        "browser.download.folderList": 2, "browser.download.dir": profileRoot, "browser.download.useDownloadDir": true
      } } } } });
    session = caps.sessionId;
    const install = path => request("/session/" + session + "/moz/addon/install", "POST", { path, temporary: true });
    if (await install(testDir) !== "minimal-new-tab@nurfinn.com") throw Error("Unexpected add-on installed");
    await install(fileURLToPath(new URL("../../tests/fixtures/qa-open-default-tab/", import.meta.url)));
    function run(action, arg) {
      if (pending) throw Error("Only one QA action at a time");
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { pending = next = null; reject(Error("Firefox QA timed out: " + action)); }, 15000);
        pending = { seq: ++seq, resolve, reject, timer }; next = { seq, action, arg }; dispatch();
      });
    }
    return { version: caps.capabilities.browserVersion, close, run, reload: () => run("reload") };
  } catch (error) { await close(); throw error; }
}
