import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseBrowserProxy } from "../src/utils/browser.js";
const data = source => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
let serial = 0;
async function fixture({ verifyOnly = true, httpResult } = {}) {
  const calls = { requests: [], launches: 0, closed: 0, cookies: [], navigation: [] };
  const id = `__nodeLocFixture${serial++}`;
  let signed = false;
  const page = {
    waitForFunction: async () => {},
    goto: async url => { calls.navigation.push(url); return { ok: () => true, status: () => 200 }; },
    evaluate: async (_fn, { path, options }) => {
      calls.requests.push({ path, ...options });
      if (options.method === "POST") { signed = true; return { status: 200, json: { points: 5, balance: 42 } }; }
      return { status: 200, json: path === "/api/v1/checkin" ? { checked_in_today: signed } : { balance: 37 } };
    },
  };
  globalThis[id] = { parseBrowserProxy, resolveChromiumExecutablePath: async () => "/fixture",
    wantsHttpMode: () => Boolean(httpResult), allowsHttpFallback: () => true, runSiteHttp: async () => httpResult,
    launchBrowser: async options => {
      calls.launches++; calls.proxy = options.launchOptions.proxy;
      return { newContext: async () => ({ addCookies: async cookies => { calls.cookies = cookies; }, newPage: async () => page }),
        close: async () => { calls.closed++; } };
    } };
  let source = await readFile(new URL("../src/drivers/nodeloc.js", import.meta.url), "utf8");
  source = source.replace('"../utils/browser.js"', JSON.stringify(data(`export const {launchBrowser,parseBrowserProxy,resolveChromiumExecutablePath}=globalThis.${id};`)))
    .replace('"../utils/site-http.js"', JSON.stringify(data(`export const {wantsHttpMode,allowsHttpFallback,runSiteHttp}=globalThis.${id};`)))
    .replace(/from "(\.[^"]+)"/g, (_, p) => `from "${new URL(p, new URL("../src/drivers/nodeloc.js", import.meta.url))}"`)
    .replace('import("playwright-core")', `import("${new URL("../node_modules/playwright-core/index.mjs", import.meta.url)}")`);
  const Driver = (await import(data(source))).default;
  const driver = new Driver({ key: "nodeloc", base_url: "https://nodeloc.com", verify_only: verifyOnly,
    proxy_url: "http://fixture:fixture@proxy.invalid:1999" }, { nodeloc: { cookie: 'rc_t="fixture=value=="' } });
  return { driver, calls };
}
test("browser uses canonical host and current APIs without changing cookie values or setting a static header", async () => {
  const { driver, calls } = await fixture();
  const result = await driver.signIn();
  assert.equal(result.success, true);
  assert.equal(calls.closed, 1);
  assert.deepEqual(calls.navigation, ["https://www.nodeloc.com/"]);
  assert.equal(calls.cookies[0].value, '"fixture=value=="');
  assert.equal(calls.cookies[0].url, "https://www.nodeloc.com/");
  assert.equal(calls.proxy.username, "fixture");
  assert.ok(calls.requests.every(call => call.method === "GET" && call.path.startsWith("/api/v1/")));
});
test("browser makes one claim and verifies its result", async () => {
  const { driver, calls } = await fixture({ verifyOnly: false });
  const result = await driver.signIn();
  assert.equal(result.success, true);
  assert.equal(result.details.rewardEnergy, 5);
  assert.equal(calls.requests.filter(call => call.method === "POST").length, 1);
});
test("uncertain HTTP claim and confirmed expiry never trigger a second transport", async () => {
  for (const details of [{ clickedSignIn: true, failureType: "unconfirmed" }, { failureType: "auth_expired" }]) {
    const { driver, calls } = await fixture({ httpResult: { success: false, details } });
    assert.equal((await driver.signIn()).success, false);
    assert.equal(calls.launches, 0);
  }
});
