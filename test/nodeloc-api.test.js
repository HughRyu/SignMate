import test from "node:test";
import assert from "node:assert/strict";
import { MockAgent, getGlobalDispatcher, setGlobalDispatcher } from "undici";
import { nodeLocOrigin, runNodeLocApi } from "../src/drivers/nodeloc-api.js";
import { runSiteHttp } from "../src/utils/site-http.js";

const response = (json, status = 200, text = "") => ({ json, status, text });
async function run(replies, verifyOnly = false) {
  const calls = [];
  const result = await runNodeLocApi({ verifyOnly, request: async (path, options) => {
    calls.push({ path, ...options });
    assert.ok(replies.length, "unexpected request");
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  } });
  return { result, calls };
}
test("canonical origin follows the actual www host, without carrying a base path", () => {
  assert.equal(nodeLocOrigin("https://nodeloc.com/old"), "https://www.nodeloc.com");
  assert.equal(nodeLocOrigin("https://www.nodeloc.com/"), "https://www.nodeloc.com");
  assert.throws(() => nodeLocOrigin("file:///private"));
});
test("new API verification is read-only even for an unsigned account", async () => {
  const { result, calls } = await run([response({ checked_in_today: false }), response({ balance: 0 })], true);
  assert.equal(result.success, true);
  assert.equal(result.details.authenticated, true);
  assert.equal(result.details.clickedSignIn, false);
  assert.equal(result.details.totalEnergy, 0);
  assert.ok(calls.every(call => call.method === "GET"));
});
test("already-signed status does not claim again; optional metrics may fail", async () => {
  const { result, calls } = await run([response({ checked_in_today: true }), new Error("network")]);
  assert.equal(result.success, true);
  assert.equal(result.details.alreadySigned, true);
  assert.ok(calls.every(call => call.method === "GET"));
});
test("claim uses one idempotency key and confirms via a separate status query", async () => {
  const { result, calls } = await run([response({ checked_in_today: false }),
    response({ points: 5, balance: 123 }), response({ checked_in_today: true })]);
  assert.equal(result.success, true);
  assert.equal(result.details.rewardEnergy, 5);
  assert.equal(result.details.totalEnergy, 123);
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
  assert.match(calls[1].headers["Idempotency-Key"], /^[a-f\d-]{36}$/);
});
test("a concurrent already_checked_in response is reconciled without duplicate submission", async () => {
  const { result, calls } = await run([response({ checked_in_today: false }),
    response({ error: { code: "already_checked_in" } }, 409), response({ checked_in_today: true }), response({ balance: 12 })]);
  assert.equal(result.success, true);
  assert.equal(result.details.alreadySigned, true);
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
});
for (const reply of [response(null, 404, "nginx 404"), response({}, 500), response({}),
  response({ checked_in_today: true, success: false }), response(null, 403, "Just a moment...")]) {
  test(`HTTP ${reply.status} / unexpected payload is never Cookie expiry`, async () => {
    const { result, calls } = await run([reply]);
    assert.equal(result.success, false);
    assert.notEqual(result.details.failureType, "auth_expired");
    assert.equal(calls.length, 1);
  });
}
test("only the site's explicit JSON unauthorized response establishes expiry", async () => {
  const { result } = await run([response({ error: { code: "unauthorized" } }, 401)]);
  assert.equal(result.details.failureType, "auth_expired");
  const html = await run([response(null, 401, "proxy login")]);
  assert.equal(html.result.details.failureType, "unconfirmed");
});
for (const last of [new Error("lost response"), response(null, 503)]) test("uncertain submission never repeats", async () => {
  const { result, calls } = await run([response({ checked_in_today: false }), last, response({ checked_in_today: false })]);
  assert.equal(result.success, false);
  assert.equal(result.details.clickedSignIn, true);
  assert.equal(result.details.failureType, "unconfirmed");
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
});
test("real HTTP adapter uses the current API, canonical host, cookies, and no claim in verify mode", async () => {
  const previous = getGlobalDispatcher();
  const mock = new MockAgent(); mock.disableNetConnect(); setGlobalDispatcher(mock);
  const pool = mock.get("https://www.nodeloc.com");
  pool.intercept({ path: "/api/v1/checkin", method: "GET", headers: { cookie: "rc_t=fixture" } })
    .reply(200, { checked_in_today: false });
  pool.intercept({ path: "/api/v1/points", method: "GET" }).reply(200, { balance: 42 });
  try {
    const result = await runSiteHttp({ key: "nodeloc", base_url: "https://nodeloc.com", verify_only: true },
      { nodeloc: { cookie: "rc_t=fixture" } }, "nodeloc");
    assert.equal(result.success, true);
    assert.equal(result.details.totalEnergy, 42);
    assert.equal(result.details.clickedSignIn, false);
    mock.assertNoPendingInterceptors();
  } finally { setGlobalDispatcher(previous); await mock.close(); }
});
