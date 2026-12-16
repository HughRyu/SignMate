import BaseDriver from "./base.js";
import { request } from "../utils/http.js";
import { parseForumAccount, parseLinuxWallet } from "../utils/forum-account.js";
import { htmlToText } from "../utils/http-session.js";

function visibleMarkup(html = "") {
  return String(html || "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "");
}

function labeledNumber(text, patterns) {
  for (const pattern of patterns) {
    const value = String(text || "").match(pattern)?.[1];
    if (!value) continue;
    const parsed = Number(value.replace(/,/g, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

// LINUX SB 的每日签到页由服务端访问即完成签到。只接受可见页面中的
// 今日完成状态，避免把公开标题、手动签到按钮或脚本文案当作成功。
export function parseLinuxCheckinPage(html = "") {
  const markup = visibleMarkup(html);
  const text = htmlToText(markup);
  const compactText = text.replace(/\s+/g, "");
  const explicitText = /(?:今天|今日)(?:已经|已)签到|您今天已经签到|已帮您完成自动签到|(?:今天|今日)已完成签到|(?:今天|今日)签到(?:已)?完成/.test(compactText);
  const doneMarker = /\bclass\s*=\s*["'][^"']*\bdaily-checkin-done\b/i.test(markup)
    && /(?:今天|今日)?(?:已签到|已完成|签到完成)/.test(compactText);
  return {
    confirmed: explicitText || doneMarker,
    streakDays: labeledNumber(text, [
      /(\d[\d,]*)\s*天?\s*连续(?:签到|打卡|天数)/,
      /连续(?:签到|打卡|天数)?\s*[:：]?\s*(\d[\d,]*)\s*天?/,
    ]),
    totalDays: labeledNumber(text, [
      /(?:累计|总)(?:签到|打卡)?(?:天数|次数)?\s*[:：]?\s*(\d[\d,]*)\s*天?/,
      /(\d[\d,]*)\s*天?\s*(?:累计签到|累计天数|总签到)/,
    ]),
  };
}

// Require positive account evidence: a public HTTP 200 page is not keepalive.
export function classifyForumPage(html, baseUrl) {
  const title = String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "";
  if (/just a moment|attention required|安全验证|人机验证|captcha/i.test(title)
      || /id=["'](?:challenge-form|cf-challenge)["']|window\._cf_chl_opt\b|\/cdn-cgi\/challenge-platform\/(?:h\/[bg]\/)?orchestrate\//i.test(html)) {
    return "challenge";
  }
  const markup = String(html).replace(/<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
  let logout = false;
  let login = false;
  const paths = new Set();
  for (const match of markup.matchAll(/<(?:a|form)\b[^>]*\b(?:href|action)\s*=\s*["']([^"']+)["']/gi)) {
    try {
      const url = new URL(match[1], baseUrl);
      if (url.origin !== new URL(baseUrl).origin) continue;
      paths.add(url.pathname.replace(/\/$/, ""));
      if (/\/(?:logout|signout|user_logout)\/?$/i.test(url.pathname)) logout = true;
      if (/\/(?:login|signin)\/?$/i.test(url.pathname)) login = true;
    } catch { /* Ignore malformed links. */ }
  }
  // LINUX SB renders its account menu without a logout link on the homepage.
  // Require both its logged-in filter identity and account-only navigation.
  const linuxIdentity = /<[^>]+\bdata-home-keyword-filter-user-id\s*=\s*["']([1-9]\d*)["'][^>]*>/i.test(markup);
  const linuxAccount = new URL(baseUrl).hostname === "linux.sb" && linuxIdentity
    && paths.has("/profile") && paths.has("/direct_messages");
  return (logout || linuxAccount) && !login ? "authenticated" : login ? "logged_out" : "unknown";
}

export default class ForumVisitDriver extends BaseDriver {
  async fetchPage(url, cookie) {
    return request(url, {
      method: "GET", redirect: "manual", proxyUrl: this.siteConfig.proxy_url,
      headers: { Cookie: cookie, Accept: "text/html", "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36" },
    }, this.siteConfig.timeout || 30000);
  }

  async signIn() {
    const cookie = String(this.secrets?.[this.siteConfig.key]?.cookie || "").trim();
    if (!cookie || cookie.includes("<YOUR_")) return { success: false, message: "保活需要登录 Cookie，请先维护 Cookie" };
    if (/[\r\n]|[^\x00-\xff]/.test(cookie)) return { success: false, message: "Cookie 格式异常，请重新维护 Cookie" };
    const base = new URL(this.siteConfig.base_url);
    if (base.protocol !== "https:") return { success: false, message: "保活站点必须使用 HTTPS" };
    let url = base.href;
    for (let hop = 0; hop < 4; hop++) {
      const response = await this.fetchPage(url, cookie);
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location) return { success: false, message: "保活页面重定向异常" };
        const next = new URL(location, url);
        if (next.origin !== base.origin || /\/(?:login|signin)\/?$/i.test(next.pathname)) {
          return { success: false, message: "保活需要重新登录，请更新 Cookie" };
        }
        url = next.href;
        continue;
      }
      const html = await response.text();
      const state = classifyForumPage(html, base.href);
      if (state === "challenge") return { success: false, message: "站点要求安全验证，请在相同代理出口人工完成验证后重试" };
      if (!response.ok) return { success: false, message: `保活访问失败：HTTP ${response.status}` };
      if (state !== "authenticated") return { success: false, message: state === "logged_out" ? "Cookie 未登录或已失效，请更新 Cookie" : "无法确认登录态，未报告保活成功" };
      const account = parseForumAccount(html, base.href);
      const steps = [
        { label: "访问论坛首页", ok: true, status: response.status, detail: "只读访问完成，已确认登录状态" },
        { label: "读取账户信息", ok: true, detail: Object.keys(account.details).length ? "已读取当前账户侧栏信息" : "页面未提供可识别的账户信息" },
      ];
      const details = { status: response.status, authenticated: true, ...account.details };
      if (account.walletUrl && this.siteConfig.verify_only !== true) {
        try {
          const wallet = await this.fetchPage(account.walletUrl, cookie);
          // Never follow a wallet redirect or reuse a challenge/login page as a balance.
          if (wallet.ok) {
            const walletHtml = await wallet.text();
            const walletState = classifyForumPage(walletHtml, base.href);
            const walletAccount = parseForumAccount(walletHtml, base.href);
            // Wallet pages omit the homepage filter ID; require the same sidebar account.
            const sameAccount = account.profileUrl && walletAccount.profileUrl === account.profileUrl
              && walletAccount.details.username === account.details.username;
            if (walletState === "authenticated" || (walletState === "unknown" && sameAccount)) {
              const balance = parseLinuxWallet(walletHtml);
              if (balance !== null) details.totalCoins = balance;
            }
          } else await wallet.body?.cancel();
        } catch { /* Optional metrics must not turn a confirmed visit into failure. */ }
      }
      if (account.walletUrl && this.siteConfig.verify_only !== true) steps.push({
        label: "读取烧饼余额", ok: details.totalCoins !== undefined,
        detail: details.totalCoins !== undefined ? "已核对钱包账户并读取余额" : "钱包余额暂不可用，不影响首页保活成功",
      });
      const linuxSignin = this.siteConfig.key === "linux-sb" && (this.siteConfig.kind || "visit") === "signin";
      if (linuxSignin && this.siteConfig.verify_only === true) {
        return {
          success: true,
          message: "LINUX SB 登录状态已确认（仅验证，未执行签到）",
          details: { ...details, clickedSignIn: false, alreadySigned: false, checkinAction: "api_verified" },
          steps,
        };
      }
      if (linuxSignin) {
        const dailyStart = new URL("/daily_checkin", base).href;
        let dailyUrl = dailyStart;
        let dailyResponse;
        let dailyRedirectError = "";
        for (let hop = 0; hop < 4; hop++) {
          dailyResponse = await this.fetchPage(dailyUrl, cookie);
          if (![301, 302, 303, 307, 308].includes(dailyResponse.status)) break;
          const location = dailyResponse.headers.get("location");
          await dailyResponse.body?.cancel();
          if (!location) {
            dailyRedirectError = "每日签到页重定向异常";
            break;
          }
          const next = new URL(location, dailyUrl);
          if (next.origin !== base.origin || /\/(?:login|signin)\/?$/i.test(next.pathname)) {
            dailyRedirectError = "每日签到需要重新登录，请更新 Cookie";
            break;
          }
          dailyUrl = next.href;
          dailyResponse = null;
        }
        if (dailyRedirectError || !dailyResponse) {
          const message = dailyRedirectError || "每日签到页重定向次数过多";
          steps.push({ label: "访问每日签到页", ok: false, detail: message });
          return { success: false, message, details: { ...details, checkinAction: "api_failed" }, steps };
        }
        const dailyHtml = await dailyResponse.text();
        const dailyState = classifyForumPage(dailyHtml, base.href);
        if (dailyState === "challenge") {
          const message = "LINUX SB 每日签到要求安全验证，请在相同代理出口人工完成后重试";
          steps.push({ label: "访问每日签到页", ok: false, status: dailyResponse.status, detail: message });
          return { success: false, message, details: { ...details, verificationBlocked: true, checkinAction: "api_challenge" }, steps };
        }
        if (dailyState === "logged_out") {
          const message = "LINUX SB 登录态已失效，请更新 Cookie";
          steps.push({ label: "访问每日签到页", ok: false, status: dailyResponse.status, detail: message });
          return { success: false, message, details: { ...details, checkinAction: "api_login_failed" }, steps };
        }
        if (!dailyResponse.ok) {
          const message = `LINUX SB 每日签到页访问失败：HTTP ${dailyResponse.status}`;
          steps.push({ label: "访问每日签到页", ok: false, status: dailyResponse.status, detail: message });
          return { success: false, message, details: { ...details, checkinAction: "api_failed" }, steps };
        }
        const checkin = parseLinuxCheckinPage(dailyHtml);
        steps.push({
          label: "访问每日签到页", ok: true, status: dailyResponse.status,
          detail: dailyUrl.replace(/^https?:\/\/[^/]+/i, "") || "/daily_checkin",
        });
        if (!checkin.confirmed) {
          const message = "LINUX SB 签到状态未确认：签到页未显示今日已完成，未报告签到成功";
          steps.push({ label: "确认签到完成", ok: false, detail: message });
          return {
            success: false,
            message,
            details: { ...details, clickedSignIn: false, alreadySigned: false, checkinAction: "api_unconfirmed" },
            steps,
          };
        }
        const dayParts = [];
        if (Number.isFinite(checkin.streakDays)) dayParts.push(`连续签到 ${checkin.streakDays} 天`);
        if (Number.isFinite(checkin.totalDays)) dayParts.push(`累计签到 ${checkin.totalDays} 天`);
        const dayDetail = dayParts.length ? `，${dayParts.join("，")}` : "";
        steps.push({ label: "确认签到完成", ok: true, detail: `每日签到页显示今天已签到${dayDetail}` });
        return {
          success: true,
          message: `每日签到已完成${dayDetail}`,
          details: {
            ...details,
            clickedSignIn: true,
            alreadySigned: true,
            checkinAction: "api_signed",
            streakDays: checkin.streakDays,
            totalDays: checkin.totalDays,
          },
          steps,
        };
      }
      return { success: true, message: "已登录访问完成，保活成功", details, steps };
    }
    return { success: false, message: "保活页面重定向次数过多" };
  }
}
