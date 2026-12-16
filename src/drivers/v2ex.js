// ============================================================
// v2ex — V2EX Daily Missions Driver
//
// Flow:
// 1. Inject cookies maintained from Web UI
// 2. Open /mission/daily with Playwright
// 3. If already redeemed, treat as success
// 4. Otherwise find /mission/daily/redeem?once=... and open it
// ============================================================

import BaseDriver from "./base.js";
import logger from "../utils/logger.js";
import { launchBrowser, resolveChromiumExecutablePath, parseBrowserProxy } from "../utils/browser.js";
import { wantsHttpMode, allowsHttpFallback, runSiteHttp } from "../utils/site-http.js";
import { findV2EXDailyRedeemHref } from "./v2ex-utils.js";
import { waitForV2EXPage } from "./v2ex-page.js";

function normalizeCookieHeader(value = "") {
  return String(value || "")
    .trim()
    .split(/[\r\n]+/)
    .map(part => part.trim().replace(/;+$/, ""))
    .filter(Boolean)
    .join("; ");
}

function cookieFromLineFormat(value = "") {
  return String(value || "")
    .trim()
    .split(/[\r\n]+/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => line.replace(/;+$/, ""))
    .join("; ");
}

function parseCookieHeader(header, domain = ".v2ex.com") {
  return normalizeCookieHeader(header)
    .split(";")
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      const eq = part.indexOf("=");
      if (eq < 0) return null;
      const name = part.slice(0, eq).trim();
      let value = part.slice(eq + 1).trim();
      value = value.replace(/^"|"$/g, "");
      if (!name) return null;
      return { name, value, domain, path: "/", secure: true, httpOnly: false, sameSite: "Lax" };
    })
    .filter(Boolean);
}

