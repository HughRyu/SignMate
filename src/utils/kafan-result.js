const FAILURE_RE = /请先登录|登录后|错误|失败|非法|已关闭/;
const SUCCESS_RE = /签到成功|签到完成|恭喜|特奖励/;
const ALREADY_RE = /已经签到|已签到完毕|已签到|无需再次签到|無需再次簽到|今日已签到|今天已签到|不要太勤快|下次再来|已签过/;

function compact(value = "") {
  return String(value || "").replace(/\s+/g, " ").trim();
}

/**
 * Decide whether a Kafan submission is confirmed by the response itself.
 * A non-changing counter is deliberately not enough: the page contains the
 * current counter even when the submission was rejected or ignored.
 */
export function kafanCheckinSucceeded({ status, submitText = "", verifyText = "", delta = null } = {}) {
  const code = Number(status);
  if (!(code >= 200 && code < 400)) return false;
  const submit = compact(submitText);
  const verify = compact(verifyText);
  // The submission response is authoritative. The follow-up list page contains
  // unrelated rank/forum text that can include words such as “失败” or “登录后”;
  // do not let that page override an explicit already-signed submission receipt.
  if (FAILURE_RE.test(submit.slice(0, 1000))) return false;
  if (SUCCESS_RE.test(submit) || ALREADY_RE.test(submit)) return true;
  if (FAILURE_RE.test(verify.slice(0, 1000))) return false;
  if (SUCCESS_RE.test(verify) || ALREADY_RE.test(verify)) return true;
  return Number.isFinite(delta) && delta > 0;
}

export function kafanAlreadySigned(text = "") {
  return ALREADY_RE.test(compact(text));
}
