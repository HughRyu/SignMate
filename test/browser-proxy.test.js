import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { parseBrowserProxy, buildCloakLaunchOptions, buildPlaywrightLaunchOptions, resolveChromiumExecutablePath } from "../src/utils/browser.js";
import BaseDriver from "../src/drivers/base.js";
import { confirmedAuthFailure } from "../src/utils/failure-policy.js";

test("proxy authentication failure never invalidates site cookies or retries the same broken proxy", async () => {
  let calls = 0;
  class Driver extends BaseDriver {
    async signIn() { calls++; throw new Error("page.goto: net::ERR_INVALID_AUTH_CREDENTIALS"); }
  }
  const result = await new Driver({ retry: 2 }, {}).runWithRetry();
  assert.equal(calls, 1);
  assert.equal(result.details.failureType, "proxy_auth");
  assert.equal(confirmedAuthFailure(result), false);
});

test("HTTP proxy auth is split and preserved through both browser launch adapters", () => {
  const proxy = parseBrowserProxy("http://fixture-user:fixture%3Ap%40ss@127.0.0.1:1999");
  assert.deepEqual(proxy, { server: "http://127.0.0.1:1999", username: "fixture-user", password: "fixture:p@ss" });
  assert.deepEqual(buildPlaywrightLaunchOptions({ proxy }).proxy, proxy);
  assert.deepEqual(buildPlaywrightLaunchOptions({ proxy: { server: "http://fixture-user:fixture%3Ap%40ss@127.0.0.1:1999" } }).proxy, proxy);
  assert.deepEqual(buildCloakLaunchOptions({ proxy }).proxy, proxy);
  assert.deepEqual(buildCloakLaunchOptions({ proxy: { server: "http://fixture-user:fixture%3Ap%40ss@127.0.0.1:1999" } }).proxy, proxy);
  assert.deepEqual(buildCloakLaunchOptions({ proxy: "http://fixture-user:fixture%3Ap%40ss@127.0.0.1:1999" }).proxy, proxy);
  assert.equal(parseBrowserProxy(""), undefined);
  assert.equal(parseBrowserProxy("127.0.0.1:1999").server, "http://127.0.0.1:1999");
});

test("CloakBrowser's actual proxy resolver retains the separated credentials", async () => {
  const { resolveProxyConfig } = await import("../node_modules/cloakbrowser/dist/proxy.js");
  const proxy = parseBrowserProxy("http://fixture-user:fixture-password@127.0.0.1:1999");
  const result = resolveProxyConfig(buildCloakLaunchOptions({ proxy }).proxy);
  const effective = result.proxyOption || parseBrowserProxy(result.proxyArgs.find(arg => arg.startsWith("--proxy-server=")).slice("--proxy-server=".length));
  assert.equal(effective.username, "fixture-user");
  assert.equal(effective.password, "fixture-password");
});

test("real Chromium navigates through an authenticated fixture proxy", { skip: process.env.SIGNMATE_BROWSER_INTEGRATION !== "1" }, async () => {
  const auth = "Basic " + Buffer.from("fixture-user:fixture-password").toString("base64");
  let authenticated = 0;
  const server = createServer((req, res) => {
    if (req.headers["proxy-authorization"] !== auth) {
      res.writeHead(407, { "Proxy-Authenticate": 'Basic realm="signmate-fixture"' }); res.end(); return;
    }
    authenticated++;
    res.writeHead(200, { "Content-Type": "text/html" }); res.end("<title>Authenticated proxy fixture</title>");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let browser;
  try {
    const edge = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
    const executablePath = existsSync(edge) ? edge : await resolveChromiumExecutablePath(chromium);
    const proxyUrl = `http://fixture-user:fixture-password@127.0.0.1:${server.address().port}`;
    // Reproduce the production failure with the old representation first.
    browser = await chromium.launch(buildPlaywrightLaunchOptions({ executablePath, headless: true,
      proxy: { server: proxyUrl }, args: ["--no-sandbox"] }));
    const oldPage = await browser.newPage();
    await assert.rejects(oldPage.goto("http://signmate-fixture.invalid/", { timeout: 15000 }),
      /ERR_INVALID_AUTH_CREDENTIALS|ERR_NO_SUPPORTED_PROXIES|ERR_PROXY_CONNECTION_FAILED/);
    await browser.close(); browser = undefined;
    const proxy = parseBrowserProxy(proxyUrl);
    browser = await chromium.launch(buildPlaywrightLaunchOptions({ executablePath, headless: true, proxy, args: ["--no-sandbox"] }));
    const page = await browser.newPage();
    await page.goto("http://signmate-fixture.invalid/", { timeout: 15000 });
    assert.equal(await page.title(), "Authenticated proxy fixture");
    assert.ok(authenticated > 0);
  } finally {
    await browser?.close(); server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});
