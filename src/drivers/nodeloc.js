// NodeLoc 3.x uses its own check-in API, not the retired Discourse endpoints.
import BaseDriver from "./base.js";
import logger from "../utils/logger.js";
import { resolveChromiumExecutablePath, launchBrowser, parseBrowserProxy } from "../utils/browser.js";
import { wantsHttpMode, allowsHttpFallback, runSiteHttp } from "../utils/site-http.js";
import { getCookieForSite } from "../utils/http-session.js";
import { nodeLocOrigin, runNodeLocApi } from "./nodeloc-api.js";

export default class NodeLocDriver extends BaseDriver {
  getCookie() {
    return getCookieForSite(this.secrets, { ...this.siteConfig, key: this.siteConfig.key || "nodeloc" });
  }

  async signIn() {
    if (wantsHttpMode(this.siteConfig)) {
      const result = await runSiteHttp(this.siteConfig, this.secrets, "nodeloc");
      // A POST may have reached the site even if its response was lost.
      if (result.success || result.details?.clickedSignIn || result.details?.failureType === "auth_expired"
        || !allowsHttpFallback(this.siteConfig)) return result;
      logger.warn("[NodeLoc] HTTP 状态未确认，使用相同出口的浏览器校验");
    }
    const cookie = this.getCookie();
    if (!cookie) return { success: false, message: "Cookie 未配置，请维护 NodeLoc Cookie" };
    const { chromium } = await import("playwright-core");
    const timeout = Number(this.siteConfig.timeout) || 60000;
    const origin = nodeLocOrigin(this.siteConfig.base_url);
    const browser = await launchBrowser({
      chromium, siteConfig: this.siteConfig,
      launchOptions: {
        executablePath: this.siteConfig.chromium_executable_path || await resolveChromiumExecutablePath(chromium),
        headless: true, proxy: parseBrowserProxy(this.siteConfig.proxy_url), timeout,
        args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
      },
    });
    try {
      const context = await browser.newContext({ locale: "zh-CN", timezoneId: "Asia/Shanghai" });
      await context.addCookies(cookie.split(";").map(part => {
        const at = part.indexOf("=");
        return at > 0 ? { name: part.slice(0, at).trim(), value: part.slice(at + 1).trim(), url: origin + "/" } : null;
      }).filter(Boolean));
      // Let the browser update cookies; a static Cookie header would undo updates
      // and also attach credentials to third-party assets.
      const page = await context.newPage();
      const response = await page.goto(origin + "/", { waitUntil: "domcontentloaded", timeout });
      // Allow an interstitial to finish before querying JSON, within a bounded
      // read-only wait. An unresolved challenge is still classified separately.
      await page.waitForFunction(() => !/Just a moment|Checking your browser|请稍候|Attention Required/i.test(document.title)
        && !document.querySelector('#challenge-running, #challenge-stage, form#challenge-form'), null,
      { timeout: Math.min(timeout, Number(this.siteConfig.cf_challenge_wait_ms) || 25000) }).catch(() => {});
      const steps = [{ label: "浏览器打开 NodeLoc 首页", ok: Boolean(response?.ok()), status: response?.status() || 0 }];
      return await runNodeLocApi({ verifyOnly: this.siteConfig.verify_only === true, steps,
        request: (path, options) => page.evaluate(async ({ path, options, timeout }) => {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), timeout);
          try {
            const response = await fetch(path, { ...options, credentials: "same-origin", redirect: "manual",
              headers: { Accept: "application/json", ...options.headers }, signal: controller.signal });
            const text = await response.text();
            let json = null;
            try { json = JSON.parse(text); } catch {}
            return { status: response.status, json, text: json ? "" : text.slice(0, 1500) };
          } finally { clearTimeout(timer); }
        }, { path, options, timeout: Math.min(timeout, 15000) }),
      });
    } finally { await browser.close().catch(() => {}); }
  }

  formatResult(result) {
    return (result.success ? "✅" : "❌") + " NodeLoc 签到\n📝 " + result.message;
  }
}
