import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseBrowserProxy } from "../src/utils/browser.js";
const data = source => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
let serial = 0;
async function fixture({ verifyOnly = true, authenticated = true, pageUser = { member_id: 42, member_name: "fixture" }, failLaunch = false, resultData = { success: true }, title = "NodeSeek" } = {}) {
  const calls = { posts: 0, closed: 0, fetchFallback: 0, browserOptions: null };
  const proxyUrl = "http://fixture:fixture@proxy.invalid:1999";
  const page = { goto: async () => ({ status: () => 200 }), waitForTimeout: async () => {}, title: async () => title,
    locator: () => ({ innerText: async () => "正常论坛帖子：讨论手机验证", count: async () => 0 }),
    evaluate: async fn => {
      if (String(fn).includes("return Boolean")) {
        const saved = globalThis.__config__;
        try { globalThis.__config__ = { user: authenticated ? pageUser : null }; return fn(); }
        finally { if (saved === undefined) delete globalThis.__config__; else globalThis.__config__ = saved; }
      }
      if (String(fn).includes('method: "POST"')) { calls.posts++; return { status: 200, data: resultData, text: JSON.stringify(resultData) }; }
      return {};
    } };
  const id = `__nodeSeekFixture${serial++}`;
  globalThis[id] = { parseBrowserProxy, resolveChromiumExecutablePath: async () => "/fixture",
    launchBrowser: async opts => {
      calls.browserOptions = opts;
      if (failLaunch) throw new Error("fixture launch failed");
      return { newContext: async () => ({ addCookies: async () => {}, newPage: async () => page }), close: async () => { calls.closed++; } };
    } };
  let source = await readFile(new URL("../src/drivers/nodeseek.js", import.meta.url), "utf8");
  source = source.replace('"../utils/browser.js"', JSON.stringify(data(`export const {launchBrowser,parseBrowserProxy,resolveChromiumExecutablePath}=globalThis.${id};`)))
    .replace(/from "(\.[^"]+)"/g, (_, p) => `from "${new URL(p, new URL("../src/drivers/nodeseek.js", import.meta.url))}"`)
    .replace('import("playwright-core")', `import("${new URL("../node_modules/playwright-core/index.mjs", import.meta.url)}")`);
  const Driver = (await import(data(source))).default;
  const driver = new Driver({ key: "custom-nodeseek", verify_only: verifyOnly, experimental_signin_mode: "browser", browser_engine: "cloak",
    playwright_fallback_fetch: true, proxy_url: proxyUrl, timeout: 100 }, { "custom-nodeseek": { cookie: "session=fixture" } });
  driver.signInWithFetch = async () => { calls.fetchFallback++; return { success: true }; };
  return { driver, calls, proxyUrl };
}
test("read-only probe honors site credentials, browser engine and proxy auth without signing", async () => {
  const { driver, calls, proxyUrl } = await fixture();
  const result = await driver.signIn();
  assert.equal(result.success, true);
  assert.equal(result.details.clickedSignIn, false);
  assert.equal(calls.posts, 0);
  assert.equal(calls.fetchFallback, 0);
  assert.deepEqual(calls.browserOptions.launchOptions.proxy, parseBrowserProxy(proxyUrl));
  assert.equal(calls.browserOptions.siteConfig.browser_engine, "cloak");
  assert.equal(calls.closed, 1);
});
test("missing page user is unconfirmed, not expired", async () => {
  const { driver, calls } = await fixture({ authenticated: false });
  const result = await driver.signIn();
  assert.equal(result.success, false);
  assert.equal(result.details.failureType, "unconfirmed");
  assert.equal(calls.posts, 0);
});
test("current member_id and legacy id user schemas verify without a POST", async () => {
  for (const pageUser of [{ member_id: 42, member_name: "fixture" }, { id: 42 }, { username: "fixture" }]) {
    const { driver, calls } = await fixture({ pageUser });
    assert.equal((await driver.signIn()).success, true);
    assert.equal(calls.posts, 0);
  }
});
test("failed read-only browser probe cannot fall back to the signing endpoint", async () => {
  const { driver, calls } = await fixture({ failLaunch: true });
  assert.equal((await driver.signIn()).success, false);
  assert.equal(calls.fetchFallback, 0);
});
test("ordinary verification discussion does not count as a security challenge", async () => {
  const { driver, calls } = await fixture({ verifyOnly: false });
  assert.equal((await driver.signIn()).success, true);
  assert.equal(calls.posts, 1);
});
test("proxy authentication failure is separate from Cookie expiry and cannot trigger HTTP signing fallback", async () => {
  const { driver, calls } = await fixture();
  driver.signInWithPlaywright = async () => { throw new Error("net::ERR_INVALID_AUTH_CREDENTIALS"); };
  const result = await driver.signIn();
  assert.equal(result.details.failureType, "proxy_auth");
  assert.equal(calls.fetchFallback, 0);
});
test("HTTP 200 with an API failure or arbitrary HTML is not a successful sign-in", async () => {
  for (const resultData of [{ success: false, message: "今日签到失败" }, null]) {
    const { driver } = await fixture({ verifyOnly: false, resultData });
    assert.equal((await driver.signIn()).success, false);
  }
});
