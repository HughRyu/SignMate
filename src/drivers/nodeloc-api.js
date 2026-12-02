import { randomUUID } from "node:crypto";

// Verified against NodeLoc's current /static/features.js: GET for status,
// POST for check-in, /points for balance. The former Discourse routes are gone.
export function nodeLocOrigin(baseUrl = "https://www.nodeloc.com") {
  const url = new URL(baseUrl);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) throw new Error("NodeLoc 地址无效");
  if (url.hostname === "nodeloc.com") url.hostname = "www.nodeloc.com";
  return url.origin;
}

const ok = response => response?.status >= 200 && response.status < 300
  && response.json && !response.json.error && response.json.success !== false;
const number = value => typeof value === "number" && Number.isFinite(value) ? value : null;

export async function runNodeLocApi({ request, verifyOnly = false, steps = [] }) {
  const signTime = new Date().toLocaleString("zh-CN", { timeZone: "Asia/Shanghai", hour12: false });
  let submitted = false;
  const details = { signTime, clickedSignIn: false };
  const fail = (response, phase) => {
    const code = response?.json?.error?.code;
    const challenge = /just a moment|challenge-platform|checking your browser|验证|captcha/i.test(response?.text || "");
    // Only an explicit site JSON 401 proves expiry. 403/404/HTML/network errors do not.
    const expired = !submitted && response?.status === 401 && code === "unauthorized";
    return { success: false,
      message: expired ? "NodeLoc 登录态已失效，请更新 Cookie"
        : challenge ? "NodeLoc 安全验证未通过，暂时无法确认登录状态"
        : submitted ? "NodeLoc 签到已提交，但结果未确认；未自动重复提交，下次先查询今日状态"
        : `NodeLoc ${phase}未确认（HTTP ${response?.status || "unknown"}），不能据此判定 Cookie 失效`,
      details: { ...details, clickedSignIn: submitted,
        failureType: expired ? "auth_expired" : challenge ? "challenge" : "unconfirmed" }, steps };
  };
  const get = async (path, label) => {
    const response = await request(path, { method: "GET" });
    steps.push({ label, ok: Boolean(ok(response)), status: response.status });
    return response;
  };
  const balance = async () => {
    try {
      const response = await get("/api/v1/points", "读取 NodeLoc 账户能量");
      if (ok(response) && number(response.json.balance) !== null) details.totalEnergy = response.json.balance;
    } catch { /* Optional metrics cannot invalidate authenticated check-in status. */ }
  };
  const success = (message, alreadySigned) => ({ success: true, message,
    details: { ...details, authenticated: true, alreadySigned, clickedSignIn: submitted,
      checkinAction: verifyOnly ? "api_verified" : alreadySigned ? "api_already_signed" : "api_signed" }, steps });
  try {
    const before = await get("/api/v1/checkin", "查询 NodeLoc 今日签到状态");
    if (!ok(before) || typeof before.json.checked_in_today !== "boolean") return fail(before, "签到状态查询");
    details.authenticated = true;
    if (verifyOnly || before.json.checked_in_today) {
      await balance();
      return success(verifyOnly ? "NodeLoc 登录状态已确认（仅验证，未执行签到）" : "NodeLoc 今日已签到", before.json.checked_in_today);
    }
    submitted = true;
    const claimed = await request("/api/v1/checkin", {
      method: "POST", headers: { "Idempotency-Key": randomUUID() },
    });
    const alreadySigned = claimed.json?.error?.code === "already_checked_in";
    steps.push({ label: "提交 NodeLoc 签到（单次）", ok: Boolean(ok(claimed) || alreadySigned), status: claimed.status });
    // Even an error after POST can follow a successful mutation. Query once to
    // reconcile, never replay the POST or fall back to another transport.
    const after = await get("/api/v1/checkin", "复查 NodeLoc 今日签到状态");
    if (!ok(after) || after.json.checked_in_today !== true) return fail(after, "签到结果");
    if (ok(claimed) && number(claimed.json.points) !== null) details.rewardEnergy = claimed.json.points;
    if (ok(claimed) && number(claimed.json.balance) !== null) details.totalEnergy = claimed.json.balance;
    else await balance();
    return success(alreadySigned ? "NodeLoc 今日已签到" : "NodeLoc 签到成功，已复查今日状态", alreadySigned);
  } catch {
    return fail(null, "接口请求");
  }
}
