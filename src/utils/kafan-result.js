const FAILURE_RE = /请先登录|登录后|错误|失败|非法|已关闭/;
const EXPLICIT_FAILURE_RE = /(?:签到|提交|操作|请求)失败|失败\s*[:：]|请先登录|无权|拒绝访问|非法(?:请求|操作|访问)|已关闭/;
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
  // The explicit submission receipt is authoritative. Kafan's footer contains
  // generic words such as “非法”, and the follow-up list page contains unrelated
  // rank/forum text; neither may override a clear completion message. Explicit
  // failure messages still take precedence over success-looking page chrome.
  const submitHead = submit.slice(0, 1000);
  if (EXPLICIT_FAILURE_RE.test(submitHead)) return false;
  if (SUCCESS_RE.test(submit) || ALREADY_RE.test(submit)) return true;
  if (FAILURE_RE.test(submitHead)) return false;
  if (FAILURE_RE.test(verify.slice(0, 1000))) return false;
  if (SUCCESS_RE.test(verify) || ALREADY_RE.test(verify)) return true;
  return Number.isFinite(delta) && delta > 0;
}

export function kafanAlreadySigned(text = "") {
  return ALREADY_RE.test(compact(text));
}
