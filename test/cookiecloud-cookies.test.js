import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cookieDomainMatch, selectCookieCloudCookies } from "../src/utils/cookiecloud-cookies.js";
import { nodeLocOrigin } from "../src/drivers/nodeloc-api.js";

const url = "https://www.nodeseek.com/";
const item = (value, extra = {}) => ({ name: "session", value, domain: ".nodeseek.com", path: "/", ...extra });
test("scope matching never strips www or accepts a child/sibling host", () => {
  assert.equal(cookieDomainMatch("www.nodeseek.com", ".nodeseek.com"), true);
  assert.equal(cookieDomainMatch("nodeseek.com", "www.nodeseek.com"), false);
  assert.equal(cookieDomainMatch("www.nodeseek.com", "admin.nodeseek.com"), false);
  assert.equal(cookieDomainMatch("www.nodeseek.com.evil.test", ".nodeseek.com"), false);
  assert.equal(cookieDomainMatch("www.nodeseek.com", "nodeseek.com", true), false);
});
test("unrelated paths and browser stores cannot replace the root session", () => {
  const result = selectCookieCloudCookies({ ".nodeseek.com": [item("root"),
    item("other-path", { path: "/admin" }), item("other-host", { domain: "admin.nodeseek.com", hostOnly: true }),
    item("partition", { partitionKey: { topLevelSite: "https://other.test" } })] }, url);
  assert.equal(result.cookie, "session=root");
  assert.equal(result.cookieCount, 1);
});
test("expiration, path boundaries, and Secure flags match the target request", () => {
  const now = Date.now();
  const data = { ".nodeseek.com": [item("expired", { expirationDate: now / 1000 - 1 }),
    item("private", { path: "/board/private" }), item("valid", { secure: true, expirationDate: now / 1000 + 100 })] };
  assert.equal(selectCookieCloudCookies(data, url, now).cookie, "session=valid");
  assert.equal(selectCookieCloudCookies(data, url.replace("https:", "http:"), now).cookie, "");
  assert.equal(selectCookieCloudCookies({ ".nodeseek.com": [item("board", { path: "/board" })] }, url + "boardwalk").cookie, "");
});
test("same-scope conflicts fail closed in either input order, without exposing values", () => {
  for (const records of [[item("first-private"), item("second-private")], [item("second-private"), item("first-private")]]) {
    const result = selectCookieCloudCookies({ ".nodeseek.com": records }, url);
    assert.equal(result.cookie, "");
    assert.match(result.cookieImportError, /session/);
    assert.ok(!JSON.stringify(result).includes("private"));
  }
});
test("identical duplicates collapse; host-specific selection is order independent", () => {
  const exact = item('"signed=value=="', { domain: "www.nodeseek.com", hostOnly: true });
  for (const records of [[item("parent"), exact, { ...exact }], [exact, item("parent")]]) {
    assert.equal(selectCookieCloudCookies({ ".nodeseek.com": records }, url).cookie, 'session="signed=value=="');
  }
});
test("hostOnly flags do not disguise conflicts at the same domain and path", () => {
  const result = selectCookieCloudCookies({ ".nodeseek.com": [
    item("one", { domain: "www.nodeseek.com", hostOnly: true }),
    item("two", { domain: ".www.nodeseek.com", hostOnly: false }),
  ] }, url);
  assert.equal(result.cookie, "");
  assert.match(result.cookieImportError, /session/);
});
test("import uses actual record domains and rejects malformed header records", () => {
  const result = selectCookieCloudCookies({ ".nodeseek.com": [item("wrong", { domain: "other.test" }),
    item("bad\r\nHeader: injected"), item("bad; second=value"), item("ok")] }, url);
  assert.equal(result.cookie, "session=ok");
});

test("real preview/sync preserves credentials on conflict and canonicalizes NodeLoc", () => {
  const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");
  const helpers = source.slice(source.indexOf("function cookieHeaderNames("), source.indexOf("function readCookieCloudConfig("));
  const secrets = { nodeloc: { cookie: "rc_t=existing-private", totp_secret: "fixture" } };
  const sites = [{ key: "nodeloc", driver: "nodeloc", base_url: "https://nodeloc.com" }];
  const api = new Function("loadConfig", "selectCookieCloudCookies", "nodeLocOrigin", "maskSecret", "isPlaceholderSecret",
    helpers + ";return {buildCookieCloudMatches, filterCookieCloudWrites, publicCookieCloudMatches};")(
    () => ({ sites, secrets }), selectCookieCloudCookies, nodeLocOrigin, () => "<masked>", value => !value);
  const data = { "www.nodeloc.com": [{ name: "rc_t", value: "one-private", hostOnly: true, path: "/" },
    { name: "rc_t", value: "two-private", hostOnly: true, path: "/" }] };
  const matches = api.buildCookieCloudMatches(data);
  assert.equal(matches[0].host, "www.nodeloc.com");
  const filtered = api.filterCookieCloudWrites(matches, secrets);
  assert.equal(filtered.updated.length, 0);
  assert.equal(filtered.skipped.length, 1);
  assert.equal(secrets.nodeloc.cookie, "rc_t=existing-private");
  assert.ok(!JSON.stringify(api.publicCookieCloudMatches(matches)).includes("private"));
});
