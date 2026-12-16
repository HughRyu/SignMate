// ============================================================
// http-session — Cookie-based HTTP session helpers
//
// Experimental API/protocol foundation. Keeps requests close to a
// browser session without launching Playwright: shared Cookie header,
// Chromium-like headers, optional proxy, timeout, and safe text/json
// parsing. Do not log Cookie values.
// ============================================================

import { ProxyAgent, fetch as undiciFetch } from "undici";
import { normalizeProxyUrl } from "./proxy.js";

const DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

export function normalizeCookieHeader(value = "") {
  return String(value || "")
    .trim()
    .split(/[\r\n]+/)
    .map(part => part.trim().replace(/;+$/g, ""))
    .filter(Boolean)
    .join("; ");
}

export function getCookieForSite(secrets = {}, siteConfig = {}) {
  const key = siteConfig.key || siteConfig.driver || "website";
  const siteSecrets = secrets?.[key] || secrets?.[siteConfig.driver] || {};
  const cookie = normalizeCookieHeader(siteSecrets.cookie || "");
  if (!cookie || cookie.includes("<YOUR_")) return "";
  if (/[^\x00-\xff]/.test(cookie)) throw new Error("Cookie 含非法字符，请重新从浏览器复制原始 Cookie");
  return cookie;
}

