import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { runNexusApi, isTurnstileReadyToContinue } from "../src/drivers/nexusphp.js";
import sites from "../src/builtin-sites.js";
import logger from "../src/utils/logger.js";
import { renderGdGiantCaptcha } from "./gd-captcha-fixture.js";

logger.setLevel("error");

async function listen(handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}` };
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

const HDSKY_HOME = `<!doctype html><html><head><title>HDSky</title></head><body>
  欢迎回来, HughRyu 魔力值: 100.5 邀请 [发送]: 0 [签到]
  分享率: 1.25 上传量: 2 GB 下载量: 1 GB
</body></html>`;
const OPENCD_HOME = `<!doctype html><html><head><title>OpenCD :: 首頁</title></head><body>
  HughRyu, 歡迎回來 魔力值: 500.5 分享率: 2.0 上傳量: 10 GB 下載量: 5 GB
  [<a href="#" onclick="javascript:signin(this);">簽到</a>]
</body></html>`;
const OURBITS_HOME = `<!doctype html><html><head><title>OurBits :: 首頁 - Powered by NexusPHP</title></head><body>
  欢迎回来, HughRyu 魔力值 [ 使用 ]: 909,049.6 (签到已得100) 邀请 [ 发送 ]: 0/0
  分享率: 18.330 上传量: 2.111 TB 下载量: 117.93 GB
