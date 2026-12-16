import test from "node:test";
import assert from "node:assert/strict";
import { createLoginRateLimiter, parseCookieHeader, safeRedirectTarget } from "../src/utils/web-security.js";

test("login redirects only accept same-site absolute paths", () => {
  assert.equal(safeRedirectTarget("/dashboard?tab=logs#top"), "/dashboard?tab=logs#top");
  for (const value of [
    "https://evil.example/",
    "//evil.example/",
    "///evil.example/",
    "/\\evil.example/",
    "/%2f%2fevil.example/",
    "javascript:alert(1)",
    "\r\n//evil.example/",
  ]) {
    assert.equal(safeRedirectTarget(value), "/", value);
  }
});

test("malformed cookie encoding is ignored without dropping valid cookies", () => {
  assert.deepEqual(
    parseCookieHeader("signmate_session=ok; broken=%E0%A4%A; encoded=hello%20world"),
    { signmate_session: "ok", encoded: "hello world" },
  );
});

test("login limiter blocks repeated failures, honors Retry-After, and resets on success", () => {
  let clock = 1_000_000;
  const limiter = createLoginRateLimiter({
    maxFailures: 3,
    windowMs: 60_000,
    blockMs: 120_000,
    now: () => clock,
  });
  assert.equal(limiter.check("203.0.113.4").allowed, true);
  limiter.recordFailure("203.0.113.4");
  limiter.recordFailure("203.0.113.4");
  assert.equal(limiter.check("203.0.113.4").allowed, true);
  const blocked = limiter.recordFailure("203.0.113.4");
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 120);
  assert.equal(limiter.check("203.0.113.4").allowed, false);
  assert.equal(limiter.check("203.0.113.5").allowed, true);

  clock += 120_000;
  assert.equal(limiter.check("203.0.113.4").allowed, true);
  limiter.recordFailure("203.0.113.4");
  limiter.reset("203.0.113.4");
  assert.equal(limiter.check("203.0.113.4").allowed, true);
  assert.equal(limiter.recordFailure("203.0.113.4").remaining, 2);
});