function formatSignTime(date = new Date()) {
  return date.toLocaleString("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function pageFailure(state) {
  if (state === "challenge") return "V2EX Cloudflare 安全验证未通过；无法判断 Cookie 是否有效，请检查当前代理出口或在相同出口的浏览器完成人工验证";
  if (state === "unauthenticated") return "V2EX 登录态无效或 Cookie 不完整，请重新维护 Cookie";
  return "V2EX 页面未识别到登录状态，无法确认 Cookie 是否有效；请检查页面或网络后重试";
}

function alreadyRedeemed(body = "") {
  return /already redeemed|has been redeemed|reward redeemed|已领取|每日登录奖励已领取|每日登录奖励已发放|Daily login reward already redeemed/i.test(body);
}

function dailyMissionText(body = "") {
  const text = String(body || "").replace(/\s+/g, " ").trim();
  const idx = text.search(/Daily Login Bonus|每日登录奖励|领取每日登录奖励|already redeemed/i);
  if (idx < 0) return text.slice(0, 1200);
  return text.slice(Math.max(0, idx - 300), idx + 1200);
}

function hasRedeemSignal(text = "") {
  return /Daily login reward already redeemed|has been redeemed|reward redeemed|每日登录奖励已领取|每日登录奖励已发放|已领取|already redeemed|获得\s*\d+\s*(?:铜币|bronze)|每日登录奖励\s+\d+/i.test(text);
}

function isAdOrExternalUrl(url = "", origin = "") {
  try {
    const parsed = new URL(url, origin);
    const expected = new URL(origin);
    const hostOk = parsed.hostname === expected.hostname || (expected.hostname === "www.v2ex.com" && parsed.hostname === "v2ex.com");
    return !hostOk || parsed.pathname !== "/mission/daily/redeem" || !parsed.searchParams.has("once");
  } catch {
    return true;
  }
}

async function verifyV2Redeemed(page, origin, timeout = 60_000) {
  await page.goto(`${origin}/mission/daily`, { waitUntil: "domcontentloaded", timeout }).catch(() => null);
  await page.waitForTimeout(1200);
  const text = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
  return { text, ok: alreadyRedeemed(text), missionText: dailyMissionText(text) };
}

function extractCoinStats(text = "") {
  const normalized = String(text || "").replace(/\s+/g, " ");
  const missionMatch = normalized.match(/(?:Daily Login Bonus|Daily login reward|每日登录奖励|领取每日登录奖励|已领取)[\s\S]{0,220}/i);
  const source = missionMatch?.[0] || "";
  const pick = (...patterns) => {
    for (const pattern of patterns) {
      const match = source.match(pattern);
      const num = match ? Number.parseInt(match[1], 10) : NaN;
      if (Number.isFinite(num)) return num;
    }
    return null;
  };
  // Do not parse total balances from arbitrary page text: V2EX pages can contain
  // ads/referral/help blocks mentioning coins. Totals are read only from /balance.
  return {
    rewardCopper: pick(/(?:获得|奖励|received|reward)\s*(\d+)\s*(?:铜币|bronze)/i, /每日登录奖励\s+([0-9]+)(?:\.0)?/i, /(\d+)\s*(?:铜币|bronze)\s*(?:奖励|reward)/i),
  };
}


function todayV2EXDate() {
  return new Date().toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).replace(/\//g, "");
}

async function readBalanceStats(page, origin, timeout = 60_000) {
  try {
    await page.goto(`${origin}/balance`, { waitUntil: "domcontentloaded", timeout });
    await page.waitForTimeout(1200);
    return await page.evaluate((today) => {
      const toInt = value => {
        const cleaned = String(value ?? "").trim().replace(/[^0-9.\-]/g, "");
        if (!cleaned) return null;
        const n = Number.parseFloat(cleaned);
        return Number.isFinite(n) ? Math.trunc(n) : null;
      };
      const stats = {};
      const balance = Array.from(document.querySelectorAll(".balance_area"))
        .find(el => /alt=["']G["']/i.test(el.innerHTML) && /alt=["']S["']/i.test(el.innerHTML) && /alt=["']B["']/i.test(el.innerHTML));
      if (balance) {
        const html = balance.innerHTML;
        const g = html.match(/(\d+)\s*<img[^>]+alt=["']G["']/i);
        const s = html.match(/(\d+)\s*<img[^>]+alt=["']S["']/i);
        const b = html.match(/(\d+)\s*<img[^>]+alt=["']B["']/i);
        stats.totalGold = toInt(g?.[1]);
        stats.totalSilver = toInt(s?.[1]);
        stats.totalCopper = toInt(b?.[1]);
      }
      const rows = Array.from(document.querySelectorAll("table.data tr"));
      const loginRow = rows.map(row => row.innerText.replace(/\s+/g, " ").trim())
        .find(text => text.includes(today) && /每日登录奖励/.test(text));
      const reward = loginRow?.match(/每日登录奖励\s+([0-9]+(?:\.0)?)/)?.[1]
        || loginRow?.match(/每日登录奖励\s*(\d+)\s*铜币/)?.[1]
        || loginRow?.match(/奖励\s*(\d+)\s*铜币/)?.[1];
      stats.rewardCopper = toInt(reward);
      return stats;
    }, todayV2EXDate());
  } catch (err) {
    logger.warn(`[V2EX] 读取账户余额失败: ${err.message}`);
    return {};
  }
}


function parseBalanceAreaStats(html = "") {
  const source = String(html || "");
  let area = "";
  for (const match of source.matchAll(/<div[^>]+class=["'][^"']*balance_area[^"']*["'][^>]*>([\s\S]*?)<\/div>/gi)) {
    const candidate = match[1] || "";
    // Ads/referral/help blocks may contain a bronze-only balance_area. The real
    // account balance on /balance has all G/S/B icons; require the full trio.
    if (/alt=["']G["']/i.test(candidate) && /alt=["']S["']/i.test(candidate) && /alt=["']B["']/i.test(candidate)) {
      area = candidate;
      break;
    }
  }
  const pick = (alt) => {
    const re = new RegExp(`([0-9]+)\\s*<img[^>]+alt=["']${alt}["']`, "i");
    const num = Number.parseInt(area.match(re)?.[1] || "", 10);
    return Number.isFinite(num) ? num : null;
  };
  return { totalGold: pick("G"), totalSilver: pick("S"), totalCopper: pick("B") };
}

function mergeCoinStats(...items) {
  return Object.assign({}, ...items.filter(Boolean).map(item => Object.fromEntries(Object.entries(item).filter(([, value]) => Number.isFinite(value)))));
}

function coinMessage(stats = {}) {
  const parts = [];
  if (Number.isFinite(stats.rewardCopper)) parts.push(`奖励 ${stats.rewardCopper} 个铜币`);
  const totals = [];
  if (Number.isFinite(stats.totalGold)) totals.push(`金币 ${stats.totalGold}`);
  if (Number.isFinite(stats.totalSilver)) totals.push(`银币 ${stats.totalSilver}`);
  if (Number.isFinite(stats.totalCopper)) totals.push(`铜币 ${stats.totalCopper}`);
  if (totals.length) parts.push(totals.join(" / "));
  return parts.join("；");
}

export default class V2EXDriver extends BaseDriver {
  getCookie() {
    const secrets = this.secrets?.v2ex || {};
    const cookie = normalizeCookieHeader(secrets.cookie || cookieFromLineFormat(secrets.session_only || ""));
    if (!cookie || cookie.includes("<YOUR_")) return "";
    if (/[^\x00-\xff]/.test(cookie)) {
      throw new Error("Cookie 含非法字符，请重新从浏览器复制原始 Cookie");
    }
    return cookie;
  }

  async signIn() {
    const httpAttempted = wantsHttpMode(this.siteConfig);
    if (httpAttempted) {
      const httpResult = await runSiteHttp(this.siteConfig, this.secrets, "v2ex");
      if (httpResult.success || !allowsHttpFallback(this.siteConfig)) return httpResult;
      logger.warn(`[${this.siteConfig.note || "v2ex"}] HTTP/API-first 失败，回退 Playwright：${httpResult.message}`);
    }
    const { chromium } = await import("playwright-core");
    const {
      base_url = "https://www.v2ex.com",
      timeout = 60_000,
      proxy_url,
      chromium_executable_path = await resolveChromiumExecutablePath(chromium),
    } = this.siteConfig;

    const cookie = this.getCookie();
    if (!cookie) return { success: false, message: "⚠️ Cookie 未配置，请点击「维护 Cookie」填写" };

    const origin = (base_url || "https://www.v2ex.com").replace(/\/$/, "");
    const proxy = proxy_url ? parseBrowserProxy(proxy_url) : undefined;
    const signTime = formatSignTime();

    logger.info(`[V2EX] 步骤 1/5：启动 Playwright/CloakBrowser 浏览器${proxy_url ? "，已配置代理" : ""}`);
    const browser = await launchBrowser({
      chromium,
      siteConfig: this.siteConfig,
      launchOptions: {
        executablePath: chromium_executable_path,
        headless: true,
        proxy,
        args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
        timeout,
      },
    });

    try {
      const context = await browser.newContext({
        userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
        locale: "zh-CN",
        timezoneId: "Asia/Shanghai",
        viewport: { width: 1440, height: 1000 },
        extraHTTPHeaders: { "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8" },
      });

      logger.info("[V2EX] 步骤 2/5：注入 Cookie，准备浏览器上下文");
      await context.addCookies(parseCookieHeader(cookie));
      const page = await context.newPage();

      const dailyUrl = `${origin}/mission/daily`;
      logger.info(`[V2EX] 步骤 3/5：打开每日任务页面 → ${dailyUrl}`);
      const daily = await page.goto(dailyUrl, { waitUntil: "domcontentloaded", timeout });
      await page.waitForTimeout(this.siteConfig.playwright_wait_ms || 2500);

      const pageState = await waitForV2EXPage(page, { timeout: Math.min(timeout, 15000) });
      const title = pageState.title || "";
      let bodyText = pageState.text || "";
      let preview = bodyText.replace(/\s+/g, " ").slice(0, 220);
      logger.info(`[V2EX] 步骤 4/5：页面状态 ${daily?.status() || "unknown"} | ${title} | ${preview}`);

      if (pageState.state === "challenge" && !httpAttempted && allowsHttpFallback(this.siteConfig)) {
        // Only before any browser redemption, and never retry an HTTP-first run.
        // Reuse the exact config/secrets: no proxy rotation or credential mutation.
        const result = await runSiteHttp(this.siteConfig, this.secrets, "v2ex");
        return {
          ...result,
          details: { ...result.details, browserPageState: "challenge", fallbackFrom: "browser_challenge" },
          steps: [{ label: "浏览器安全验证未通过，使用相同代理 HTTP 回退", ok: false, status: daily?.status() || null }, ...(result.steps || [])],
        };
      }
      if (pageState.state !== "authenticated") {
        return {
          success: false,
          message: pageFailure(pageState.state),
          details: { signTime, pageTitle: title, pageState: pageState.state,
            failureType: pageState.state === "unauthenticated" ? "auth_expired" : pageState.state === "challenge" ? "challenge" : "unconfirmed" },
          steps: [
            { label: "启动 Playwright/CloakBrowser 浏览器", ok: true },
            { label: "注入 Cookie 并准备浏览器上下文", ok: true },
            { label: "打开 V2EX 每日任务页面", ok: false, status: daily?.status() || null, detail: "未识别到登录状态" },
          ],
        };
      }

      if (this.siteConfig.verify_only === true) {
        return { success: true, message: "V2EX 登录状态已确认（仅验证，未领取奖励）",
          details: { authenticated: true, clickedSignIn: false, signTime, pageTitle: title } };
      }

      if (alreadyRedeemed(bodyText)) {
        const coinStats = mergeCoinStats(extractCoinStats(bodyText), await readBalanceStats(page, origin, timeout));
        const extra = coinMessage(coinStats);
        const message = `今天已完成签到${extra ? `；${extra}` : ""}；签到时间：${signTime}`;
        return {
          success: true,
          message,
          details: { signTime, alreadySigned: true, ...coinStats, pageTitle: title },
          steps: [
            { label: "启动 Playwright/CloakBrowser 浏览器", ok: true },
            { label: "注入 Cookie 并准备浏览器上下文", ok: true },
            { label: "打开 V2EX 每日任务页面", ok: true, status: daily?.status() || null },
            { label: "读取签到状态", ok: true, detail: `页面显示 Daily login reward already redeemed${extra ? `；${extra}` : ""}` },
          ],
        };
      }

      logger.info("[V2EX] 步骤 5/5：查找并访问领取奖励链接");
      const findRedeemHref = async () => {
        const candidates = await page.evaluate(() => {
          const values = [
            ...Array.from(document.querySelectorAll("[href], form[action], [onclick], [data-href], [data-url]"), node => (
              node.getAttribute("href")
              || node.getAttribute("action")
              || node.getAttribute("onclick")
              || node.getAttribute("data-href")
              || node.getAttribute("data-url")
            )),
          ].filter(Boolean);
          const htmlMatches = document.documentElement.innerHTML.match(/\/?mission\/daily\/redeem\?once=[^"' <>)]*/gi) || [];
          return [...values, ...htmlMatches];
        });
        return findV2EXDailyRedeemHref(candidates, origin);
      };
      let redeemHref = await findRedeemHref();
      let linkRetry = false;

      if (!redeemHref) {
        linkRetry = true;
        logger.info("[V2EX] 未发现领取入口，等待后刷新每日任务页面重试");
        await page.waitForTimeout(this.siteConfig.redeem_retry_delay_ms || 4000);
        const retryDaily = await page.goto(dailyUrl, { waitUntil: "domcontentloaded", timeout });
        await page.waitForTimeout(this.siteConfig.playwright_wait_ms || 2500);
        const retryState = await waitForV2EXPage(page, { timeout: Math.min(timeout, 15000) });
        bodyText = retryState.text || "";
        preview = bodyText.replace(/\s+/g, " ").slice(0, 220);
        if (retryState.state !== "authenticated") {
          return {
            success: false,
            message: pageFailure(retryState.state),
            details: { signTime, pageTitle: retryState.title || title, pageState: retryState.state },
            steps: [
              { label: "启动 Playwright/CloakBrowser 浏览器", ok: true },
              { label: "注入 Cookie 并准备浏览器上下文", ok: true },
              { label: "打开 V2EX 每日任务页面", ok: false, status: retryDaily?.status() || null, detail: "刷新后未识别到登录状态" },
            ],
          };
        }
        if (alreadyRedeemed(bodyText)) {
          const coinStats = mergeCoinStats(extractCoinStats(bodyText), await readBalanceStats(page, origin, timeout));
          const extra = coinMessage(coinStats);
          return {
            success: true,
            message: `今天已完成签到${extra ? `；${extra}` : ""}；签到时间：${signTime}`,
            details: { signTime, alreadySigned: true, retryAfterMissingLink: true, ...coinStats, pageTitle: await page.title().catch(() => title) },
            steps: [
              { label: "启动 Playwright/CloakBrowser 浏览器", ok: true },
              { label: "注入 Cookie 并准备浏览器上下文", ok: true },
              { label: "打开 V2EX 每日任务页面", ok: true, status: retryDaily?.status() || null },
              { label: "刷新后读取签到状态", ok: true, detail: `页面显示 Daily login reward already redeemed${extra ? `；${extra}` : ""}` },
            ],
          };
        }
        redeemHref = await findRedeemHref();
      }

      if (!redeemHref) {
        const coinStats = await readBalanceStats(page, origin, timeout);
        const extra = coinMessage(coinStats);
        if (Number.isFinite(coinStats.rewardCopper)) {
          return {
            success: true,
            message: `今天已完成签到${extra ? `；${extra}` : ""}；签到时间：${signTime}`,
            details: { signTime, alreadySigned: true, confirmedFromBalance: true, ...coinStats, pageTitle: await page.title().catch(() => title) },
            steps: [
              { label: "启动 Playwright/CloakBrowser 浏览器", ok: true },
              { label: "注入 Cookie 并准备浏览器上下文", ok: true },
              { label: "打开 V2EX 每日任务页面", ok: true, status: daily?.status() || null },
              { label: "查找领取链接", ok: false, detail: "刷新后仍未发现领取入口" },
              { label: "核对 V2EX 今日奖励记录", ok: true, detail: extra },
            ],
          };
        }
        return {
          success: false,
          message: "V2EX 暂未下发每日奖励领取入口，已刷新并核对余额记录；稍后可再次重试",
          details: { signTime, checkinAction: "redeem_link_unavailable", retryAfterMissingLink: linkRetry, pageTitle: title },
          steps: [
            { label: "启动 Playwright/CloakBrowser 浏览器", ok: true },
            { label: "注入 Cookie 并准备浏览器上下文", ok: true },
            { label: "打开 V2EX 每日任务页面", ok: true, status: daily?.status() || null },
            { label: "刷新后查找领取链接", ok: false, detail: preview },
            { label: "核对 V2EX 今日奖励记录", ok: false, detail: extra || "未发现今日奖励记录" },
          ],
        };
      }

      if (isAdOrExternalUrl(redeemHref, origin)) {
        return {
          success: false,
          message: "V2EX 领取链接异常，拒绝访问非官方每日奖励链接",
          details: { signTime, pageTitle: title, suspiciousHref: redeemHref },
          steps: [
            { label: "启动 Playwright/CloakBrowser 浏览器", ok: true },
            { label: "注入 Cookie 并准备浏览器上下文", ok: true },
            { label: "打开 V2EX 每日任务页面", ok: true, status: daily?.status() || null },
            { label: "校验领取链接", ok: false, detail: redeemHref },
          ],
        };
      }

      const redeemUrl = new URL(redeemHref, origin).toString();
      const redeem = await page.goto(redeemUrl, { waitUntil: "domcontentloaded", timeout });
      await page.waitForTimeout(2000);
      const finalText = await page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
      const verify = await verifyV2Redeemed(page, origin, timeout);
      const finalPreview = dailyMissionText(`${finalText} ${verify.text}`).replace(/\s+/g, " ").slice(0, 220);
      const coinStats = mergeCoinStats(extractCoinStats(bodyText), extractCoinStats(finalText), extractCoinStats(verify.text), await readBalanceStats(page, origin, timeout));
      const extra = coinMessage(coinStats);
      const balanceConfirmed = Number.isFinite(coinStats.rewardCopper);
      const ok = redeem?.status() && redeem.status() < 400 && (verify.ok || balanceConfirmed || hasRedeemSignal(`${finalText} ${verify.text}`));
      const message = ok ? `签到成功${extra ? `；${extra}` : ""}；签到时间：${signTime}` : `签到未确认：领取后未看到 V2EX 已领取状态`;

      return {
        success: Boolean(ok),
        message,
        raw: finalPreview,
        details: { signTime, clickedSignIn: true, checkinAction: ok ? "browser_signed" : "browser_unconfirmed", ...coinStats, pageTitle: await page.title().catch(() => title) },
        steps: [
          { label: "启动 Playwright/CloakBrowser 浏览器", ok: true },
          { label: "注入 Cookie 并准备浏览器上下文", ok: true },
          { label: "打开 V2EX 每日任务页面", ok: true, status: daily?.status() || null },
          { label: "找到并校验官方领取奖励链接", ok: true, detail: redeemUrl },
          { label: "访问领取链接并复查已领取状态", ok: Boolean(ok), status: redeem?.status() || null, detail: `${finalPreview}${extra ? `；${extra}` : ""}` },
        ],
      };
    } finally {
      await browser.close().catch(() => {});
    }
  }

  formatResult(result) {
    const icon = result.success ? "✅" : "❌";
    return `${icon} V2EX 签到\n📝 ${result.message}`;
  }
}