</body></html>`;

test("HDSky API flow retries a rejected CAPTCHA and confirms the server success response", async () => {
  const calls = { code: 0, image: 0, showup: 0 };
  const submitted = [];
  const image = await renderGdGiantCaptcha("7MB8GE");
  const mock = await listen(async (req, res) => {
    const path = new URL(req.url, "http://mock").pathname;
    if (path === "/image_code_ajax.php" && req.method === "POST") {
      calls.code++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, code: "a".repeat(32) }));
      return;
    }
    if (path === "/image.php") {
      calls.image++;
      res.writeHead(200, { "content-type": "image/png" });
      res.end(image);
      return;
    }
    if (path === "/showup.php" && req.method === "POST") {
      calls.showup++;
      const form = new URLSearchParams(await readBody(req));
      submitted.push(Object.fromEntries(form));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(calls.showup === 1
        ? JSON.stringify({ success: false, message: "invalid_imagehash" })
        : JSON.stringify({ success: true, message: 10 }));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(HDSKY_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "hdsky-me",
      driver: "nexusphp",
      kind: "signin",
      base_url: mock.url,
      timeout: 5000,
    }, { "hdsky-me": { cookie: "session=test" } });
    assert.equal(result.handled, true);
    assert.equal(result.result.success, true);
    assert.equal(result.result.details.clickedSignIn, true);
    assert.equal(result.result.details.alreadySigned, false);
    assert.equal(result.result.details.captchaAttempts, 2);
    assert.equal(result.result.details.bonusGain, "10");
    assert.match(result.result.message, /签到成功/);
    assert.deepEqual(calls, { code: 2, image: 2, showup: 2 });
    assert.equal(submitted[1].action, "showup");
    assert.equal(submitted[1].imagehash, "a".repeat(32));
    assert.equal(submitted[1].imagestring, "7MB8GE");
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("HDSky date_unmatch is reported as an already-signed confirmation", async () => {
  const image = await renderGdGiantCaptcha("7MB8GE");
  let showup = 0;
  const mock = await listen(async (req, res) => {
    const path = new URL(req.url, "http://mock").pathname;
    if (path === "/image_code_ajax.php") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: true, code: "b".repeat(32) }));
      return;
    }
    if (path === "/image.php") {
      res.writeHead(200, { "content-type": "image/png" });
      res.end(image);
      return;
    }
    if (path === "/showup.php") {
      showup++;
      await readBody(req);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ success: false, message: "date_unmatch" }));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(HDSKY_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "hdsky-me",
      driver: "nexusphp",
      kind: "signin",
      base_url: mock.url,
      timeout: 5000,
    }, { "hdsky-me": { cookie: "session=test" } });
    assert.equal(result.result.success, true);
    assert.equal(result.result.details.alreadySigned, true);
    assert.equal(result.result.details.checkinAction, "api_already_signed");
    assert.match(result.result.message, /今日已签到/);
    assert.equal(showup, 1);
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("OpenCD API flow updates its CSRF cookie before submitting the CAPTCHA", async () => {
  const image = await renderGdGiantCaptcha("14MCR6");
  const calls = { plugin: 0, image: 0, signin: 0 };
  const mock = await listen(async (req, res) => {
    const url = new URL(req.url, "http://mock");
    if (url.pathname === "/plugin_sign-in.php" && req.method === "GET") {
      calls.plugin++;
      res.setHeader("set-cookie", "c_csrf=fresh; Path=/; HttpOnly");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<input type="hidden" name="csrf_token" value="token1" />
        <input type="hidden" name="imagehash" value="${"c".repeat(32)}" />`);
      return;
    }
    if (url.pathname === "/image.php") {
      calls.image++;
      res.writeHead(200, { "content-type": "image/png" });
      res.end(image);
      return;
    }
    if (url.pathname === "/plugin_sign-in.php" && req.method === "POST") {
      calls.signin++;
      const form = new URLSearchParams(await readBody(req));
      const cookie = req.headers.cookie || "";
      const accepted = cookie.includes("c_csrf=fresh")
        && form.get("csrf_token") === "token1"
        && form.get("imagestring") === "14MCR6";
      res.writeHead(accepted ? 200 : 403, { "content-type": "application/json" });
      res.end(JSON.stringify(accepted
        ? { state: "success", signindays: "5", integral: "10" }
        : { state: "csrf_error" }));
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(OPENCD_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "open-cd",
      driver: "nexusphp",
      kind: "signin",
      base_url: mock.url,
      timeout: 5000,
    }, { "open-cd": { cookie: "session=test; c_csrf=stale" } });
    assert.equal(result.result.success, true);
    assert.equal(result.result.details.clickedSignIn, true);
    assert.equal(result.result.details.alreadySigned, false);
    assert.equal(result.result.details.bonusGain, "10");
    assert.match(result.result.message, /连续 5 天/);
    assert.deepEqual(calls, { plugin: 1, image: 1, signin: 1 });
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("OpenCD signed home page is recognized without requesting the sign-in form", async () => {
  let pluginRequests = 0;
  const mock = await listen((req, res) => {
    if (new URL(req.url, "http://mock").pathname === "/plugin_sign-in.php") pluginRequests++;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(OPENCD_HOME.replace(/\[<a[\s\S]*?<\/a>\]/, "[ 查看簽到記錄 ]"));
  });
  try {
    const result = await runNexusApi({
      key: "open-cd",
      driver: "nexusphp",
      kind: "signin",
      base_url: mock.url,
      timeout: 5000,
    }, { "open-cd": { cookie: "session=test; c_csrf=stale" } });
    assert.equal(result.result.success, true);
    assert.equal(result.result.details.alreadySigned, true);
    assert.equal(result.result.details.clickedSignIn, false);
    assert.equal(pluginRequests, 0);
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("visit mode never requests sign-in or CAPTCHA endpoints", async () => {
  let sideEffectRequests = 0;
  const mock = await listen((req, res) => {
    const path = new URL(req.url, "http://mock").pathname;
    if (["/image_code_ajax.php", "/image.php", "/showup.php", "/plugin_sign-in.php"].includes(path)) sideEffectRequests++;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(HDSKY_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "hdsky-me",
      driver: "nexusphp",
      kind: "visit",
      base_url: mock.url,
      timeout: 5000,
    }, { "hdsky-me": { cookie: "session=test" } });
    assert.equal(result.result.success, true);
    assert.equal(result.result.details.checkinAction, "api_keepalive");
    assert.equal(result.result.details.clickedSignIn, false);
    assert.equal(sideEffectRequests, 0);
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("OurBits is keepalive-only because its attendance challenge cannot be automated reliably", () => {
  const site = sites["ourbits-club"];
  assert.equal(site.kind, "visit");
  assert.equal(site.signin_mode, "visit");
  assert.equal(site.enforced_kind, "visit");
  assert.equal(site.signin_blocked_by_verification, true);
});

test("Turnstile readiness requires a token or leaving the attendance page", () => {
  const attendance = "https://ourbits.club/attendance.php";
  assert.equal(isTurnstileReadyToContinue({ tokenLength: 0, hasTurnstile: true, hasVerificationText: false }, attendance), false);
  assert.equal(isTurnstileReadyToContinue({ tokenLength: 0, hasTurnstile: true, hasVerificationText: true }, attendance), false);
  assert.equal(isTurnstileReadyToContinue({ tokenLength: 64, hasTurnstile: true, hasVerificationText: true }, attendance), true);
  assert.equal(isTurnstileReadyToContinue({ tokenLength: 0, hasTurnstile: false, hasVerificationText: false }, "https://ourbits.club/"), true);
});

test("OurBits keepalive only reads the home page and never triggers sign-in", async () => {
  let attendanceRequests = 0;
  const mock = await listen((req, res) => {
    const path = new URL(req.url, "http://mock").pathname;
    if (path === "/attendance.php") attendanceRequests++;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(OURBITS_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "ourbits-club",
      driver: "nexusphp",
      kind: "visit",
      base_url: mock.url,
      timeout: 5000,
    }, { "ourbits-club": { cookie: "{{SECRET_d54p7gaj}}" } });
    assert.equal(result.handled, true);
    assert.equal(result.result.success, true);
    assert.equal(result.result.details.checkinAction, "api_keepalive");
    assert.equal(result.result.details.clickedSignIn, false);
    assert.equal(result.result.details.alreadySigned, false);
    assert.equal(attendanceRequests, 0);
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

const PTTIME_HOME = `<!doctype html><html><head><title>PTTime</title></head><body>
  欢迎回来, HughRyu 魔力值: 100.5 邀请: 0 分享率: 1.25
</body></html>`;

test("PTTime HTTP sign-in recognizes an explicit already-signed page", async () => {
  let attendanceRequests = 0;
  const mock = await listen((req, res) => {
    const path = new URL(req.url, "http://mock").pathname;
    if (path === "/attendance.php") {
      attendanceRequests++;
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("拒绝访问：已签到，无需再签");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PTTIME_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "pttime-org",
      driver: "nexusphp",
      kind: "signin",
      signin_mode: "api",
      base_url: mock.url,
      timeout: 5000,
    }, { "pttime-org": { cookie: "fixture=only" } });
    assert.equal(result.handled, true);
    assert.equal(result.result.success, true);
    assert.equal(result.result.details.alreadySigned, true);
    assert.equal(result.result.details.clickedSignIn, false);
    assert.equal(result.result.details.checkinAction, "api_already_signed");
    assert.equal(attendanceRequests, 1);
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("PTTime HTTP sign-in submits and confirms by revisiting the attendance page", async () => {
  let attendanceRequests = 0;
  const mock = await listen((req, res) => {
    const path = new URL(req.url, "http://mock").pathname;
    if (path === "/attendance.php") {
      attendanceRequests++;
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end(attendanceRequests === 1 ? "正在处理签到" : "拒绝访问：已签到，无需再签");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PTTIME_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "pttime-org",
      driver: "nexusphp",
      kind: "signin",
      signin_mode: "api",
      base_url: mock.url,
      timeout: 5000,
    }, { "pttime-org": { cookie: "fixture=only" } });
    assert.equal(result.result.success, true);
    assert.equal(result.result.details.alreadySigned, false);
    assert.equal(result.result.details.clickedSignIn, true);
    assert.equal(result.result.details.checkinAction, "api_signed");
    assert.match(result.result.message, /签到成功/);
    assert.equal(attendanceRequests, 2);
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("PTTime HTTP sign-in never reports an unconfirmed HTTP 200 as success", async () => {
  let attendanceRequests = 0;
  const mock = await listen((req, res) => {
    if (new URL(req.url, "http://mock").pathname === "/attendance.php") {
      attendanceRequests++;
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("请稍后再试");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PTTIME_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "pttime-org",
      driver: "nexusphp",
      kind: "signin",
      signin_mode: "api",
      base_url: mock.url,
      timeout: 5000,
    }, { "pttime-org": { cookie: "fixture=only" } });
    assert.equal(result.handled, true);
    assert.equal(result.result.success, false);
    assert.equal(result.result.details.alreadySigned, false);
    assert.equal(result.result.details.checkinAction, "api_unconfirmed");
    assert.match(result.result.message, /未确认/);
    assert.equal(attendanceRequests, 2);
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("PTTime HTTP sign-in accepts an explicit server success response without a second request", async () => {
  let attendanceRequests = 0;
  const mock = await listen((req, res) => {
    if (new URL(req.url, "http://mock").pathname === "/attendance.php") {
      attendanceRequests++;
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("签到成功，已获得奖励");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PTTIME_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "pttime-org",
      driver: "nexusphp",
      kind: "signin",
      signin_mode: "api",
      base_url: mock.url,
      timeout: 5000,
    }, { "pttime-org": { cookie: "fixture=only" } });
    assert.equal(result.result.success, true);
    assert.equal(result.result.details.checkinAction, "api_signed");
    assert.equal(attendanceRequests, 1);
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});

test("PTTime HTTP sign-in does not trust signed wording on an HTTP error page", async () => {
  const mock = await listen((req, res) => {
    if (new URL(req.url, "http://mock").pathname === "/attendance.php") {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("已签到，无需再签");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(PTTIME_HOME);
  });
  try {
    const result = await runNexusApi({
      key: "pttime-org",
      driver: "nexusphp",
      kind: "signin",
      signin_mode: "api",
      base_url: mock.url,
      timeout: 5000,
    }, { "pttime-org": { cookie: "fixture=only" } });
    assert.equal(result.result.success, false);
    assert.equal(result.result.details.checkinAction, "api_unconfirmed");
  } finally {
    await new Promise(resolve => mock.server.close(resolve));
  }
});