export function createHttpSession({
  baseUrl,
  cookie = "",
  proxyUrl = "",
  timeout = 30_000,
  userAgent = DEFAULT_UA,
  allowedOrigins = [],
} = {}) {
  if (!baseUrl) throw new Error("baseUrl is required");
  const base = new URL(baseUrl);
  if (!/^https?:$/.test(base.protocol)) throw new Error("baseUrl 仅支持 HTTP(S)");
  const origin = base.origin;
  const extraOrigins = Array.isArray(allowedOrigins) ? allowedOrigins : [allowedOrigins];
  const permittedOrigins = new Set([origin]);
  for (const value of extraOrigins) {
    if (!value) continue;
    const parsed = new URL(String(value));
    if (!/^https?:$/.test(parsed.protocol)) throw new Error("allowedOrigins 仅支持 HTTP(S)");
    permittedOrigins.add(parsed.origin);
  }
  const normalizedCookie = normalizeCookieHeader(cookie);
  const proxy = normalizeProxyUrl(proxyUrl || "");
  const dispatcher = proxy ? new ProxyAgent(proxy) : undefined;
  const cookieJar = new Map();
  for (const part of normalizedCookie.split(";")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    cookieJar.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim());
  }
  const cookieHeader = () => [...cookieJar.entries()]
    .map(([name, value]) => `${name}=${value}`)
    .join("; ");
  const updateCookieJar = (response, responseUrl) => {
    try {
      if (new URL(responseUrl).origin !== origin) return;
      const setCookies = typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [];
      for (const raw of setCookies) {
        const first = String(raw || "").split(";", 1)[0];
        const separator = first.indexOf("=");
        if (separator <= 0) continue;
        const name = first.slice(0, separator).trim();
        const value = first.slice(separator + 1).trim();
        const attributes = String(raw || "").toLowerCase();
        const maxAge = attributes.match(/;\s*max-age=(-?\d+)/)?.[1];
        const expires = attributes.match(/;\s*expires=([^;]+)/)?.[1];
        const expired = (maxAge !== undefined && Number(maxAge) <= 0)
          || (maxAge === undefined && expires && Date.parse(expires) < Date.now());
        if (expired) cookieJar.delete(name);
        else cookieJar.set(name, value);
      }
    } catch {
      // Preserve the original response if a server emits a malformed header.
    }
  };

  const resolveUrl = (path, relativeTo = origin) => {
    const raw = String(path || "/").trim();
    if (/[\u0000-\u001f\u007f]/.test(raw)) throw new Error("请求 URL 含非法控制字符");
    let target;
    try {
      target = new URL(raw, relativeTo);
    } catch {
      throw new Error("请求 URL 无效");
    }
    if (!/^https?:$/.test(target.protocol)) throw new Error("仅允许 HTTP(S) 请求");
    if (!permittedOrigins.has(target.origin)) {
      throw new Error(`拒绝跨源请求：${target.origin}`);
    }
    return target.toString();
  };
  const buildUrl = path => resolveUrl(path);
  const request = async (path, options = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Number(options.timeout || timeout));
    try {
      let headers = {
        "user-agent": userAgent,
        "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
        "cache-control": "no-cache",
        "pragma": "no-cache",
        ...(normalizedCookie ? { cookie: normalizedCookie } : {}),
        ...(options.headers || {}),
      };
      let url = resolveUrl(path);
      let method = options.method || "GET";
      let body = options.body;
      const redirectMode = options.redirect || "follow";
      const hasExplicitCookie = Object.keys(options.headers || {}).some(name => name.toLowerCase() === "cookie");
      const applySessionCookie = () => {
        if (hasExplicitCookie) return;
        const value = new URL(url).origin === origin ? cookieHeader() : normalizedCookie;
        if (value) headers.cookie = value;
        else delete headers.cookie;
      };
      const fetchOpts = () => ({
        method,
        headers,
        body,
        redirect: redirectMode === "follow" ? "manual" : redirectMode,
        dispatcher,
        signal: controller.signal,
      });
      if (redirectMode !== "follow") {
        applySessionCookie();
        const response = await undiciFetch(url, fetchOpts());
        updateCookieJar(response, url);
        return response;
      }

      for (let redirects = 0; redirects <= 10; redirects++) {
        applySessionCookie();
        const response = await undiciFetch(url, fetchOpts());
        updateCookieJar(response, url);
        const location = response.headers.get("location");
        if (![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
        await response.body?.cancel?.();
        if (redirects === 10) throw new Error("请求重定向次数过多");
        url = resolveUrl(location, url);
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
          method = method === "HEAD" ? "HEAD" : "GET";
          body = undefined;
          headers = Object.fromEntries(Object.entries(headers)
            .filter(([name]) => !["content-type", "content-length"].includes(name.toLowerCase())));
        }
      }
      throw new Error("请求重定向次数过多");
    } finally {
      clearTimeout(timer);
    }
  };

  const get = (path, options = {}) => request(path, { ...options, method: "GET" });
  const postForm = (path, form = {}, options = {}) => {
    const body = form instanceof URLSearchParams ? form : new URLSearchParams(form);
    return request(path, {
      ...options,
      method: "POST",
      body: body.toString(),
      headers: {
        "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
        "x-requested-with": "XMLHttpRequest",
        "referer": buildUrl(options.referer || "/"),
        ...(options.headers || {}),
      },
    });
  };

  return {
    origin,
    get cookie() { return cookieHeader(); },
    proxyUrl: proxy,
    get,
    postForm,
    request,
    buildUrl,
  };
}

export async function readText(response) {
  try {
    const buffer = await response.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const head = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, Math.min(bytes.length, 4096)));
    const contentType = response.headers?.get?.("content-type") || "";
    const charset = contentType.match(/charset=([^;\s]+)/i)?.[1]
      || head.match(/<meta[^>]+charset=["']?([^"'\s/>]+)/i)?.[1]
      || head.match(/<meta[^>]+content=["'][^"']*charset=([^"'\s;]+)/i)?.[1]
      || "utf-8";
    const normalized = /^(gbk|gb2312|gb18030)$/i.test(charset) ? "gb18030" : charset;
    return new TextDecoder(normalized, { fatal: false }).decode(bytes);
  } catch {
    return "";
  }
}

export async function readJson(response) {
  const text = await readText(response);
  try { return { json: JSON.parse(text), text }; } catch { return { json: null, text }; }
}

export function htmlToText(html = "") {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>|<\/div>|<\/li>|<\/tr>|<\/td>|<\/th>|<\/h[1-6]>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;?/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();
}

export function pageTitleFromHtml(html = "") {
  return String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, " ").trim() || "";
}
