import { credentialGeneration } from "./utils/session-verification.js";
import { failurePolicy, confirmedAuthFailure } from "./utils/failure-policy.js";
// ============================================================
// runner — Driver 加载与签到执行引擎
// ============================================================

import { readFileSync, existsSync, unlinkSync } from "node:fs";
import { parse, stringify } from "yaml";
import { join } from "node:path";
import logger from "./utils/logger.js";
import notifier from "./notify.js";
import * as store from "./store.js";
import { getGlobalProxy, siteProxyMode, selectProxyUrl, hasUsableProxyCandidate } from "./utils/proxy.js";
import { fileURLToPath } from "node:url";
import { runtimeState, fresh } from "./utils/runtime-state.js";
import { operations } from "./utils/operations.js";
import { testDirect, testProxy, chooseProbeRoute } from "./utils/proxy.js";
import BUILTIN_SITES from "./builtin-sites.js";
import { atomicWriteFileSync } from "./utils/atomic-file.js";

// Driver 注册表: name → class
const DRIVER_REGISTRY = {};

const DEFAULT_SITE_CATEGORIES = [
  { key: "forum", label: "论坛", emoji: "💬" },
  { key: "pt", label: "PT站点", emoji: "📀" },
];

function normalizeCategoryKey(value = "") {
  return String(value || "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
}

function loadCategoryMetaSafe() {
  try {
    const path = fileURLToPath(new URL("../config/sites.yaml", import.meta.url));
    const raw = existsSync(path) ? (parse(readFileSync(path, "utf-8")) || {}) : {};
    const source = Array.isArray(raw.categories) && raw.categories.length ? raw.categories : DEFAULT_SITE_CATEGORIES;
    const out = new Map();
    for (const item of source) {
      const key = normalizeCategoryKey(item?.key);
      if (!key || out.has(key)) continue;
      out.set(key, { key, label: String(item.label || key).trim(), emoji: String(item.emoji || "🏷️").trim() });
    }
    return out.size ? out : new Map(DEFAULT_SITE_CATEGORIES.map(item => [item.key, item]));
  } catch {
    return new Map(DEFAULT_SITE_CATEGORIES.map(item => [item.key, item]));
  }
}

function siteCategory(siteConfig = {}) {
  return normalizeCategoryKey(siteConfig.category || (siteConfig.kind === "visit" ? "pt" : "forum")) || "forum";
}

function localDateKey(value = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: process.env.TZ || "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(value instanceof Date ? value : new Date(value || Date.now()));
}

function siteKind(site = {}) {
  return site.kind || (site.driver === "website" || site.driver === "visit" ? "visit" : "signin");
}

function siteMatchNames(site = {}) {
  return [site.key, site.driver, site.note, site.name].filter(Boolean).map(v => String(v));
}

async function successfulSiteKeysToday(sites = []) {
  const today = localDateKey();
  const nameToKey = new Map();
  const kindByKey = new Map();
  for (const site of sites) {
    const key = String(site.key || site.driver || "");
    if (!key) continue;
    kindByKey.set(key, siteKind(site));
    for (const name of siteMatchNames(site)) nameToKey.set(name, key);
  }
  if (!nameToKey.size) return new Set();

  const successful = new Set();
  const history = await store.getHistory(null, 800);
  for (const entry of history) {
    if (entry.success !== true) continue;
    if (localDateKey(entry.timestamp || entry.time || Date.now()) !== today) continue;
    const matchedKey = [entry.siteKey, entry.key, entry.site].filter(Boolean).map(v => String(v)).map(v => nameToKey.get(v) || "").find(Boolean);
    if (!matchedKey) continue;
    const entryKind = entry.kind || entry.details?.kind || "signin";
    if (entryKind !== kindByKey.get(matchedKey)) continue;
    successful.add(matchedKey);
  }
  return successful;
}

function stripUserCapabilityFields(sitesRaw = {}) {
  let changed = false;
  const sites = sitesRaw.sites || {};
  for (const site of Object.values(sites)) {
    if (!site || typeof site !== "object") continue;
    for (const field of ["kind", "signin_mode", "enforced_kind"]) {
      if (Object.prototype.hasOwnProperty.call(site, field)) {
        delete site[field];
        changed = true;
      }
    }
  }
  return changed;
}

function mergeSiteWithBuiltin(key, override = {}) {
  const { kind: _kind, signin_mode: _signinMode, enforced_kind: _enforcedKind, ...userConfig } = override || {};
  if (["piggo-me", "hdsky-me", "open-cd", "ourbits-club"].includes(key) && (!userConfig.driver || ["nexusphp", "piggo"].includes(userConfig.driver))) {
    for (const field of ["verification_type", "verification_auto", "signin_blocked_by_verification", "verification_note"]) delete userConfig[field];
  }
  if ((key === "sb-sb" && userConfig.driver === "forum-visit") || (key === "piggo-me" && userConfig.driver === "nexusphp")) delete userConfig.driver;
  return { ...(BUILTIN_SITES[key] || {}), ...userConfig };
}

function firstNonEmpty(...values) {
  return values.map(v => String(v ?? "").trim()).find(Boolean) || "";
}

function inferResultStatus(result = {}) {
  const details = result.details || {};
  const steps = Array.isArray(result.steps) ? result.steps : [];
  const message = String(result.message || "");
  const stepText = steps.map(s => `${s.label || ""} ${s.detail || ""}`).join("；");
  const allText = `${message}；${stepText}`;
  const siteKind = result.kind || "signin";

  if (details.checkinAction === "already_signed_before_run" || (details.alreadySigned === true && details.clickedSignIn !== true && details.submitted !== true) || /运行前已是已签到状态|今日已完成签到|今天已完成签到|今日已签到|今天已签到|已签到\d+天/.test(allText)) return "✓ 今日已签到";
  if (details.checkinAction === "captcha_solved" || (result.success && /OCR 验证码通过|验证码通过/.test(allText))) return "✓ 验证码通过，签到成功";
  // 成功结果优先按成功摘要处理，避免步骤名“验证码/OCR”导致通知误判为拦截。
  if (result.success && /已点击|点击签到|签到成功|签到已得|本次签到获得|签到获得|领取|获得|奖励|魔力值|分享率|check.?in/i.test(allText)) return siteKind === "visit" ? "✓ 保活成功" : "✓ 签到成功";
  if (details.checkinBlockedByCaptcha || details.verificationBlocked || /验证码|极验|captcha|人机|验证措施|验证码输入错误/.test(allText)) return "⚠ 验证码拦截";
  if (result.success) return siteKind === "visit" ? "✓ 保活完成" : "✓ 状态正常";
  if (/Cookie 未配置|登录态异常|访问失败或登录态异常|未识别到登录用户|未登录|账号态|请更新 Cookie|Cookie.*失效|HTTP 401|HTTP 403/.test(allText)) return "⚠ 登录态异常";
  if (/站点离线|直连失败|没有可用代理|ENOTFOUND|ETIMEDOUT|ECONN|timeout/i.test(allText)) return "⚠ 站点不可达";
  return siteKind === "visit" ? "✗ 保活失败" : "✗ 签到失败";
}

function compactNotifyHead(result = {}, lines = []) {
  const icon = result.success ? "✅" : "❌";
  const site = String(result.site || result.name || result.key || result.siteKey || "站点").trim();
  if (site && site !== "站点") return `${icon} ${site}`;
  const first = String(lines[0] || "").trim();
  const match = first.match(/^([✅❌⚠️⚠✗✓]\s*)?([^:：\n]+)[:：]/);
  return match ? `${icon} ${match[2].trim()}` : (first || `${icon} 站点`);
}

function compactMTeamResultForNotify(result = {}, status = "✓ 保活成功") {
  const details = result.details || {};
  if (!result.success) return null;
  const site = String(result.site || result.name || result.key || result.siteKey || "M-Team").trim() || "M-Team";
  const username = details.username || "-";
  const bonus = details.bonus || "-";
  return [`✅ ${site}: 保活完成，API 令牌有效；用户 ${username}；魔力 ${bonus}；`, `📝 ${status}`].join("\n");
}

export function compactResultForNotify(result = {}) {
  const formatted = String(result.formatted || "");
  const lines = formatted.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const head = compactNotifyHead(result, lines);
  const detailLine = lines.find(line => line.startsWith("📝")) || `📝 ${result.message || ""}`;
  const detail = detailLine.replace(/^📝\s*/, "").trim();
  const details = result.details || {};
  const status = inferResultStatus(result);

  if (details.checkinAction === "api_token_keepalive") {
    const mteam = compactMTeamResultForNotify(result, status);
    if (mteam) return mteam;
  }

  const seenParts = new Set();
  const parts = detail.split(/[；;]+/).map(part => part.trim()).filter(Boolean)
    .filter(part => part !== status && !/^✓\s*(签到成功|今日已签到|保活成功|保活完成)$/.test(part))
    .filter(part => {
      const normalized = part.replace(/\s+/g, " ");
      if (seenParts.has(normalized)) return false;
      seenParts.add(normalized);
      return true;
    });
  const picked = [];
  const prefer = [/连续签到|累计签到|已签到\s*\d+\s*天/, /总签到/, /魔力值|魔力|分享率|积分|金币|鸡腿|经验|碎银子|等级|用户|活跃|能量/, /检查时间|签到时间/];
  for (const re of prefer) {
    const idx = parts.findIndex(part => re.test(part) && !picked.includes(part));
    if (idx >= 0) picked.push(parts[idx]);
  }
  for (const part of parts) {
    if (picked.length >= 3) break;
    if (!picked.includes(part)) picked.push(part);
  }

  if (details.beforeDays !== null && details.beforeDays !== undefined && details.afterDays !== null && details.afterDays !== undefined) {
    const delta = Number(details.daysDelta ?? (details.afterDays - details.beforeDays));
    const summary = `天数 ${details.beforeDays} → ${details.afterDays}${Number.isFinite(delta) ? `（+${delta}）` : ""}`;
    if (!picked.some(part => part.includes("天数 "))) picked.unshift(summary);
  }

  const detailLines = [`📝 ${status}`];
  for (let i = 0; i < Math.min(picked.length, 2); i++) detailLines.push(`   ${picked[i]}`);
  if (picked.length > 2) detailLines.push(`   ${picked.slice(2).join("；")}`);
  return [head, ...detailLines].join("\n");
}

function buildCategorizedNotifyMessages(results = []) {
  const categoryMeta = loadCategoryMetaSafe();
  const groups = new Map();
  for (const result of results) {
    if (!result?.formatted) continue;
    const key = result.category || "forum";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(result);
  }

  const order = ["forum", "pt", ...categoryMeta.keys()];
  const seen = new Set();
  const out = [];
  for (const key of order) {
    if (seen.has(key) || !groups.has(key)) continue;
    seen.add(key);
    const items = groups.get(key);
    const meta = categoryMeta.get(key) || { label: key, emoji: "🏷️" };
    const ok = items.filter(item => item.success).length;
    out.push(`${meta.emoji || "🏷️"} ${meta.label || key}（${ok}/${items.length}）`);
    for (const item of items) out.push(compactResultForNotify(item));
  }
  return out;
}

function loadNotifyConfigSafe() {
  try {
    const path = fileURLToPath(new URL("../config/notify.yaml", import.meta.url));
    if (!existsSync(path)) return {};
    return parse(readFileSync(path, "utf-8")) || {};
  } catch {
    return {};
  }
}


const BATCH_STATE_PATH = join(
  process.env.SIGNMATE_DATA_DIR || fileURLToPath(new URL("../data", import.meta.url)),
  "batch-state.json",
);
let activeBatchRun = null;
let batchRunReservation = null;
let batchInterruptedNotified = false;

export class BatchAlreadyRunningError extends Error {
  constructor(state) {
    super("已有批量任务正在执行，请等待完成或先终止当前任务");
    this.name = "BatchAlreadyRunningError";
    this.code = "BATCH_ALREADY_RUNNING";
    this.state = state || { active: true };
  }
}

function assertNoActiveBatchRun() {
  if (!activeBatchRun && !batchRunReservation) return;
  throw new BatchAlreadyRunningError(getBatchState());
}

function readBatchStateSafe() {
  try {
    if (!existsSync(BATCH_STATE_PATH)) return null;
    return JSON.parse(readFileSync(BATCH_STATE_PATH, "utf-8"));
  } catch (err) {
    logger.warn(`[批量状态] 读取失败: ${err.message}`);
    return null;
  }
}

function writeBatchStateSafe(state) {
  try {
    atomicWriteFileSync(BATCH_STATE_PATH, JSON.stringify(state, null, 2));
  } catch (err) {
    logger.warn(`[批量状态] 写入失败: ${err.message}`);
  }
}

function clearBatchStateSafe() {
  try {
    if (existsSync(BATCH_STATE_PATH)) unlinkSync(BATCH_STATE_PATH);
  } catch (err) {
    logger.warn(`[批量状态] 清理失败: ${err.message}`);
  }
}

export function dismissCompletedBatchState(expectedId = "") {
  const state = readBatchStateSafe();
  if (!state) return { ok: true, cleared: false, state: { active: false }, message: "当前没有可清理的批量状态" };
  if (activeBatchRun || state.active === true) {
    return { ok: false, cleared: false, state: getBatchState(), error: "批量任务仍在执行，不能清理状态" };
  }
  if (expectedId && state.id && expectedId !== state.id) {
    return { ok: false, cleared: false, state: getBatchState(), error: "批量状态已变化，请刷新后重试" };
  }
  const completed = !!state.completedAt;
  const cancelled = !!state.cancelledAt || !!state.cancelRequestedAt;
  const notifyFailed = !!state.notifyFailedAt || !!state.notifyError;
  if (!completed && !cancelled && !notifyFailed) {
    return { ok: false, cleared: false, state: getBatchState(), error: "该批量状态仍可继续处理，不能清理" };
  }
  clearBatchStateSafe();
  return { ok: true, cleared: true, state: { active: false }, message: "批量状态已清理" };
}

function batchKindLabel(kind) {
  return kind === "visit" ? "访问保活" : "全部签到";
}

function compactBatchStateForNotify(state = {}, reason = "未知原因") {
  const done = Number(state.done || 0);
  const total = Number(state.total || 0);
  const ok = Number(state.successCount || 0);
  const failed = Number(state.failureCount || 0);
  const started = state.startedAt ? new Date(state.startedAt).toLocaleString("zh-CN", { timeZone: process.env.TZ || "Asia/Shanghai", hour12: false }) : "未知";
  const current = state.currentSite ? `；中断时正在处理：${state.currentSite}` : "";
  const last = Array.isArray(state.results) && state.results.length
    ? state.results.slice(-5).map(r => `${r.success ? "✅" : "❌"} ${r.site || r.key || "站点"}`).join("、")
    : "暂无已完成站点";
  return [
    `⚠️ ${batchKindLabel(state.kind)}任务被中断：${reason}`,
    `进度：${done}/${total}；成功 ${ok}；失败 ${failed}${current}`,
    `开始时间：${started}`,
    `最近结果：${last}`,
    "说明：这通常发生在容器重启、docker compose 重建、主机重启或进程被终止时。",
  ];
}

async function notifyBatchInterrupted(state, reason) {
  if (!state || state.completedAt || state.interruptedNotifiedAt || batchInterruptedNotified) return false;
  batchInterruptedNotified = true;
  const title = `SignMate ${batchKindLabel(state.kind)}被中断`;
  const messages = compactBatchStateForNotify(state, reason);
  try {
    await notifier.send(title, messages, "signin");
    writeBatchStateSafe({ ...state, interruptedNotifiedAt: new Date().toISOString(), interruptReason: reason });
    return true;
  } catch (err) {
    logger.warn(`[批量状态] 中断通知发送失败: ${err.message}`);
    return false;
  }
}

export async function notifyInterruptedBatchOnStartup() {
  const state = readBatchStateSafe();
  if (!state || state.completedAt || state.interruptedNotifiedAt) return false;
  logger.warn(`[批量状态] 检测到上次${batchKindLabel(state.kind)}未完成: ${state.done || 0}/${state.total || 0}`);
  return notifyBatchInterrupted(state, "服务重启后检测到上次批量任务未完成");
}

export async function notifyActiveBatchBeforeExit(signal = "SIGTERM") {
  const state = activeBatchRun || readBatchStateSafe();
  if (!state || state.completedAt) return false;
  const withSignal = { ...state, interruptedAt: new Date().toISOString(), interruptSignal: signal };
  writeBatchStateSafe(withSignal);
  return notifyBatchInterrupted(withSignal, `收到 ${signal}，服务正在退出`);
}

export function getBatchState() {
  const state = activeBatchRun || readBatchStateSafe();
  if (!state && !batchRunReservation) return { active: false };
  if (!state) return { active: true, preparing: true, startedAt: batchRunReservation.startedAt };
  const active = !!activeBatchRun || !!batchRunReservation || (!state.completedAt && !state.interruptedNotifiedAt && !state.cancelledAt && !state.interruptedAt && !state.fatalError);
  return { ...state, active, ...(batchRunReservation && !activeBatchRun ? { preparing: true } : {}) };
}

export function requestBatchCancel(reason = "用户手动终止") {
  const now = new Date().toISOString();
  const state = activeBatchRun || readBatchStateSafe();
  if (!state || state.completedAt) {
    return { active: false, message: "当前没有正在执行的批量任务", state: state || { active: false } };
  }
  const next = {
    ...state,
    cancelRequestedAt: now,
    cancelReason: reason,
    stoppedByUser: true,
  };
  if (activeBatchRun) Object.assign(activeBatchRun, next);
  writeBatchStateSafe(next);
  return { active: !!activeBatchRun, message: activeBatchRun ? "已请求终止；当前站点结束后停止后续站点" : "已标记终止", state: getBatchState() };
}

export function resumeInterruptedBatchState() {
  const state = readBatchStateSafe();
  if (!state || state.completedAt || !state.interruptedNotifiedAt || Number(state.total || 0) <= 0) {
    return { ok: false, error: "没有可继续的中断批量任务", state: state || { active: false } };
  }
  const completedKeys = new Set([
    ...(Array.isArray(state.completedKeys) ? state.completedKeys : []),
    ...(Array.isArray(state.results) ? state.results : []).map(r => r.key || r.siteKey).filter(Boolean),
  ].filter(Boolean).map(String));
  return {
    ok: true,
    options: {
      kind: state.kind === "visit" ? "visit" : undefined,
      skipKeys: [...completedKeys],
      resumedFromBatchId: state.id,
      originalTotal: Number(state.total || 0),
    },
    state,
    remaining: Math.max(0, Number(state.total || 0) - completedKeys.size),
  };
}


/**
 * 注册一个 driver
 * @param {string} name    driver 名称（对应 sites.yaml 中的 driver 字段）
 * @param {class}  driverClass 继承自 BaseDriver 的类
 */
export function registerDriver(name, driverClass) {
  DRIVER_REGISTRY[name] = driverClass;
}

/**
 * 加载所有配置
 */
export function loadConfig() {
  // 加载 sites.yaml（可选）。全新部署没有 sites.yaml 时应能启动，
  // 但站点列表保持为空；内置站点只作为后续“添加站点/模板”和已有配置 merge 的来源。
  const sitesPath = fileURLToPath(new URL("../config/sites.yaml", import.meta.url));
  const hasSitesConfig = existsSync(sitesPath);
  let sitesRaw = {};
  if (hasSitesConfig) {
    sitesRaw = parse(readFileSync(sitesPath, "utf-8")) || {};
    if (stripUserCapabilityFields(sitesRaw)) {
      atomicWriteFileSync(sitesPath, stringify(sitesRaw));
      logger.info("[配置] 已清理用户配置中的站点能力字段");
    }
  } else {
    logger.warn(`[配置] 未找到 sites.yaml，按全新部署空站点启动: ${sitesPath}`);
  }
  const proxy = getGlobalProxy(sitesRaw);
  const overrideSites = sitesRaw.sites || {};
  // 只运行/展示用户已经添加到 sites.yaml 的站点。
  // BUILTIN_SITES 只用于给已添加站点补默认字段，不能因为 sites.yaml 存在就自动展开全部内置站点。
  const siteKeys = Object.keys(overrideSites);
  const mergedSites = Object.fromEntries(
    siteKeys.map(key => [key, mergeSiteWithBuiltin(key, overrideSites[key])])
  );
  const sites = Object.entries(mergedSites).filter(([, site]) => site.hidden !== true).map(([key, site]) => {
    const rawProxyMode = siteProxyMode(site);
    // Prefer a healthy pool member when an older per-site proxy URL is no
    // longer reachable. Keeping the stale URL here made forced-proxy sites
    // repeatedly hit the dead first entry even though the pool had a usable
    // authenticated fallback.
    const proxyUrl = selectProxyUrl(proxy, site.proxy_url || "") || "";
    const hasUsableProxy = hasUsableProxyCandidate(proxy, proxyUrl || site.proxy_url || "");
    return {
      key,
      ...site,
      ...(runtimeState.read().failurePolicy?.[key]?.offline?.disabledAt ? { enabled: false } : {}),
      ...(runtimeState.read().siteProxy?.[key] || {}),
      // 站点代理模式必须按站点配置/自动判断执行，不能因全局代理开关关闭而静默改成 off。
      // 全局开关只影响“未明确配置代理策略”的默认状态；proxy:on 和 proxy:auto 的已保存判断都应生效。
      proxy_mode: rawProxyMode,
      proxy_url: proxyUrl,
      proxy_global_enabled: proxy.enabled,
      proxy_available: (rawProxyMode === "on" || rawProxyMode === "auto") ? hasUsableProxy : false,
      proxy_checked_at: runtimeState.read().siteProxy?.[key]?.proxy_checked_at || site.proxy_checked_at || site.proxyCheckedAt || null,
      proxy_direct_ok: runtimeState.read().siteProxy?.[key]?.proxy_direct_ok ?? site.proxy_direct_ok ?? site.proxyDirectOk ?? null,
    };
  });

  // 加载 secrets.yaml（可选）
  let secrets = {};
  const secretsPath = fileURLToPath(new URL("../config/secrets.yaml", import.meta.url));
  if (existsSync(secretsPath)) {
    secrets = parse(readFileSync(secretsPath, "utf-8"));
  }

  return { sites, secrets, proxy };
}


export async function resolveProxyForSite(siteConfig, forceProxy = false) {
  const proxyMode = siteConfig.proxy_mode || siteProxyMode(siteConfig);
  const proxyUrl = siteConfig.proxy_url || process.env.SIGNMATE_PROXY_URL || "";

  if (proxyMode === "off") {
    return { ...siteConfig, proxy_url: "", proxy_used: false, proxy_reason: "disabled", proxy_mode_used: "direct" };
  }

  if (forceProxy || proxyMode === "on") {
    if (!proxyUrl || siteConfig.proxy_available === false) {
      return { ...siteConfig, proxy_used: false, proxy_reason: "no_valid_proxy", proxy_mode_used: "offline", site_offline: true, offline_reason: "代理不可用：没有健康可用的代理" };
    }
    logger.info(`[代理] ${siteConfig.note || siteConfig.driver} → ${forceProxy ? "手动强制代理" : "强制使用代理"}`);
    return { ...siteConfig, proxy_url: proxyUrl, proxy_used: true, proxy_reason: forceProxy ? "forced_manual" : "forced", proxy_mode_used: "proxy" };
  }

  // Expired route observations must be rechecked; HTTP connectivity never
  // establishes authentication, which remains the driver's responsibility.
  if (!fresh(siteConfig.proxy_checked_at) && siteConfig.base_url) {
    const direct = await testDirect(siteConfig.base_url, 8000);
    const proxied = !direct.ok && proxyUrl ? await testProxy(proxyUrl, siteConfig.base_url, 10000) : null;
    const observation = { proxy_checked_at: new Date().toISOString(), proxy_direct_ok: direct.ok,
      proxy_last_mode: chooseProbeRoute(direct, proxied, siteConfig.proxy_last_mode),
      direct, proxied };
    runtimeState.update("siteProxy", siteConfig.key || siteConfig.driver, observation);
    siteConfig = { ...siteConfig, ...observation };
  }
  if (siteConfig.proxy_last_mode === "offline" && (siteConfig.direct?.reachable || siteConfig.proxied?.reachable)) {
    siteConfig = { ...siteConfig, proxy_last_mode: chooseProbeRoute(siteConfig.direct, siteConfig.proxied) };
  }
  if (siteConfig.proxy_last_mode === "offline") return { ...siteConfig, site_offline: true, proxy_mode_used: "offline", proxy_reason: "probe_failed", offline_reason: "直连和代理探测均失败，请查看代理诊断" };
  // An HTTP-denied direct route is reachable but unusable for the site. Do not
  // let a stale "direct" label override the explicit failed direct probe.
  if (siteConfig.proxy_direct_ok === true || (siteConfig.proxy_direct_ok !== false && siteConfig.proxy_last_mode === "direct")) {
    logger.info(`[代理] ${siteConfig.note || siteConfig.driver} → 自动模式使用已保存判断：直连`);
    return { ...siteConfig, proxy_url: "", proxy_used: false, proxy_reason: "saved_direct", proxy_mode_used: "direct" };
  }

  if (siteConfig.proxy_direct_ok === false || siteConfig.proxy_last_mode === "proxy") {
    if (!proxyUrl || siteConfig.proxy_available === false) {
      logger.warn(`[代理] ${siteConfig.note || siteConfig.driver} → 自动模式已保存为代理，但当前没有健康可用的代理`);
      return { ...siteConfig, proxy_used: false, proxy_reason: "saved_proxy_no_valid_proxy", proxy_mode_used: "offline", site_offline: true, offline_reason: "代理不可用：自动模式已保存为走代理，但当前没有健康可用的代理" };
    }
    logger.info(`[代理] ${siteConfig.note || siteConfig.driver} → 自动模式使用已保存判断：代理`);
    return { ...siteConfig, proxy_url: proxyUrl, proxy_used: true, proxy_reason: "saved_proxy", proxy_mode_used: "proxy" };
  }

  // 旧配置没有保存过自动判断时，默认直连；下次保存“自动”时会写入明确结果。
  logger.info(`[代理] ${siteConfig.note || siteConfig.driver} → 自动模式未保存判断，默认直连`);
  return { ...siteConfig, proxy_url: "", proxy_used: false, proxy_reason: "auto_unchecked_direct", proxy_mode_used: "direct" };
}

function rememberProxyMode(siteConfig, mode, directOk = null) {
  if (!mode || mode === "offline") return;
  runtimeState.update("siteProxy", siteConfig.key || siteConfig.driver, {
    proxy_last_mode: mode, proxy_checked_at: new Date().toISOString(),
    proxy_direct_ok: directOk ?? mode === "direct",
  });
}

/**
 * 执行单个站点的签到
 *
 * @param {object} siteConfig  站点配置
 * @param {object} secrets     全局凭据
 * @returns {Promise<{success: boolean, message: string, site: string}>}
 */
const runningSites = new Set();
export async function runSingle(siteConfig, secrets, options = {}) {
  const key = siteConfig.key || siteConfig.driver;
  const automatic = !!options.source && options.source !== "manual";
  if (options.source === "schedule") {
    const current = loadConfig();
    const freshSite = current.sites.find(site => (site.key || site.driver) === key);
    if (!freshSite) return { skipped: true, success: false, siteKey: key, message: "站点已移除" };
    siteConfig = freshSite;
    secrets = current.secrets;
  }
  const blocked = siteConfig.enabled === false ? "站点已禁用" : failurePolicy.gate(key, secrets[key], automatic);
  if (blocked || runningSites.has(key)) return { skipped: true, success: false, siteKey: key, site: siteConfig.note || key, message: blocked || "站点正在执行" };
  runningSites.add(key);
  let run;
  try {
    failurePolicy.start(key, secrets[key], automatic);
    run = operations.begin(siteConfig, options.source || "manual");
    const result = await executeSingle(siteConfig, secrets);
    if (options.diagnostic || result.details?.dryRun === true) return operations.finish(run, result, { record: false });
    failurePolicy.record(key, secrets[key], result);
    if (!result.success && siteConfig.base_url && !confirmedAuthFailure(result) && result.details?.failureType !== "challenge") {
      await failurePolicy.checkOffline(siteConfig, secrets[key], loadConfig().proxy);
    }
    const policy = failurePolicy.status(key, secrets[key]);
    if (policy.autoDisabled || policy.authPaused) {
      result.message += policy.autoDisabled ? "；连续三天不可达，已自动禁用" : "；连续三次确认登录失效，已暂停自动执行";
      if (result.formatted) result.formatted += `\n🛑 ${policy.autoDisabled ? "站点已自动禁用" : "请更新 Cookie 后恢复自动执行"}`;
    }
    const current = runtimeState.read().verification?.[key];
    if (current?.generation === credentialGeneration(secrets[key]) && (["unsupported", "unconfirmed", "unverified"].includes(current.status) || (current.status === "invalid" && result.success))) {
      runtimeState.update("verification", key, { ...current, status: result.success ? "execution_succeeded" : "unconfirmed", checkedAt: new Date().toISOString() });
    }
    return operations.finish(run, result);
  } catch (error) {
    if (!run) throw error;
    const result = { success: false, site: siteConfig.note || siteConfig.driver,
      siteKey: siteConfig.key || siteConfig.driver, kind: siteConfig.kind || "signin",
      message: error?.message || "执行异常" };
    if (options.diagnostic) return operations.finish(run, result, { record: false });
    failurePolicy.record(key, secrets[key], result);
    return operations.finish(run, result);
  } finally { runningSites.delete(key); }
}

async function executeSingle(siteConfig, secrets) {
  const executionStartedAt = Date.now();
  const driverName = siteConfig.driver;
  const DriverClass = DRIVER_REGISTRY[driverName];

  if (!DriverClass) {
    logger.warn(`[跳过] Driver "${driverName}" 未注册，请确认已 import`);
    return { success: false, message: `Driver "${driverName}" 未注册`, site: siteConfig.note || driverName, siteKey: siteConfig.key || driverName, kind: siteConfig.kind || "signin" };
  }

  let effectiveSiteConfig = await resolveProxyForSite(siteConfig);
  if (!effectiveSiteConfig.proxy_candidate_url && siteConfig.proxy_url && siteConfig.proxy_url !== effectiveSiteConfig.proxy_url) {
    effectiveSiteConfig = { ...effectiveSiteConfig, proxy_candidate_url: siteConfig.proxy_url };
  }
  if (effectiveSiteConfig.site_offline) {
    return { success: false, message: effectiveSiteConfig.offline_reason || "站点离线：直连和代理均不可用", site: siteConfig.note || driverName, formatted: `❌ ${siteConfig.note || driverName}
📝 ${effectiveSiteConfig.offline_reason || "站点离线"}`, siteKey: siteConfig.key || driverName, kind: siteConfig.kind || "signin", category: siteCategory(siteConfig), categoryLabel: (loadCategoryMetaSafe().get(siteCategory(siteConfig))?.label || siteCategory(siteConfig)), details: { proxyModeUsed: "offline", proxyUsed: false, proxyReason: effectiveSiteConfig.proxy_reason }, steps: [{ label: "判断站点连通性", ok: false, detail: effectiveSiteConfig.offline_reason || "站点离线" }] };
  }
  let driver = new DriverClass(effectiveSiteConfig, secrets);
  let result = await driver.runWithRetry();

  result.details = {
    ...(result.details || {}),
    proxyModeUsed: effectiveSiteConfig.proxy_mode_used,
    proxyUsed: effectiveSiteConfig.proxy_used,
    proxyReason: effectiveSiteConfig.proxy_reason,
    durationMs: Date.now() - executionStartedAt,
  };
  if (result.success) rememberProxyMode(siteConfig, effectiveSiteConfig.proxy_mode_used, effectiveSiteConfig.proxy_mode_used === "direct");
  const logLine = driver.formatResult(result);
  logger.info(logLine);

  return {
    success: result.success,
    message: result.message,
    site: siteConfig.note || driverName,
    siteKey: siteConfig.key || driverName,
    formatted: logLine,
    kind: siteConfig.kind || (siteConfig.driver === "website" || siteConfig.driver === "visit" ? "visit" : "signin"),
    category: siteCategory(siteConfig),
    categoryLabel: (loadCategoryMetaSafe().get(siteCategory(siteConfig))?.label || siteCategory(siteConfig)),
    details: result.details || null,
    steps: result.steps || [],
  };
}

/**
 * 执行所有已启用的站点任务（签到或保活）
 */
async function executeBatchRun(options = {}, dependencies = {}) {
  const loadConfigFn = dependencies.loadConfig || loadConfig;
  const successfulSiteKeysTodayFn = dependencies.successfulSiteKeysToday || successfulSiteKeysToday;
  const runSingleFn = dependencies.runSingle || runSingle;
  const { sites, secrets } = loadConfigFn();
  const kind = options.kind || null;
  const autoOnly = options.autoOnly === true;
  const skipKeys = new Set(Array.isArray(options.skipKeys) ? options.skipKeys.map(String) : []);
  const onlyKeys = Array.isArray(options.onlyKeys) && options.onlyKeys.length ? new Set(options.onlyKeys.map(String)) : null;
  const candidates = sites.filter(s => {
    if (s.enabled === false) return false;
    const key = String(s.key || s.driver || "");
    if (failurePolicy.gate(key, secrets[key], true)) return false;
    if (skipKeys.has(key)) return false;
    if (onlyKeys && !onlyKeys.has(key) && !onlyKeys.has(String(s.driver || "")) && !onlyKeys.has(String(s.note || ""))) return false;
    const currentKind = siteKind(s);
    if (kind && currentKind !== kind) return false;
    if (autoOnly && s.schedule && s.schedule !== "auto") return false;
    if (autoOnly && options.scheduleMode) {
      const defaultMode = options.defaultScheduleMode === "random" ? "random" : "fixed";
      const rawMode = s.schedule_mode || s.scheduleMode || defaultMode;
      const mode = rawMode === "independent" ? "independent" : (rawMode === "random" || (rawMode === "batch" && defaultMode === "random") ? "random" : "fixed");
      if (mode !== options.scheduleMode) return false;
    }
    return true;
  });

  const todaySuccessfulKeys = options.skipTodaySuccess === false ? new Set() : await successfulSiteKeysTodayFn(candidates);
  const enabled = candidates.filter(s => !todaySuccessfulKeys.has(String(s.key || s.driver || ""))).sort((a, b) => {
    if (kind) return 0;
    const rank = site => siteKind(site) === "signin" ? 0 : 1;
    return rank(a) - rank(b);
  });

  if (todaySuccessfulKeys.size) {
    logger.info(`[${kind === "visit" ? "保活" : "签到"}] 今日已有成功记录，自动跳过: ${[...todaySuccessfulKeys].join(", ")}`);
  }

  if (enabled.length === 0) {
    logger.info(todaySuccessfulKeys.size ? "[签到] 候选站点今日均已有成功记录，跳过执行" : "[签到] 没有已启用的站点");
    return [];
  }

  logger.info(`[${kind === "visit" ? "保活" : "签到"}] 开始执行 (${enabled.length} 个站点)`);

  const results = [];
  const batchState = {
    id: `${kind || "all"}-${Date.now()}`,
    kind: kind === "visit" ? "visit" : (kind === "signin" ? "signin" : "all"),
    startedAt: new Date().toISOString(),
    scheduleMode: options.scheduleMode || options.manualScheduleMode || null,
    total: Number(options.originalTotal || 0) || candidates.length,
    done: skipKeys.size + todaySuccessfulKeys.size,
    successCount: 0,
    failureCount: 0,
    currentSite: "",
    currentKey: "",
    results: [],
    completedKeys: [],
    ...(options.resumedFromBatchId ? { resumedFromBatchId: options.resumedFromBatchId } : {}),
    ...((skipKeys.size || todaySuccessfulKeys.size) ? { skippedKeys: [...skipKeys, ...todaySuccessfulKeys] } : {}),
    ...(todaySuccessfulKeys.size ? { skippedTodaySuccessKeys: [...todaySuccessfulKeys] } : {}),
  };
  activeBatchRun = batchState;
  batchInterruptedNotified = false;
  writeBatchStateSafe(batchState);

  let fatalError = null;
  try {
    for (const site of enabled) {
      if (batchState.cancelRequestedAt) {
        logger.warn(`[${kind === "visit" ? "保活" : "签到"}] 已终止，跳过剩余站点: ${batchState.done}/${batchState.total}`);
        break;
      }
      logger.info(`[${"-".repeat(40)}]`);
      batchState.currentSite = site.note || site.key || site.driver || "未知站点";
      batchState.currentKey = site.key || site.driver || "";
      writeBatchStateSafe(batchState);
      try {
        const result = await runSingleFn(site, secrets, { source: options.autoOnly ? "schedule" : "manual-batch" });
        const runScheduleMode = options.scheduleMode || options.manualScheduleMode || null;
        if (runScheduleMode) {
          result.details = { ...(result.details || {}), scheduleMode: runScheduleMode };
          result.scheduleMode = runScheduleMode;
        }
        if (!result.skipped) results.push(result);
        else skipKeys.add(site.key || site.driver);
      } catch (err) {
        const siteName = site.note || site.key || site.driver || "未知站点";
        const message = `执行异常：${err?.message || String(err)}`;
        logger.error(`[${siteName}] ${message}`);
        results.push({
          site: siteName,
          key: site.key,
          category: siteCategory(site),
          kind: site.kind || (site.driver === "website" || site.driver === "visit" ? "visit" : "signin"),
          success: false,
          message,
          details: { error: err?.stack || err?.message || String(err), ...((options.scheduleMode || options.manualScheduleMode) ? { scheduleMode: options.scheduleMode || options.manualScheduleMode } : {}) },
          scheduleMode: options.scheduleMode || options.manualScheduleMode || null,
          steps: [{ label: "执行异常", ok: false, detail: err?.message || String(err) }],
          formatted: `❌ ${siteName}\n📝 ${message}`,
          timestamp: new Date().toISOString(),
          time: Date.now(),
        });
      } finally {
        const latest = results[results.length - 1];
        batchState.done = skipKeys.size + todaySuccessfulKeys.size + results.length;
        batchState.successCount = results.filter(r => r.success).length;
        batchState.failureCount = results.length - batchState.successCount;
        if (latest) {
          batchState.results = results.slice(-20).map(r => ({ site: r.site, key: r.key || r.siteKey, siteKey: r.siteKey || r.key, success: !!r.success, message: String(r.message || "").slice(0, 200), time: r.time || Date.now() }));
          batchState.completedKeys = [...skipKeys, ...todaySuccessfulKeys, ...results.map(r => r.key || r.siteKey).filter(Boolean)];
        }
        writeBatchStateSafe(batchState);
      }
    }

    batchState.currentSite = "";
    batchState.currentKey = "";
    batchState.completedAt = new Date().toISOString();
    if (batchState.cancelRequestedAt) batchState.cancelledAt = batchState.completedAt;
    writeBatchStateSafe(batchState);

    logger.info(`[${kind === "visit" ? "保活" : "签到"}] ${batchState.cancelRequestedAt ? "已终止" : "完成"}: ${results.filter(r => r.success).length}/${results.length} 成功`);

    // 发送通知
    if (results.some(r => r.formatted)) {
      const successCount = results.filter(r => r.success).length;
      const totalCount = results.length;
      const title = `${batchState.cancelRequestedAt ? "已终止 · " : ""}${kind === "visit" ? "访问保活报告" : (kind ? "自动签到报告" : "全部签到/保活报告")} (${successCount}/${totalCount})`;
      const notifyConfig = loadNotifyConfigSafe();
      const signinNotify = notifyConfig.signin || {};
      const onlyFailures = signinNotify.only_failures === true;
      const notifyResults = onlyFailures ? results.filter(r => !r.success) : results;
      const out = buildCategorizedNotifyMessages(notifyResults);
      if (out.length > 0) {
        try {
          await notifier.send(title, out, "signin");
        } catch (err) {
          batchState.notifyFailedAt = new Date().toISOString();
          batchState.notifyError = err?.message || String(err);
          writeBatchStateSafe(batchState);
          logger.error(`[通知] 批量结果通知失败，保留批量状态供前台提示: ${batchState.notifyError}`);
        }
      }
    }
  } catch (err) {
    fatalError = err;
    batchState.currentSite = "";
    batchState.currentKey = "";
    batchState.interruptedAt = new Date().toISOString();
    batchState.interruptReason = err?.message || String(err);
    batchState.fatalError = err?.stack || err?.message || String(err);
    writeBatchStateSafe(batchState);
    throw err;
  } finally {
    activeBatchRun = null;
    if (!fatalError && !batchState.notifyFailedAt) {
      // Cancelled batches should stop cleanly without leaving a persistent “知道了” task card.
      // Keep state only when notification failed, so the frontend can surface that problem.
      clearBatchStateSafe();
    } else {
      writeBatchStateSafe(batchState);
    }
  }
  return results;
}

export async function runAll(options = {}, dependencies = {}) {
  assertNoActiveBatchRun();
  batchRunReservation = { startedAt: new Date().toISOString() };
  try {
    return await executeBatchRun(options, dependencies);
  } finally {
    batchRunReservation = null;
  }
}
