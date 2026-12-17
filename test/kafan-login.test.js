import test from "node:test";
import assert from "node:assert/strict";
import { classifyKafanLoginFailure } from "../src/drivers/kafan.js";
import { kafanCheckinSucceeded } from "../src/utils/kafan-result.js";
test("Kafan requires an actual login page, never a challenge or HTTP failure, to confirm expiry", () => {
  assert.equal(classifyKafanLoginFailure(200, "卡饭", "登录 注册"), "auth_expired");
  assert.equal(classifyKafanLoginFailure(200, "卡饭", "", '<form id="lsform">'), "auth_expired");
  assert.equal(classifyKafanLoginFailure(403, "", "请先登录"), "unconfirmed");
  assert.equal(classifyKafanLoginFailure(200, "Just a moment", "请先登录"), "challenge");
  assert.equal(classifyKafanLoginFailure(200, "卡饭", "页面维护中"), "unconfirmed");
  assert.equal(classifyKafanLoginFailure(200, "卡饭", "请先登录", '<script src="captcha.js"></script>'), "auth_expired");
});

test("Kafan requires explicit submission evidence; an unchanged counter is not success", () => {
  assert.equal(kafanCheckinSucceeded({ status: 200, submitText: "", verifyText: "累计签到 12 次", delta: 0 }), false);
  assert.equal(kafanCheckinSucceeded({ status: 200, submitText: "签到成功", verifyText: "累计签到 12 次", delta: 0 }), true);
  assert.equal(kafanCheckinSucceeded({ status: 200, submitText: "", verifyText: "今日已签到", delta: 0 }), true);
  assert.equal(kafanCheckinSucceeded({ status: 200, submitText: "您已签到完毕，今日已无需再次签到！", verifyText: "累计签到 204 次", delta: 0 }), true);
  assert.equal(kafanCheckinSucceeded({ status: 200, submitText: "您已簽到完畢，今日已無需再次簽到！", verifyText: "", delta: 0 }), true);
  assert.equal(kafanCheckinSucceeded({ status: 200, submitText: "您已签到完毕，今日已无需再次签到！", verifyText: "排行榜包含历史失败记录和登录后说明", delta: 0 }), true);
  assert.equal(kafanCheckinSucceeded({ status: 200, submitText: "收藏本站 | 切换到宽版 | 您已签到完毕，今日已无需再次签到！ | 拒绝非法内容", verifyText: "累计签到 204 次", delta: 0 }), true);
  assert.equal(kafanCheckinSucceeded({ status: 200, submitText: "签到失败：非法请求", verifyText: "今日已签到", delta: 1 }), false);
  assert.equal(kafanCheckinSucceeded({ status: 200, submitText: "失败：请求被拒绝", verifyText: "签到成功", delta: 1 }), false);
  assert.equal(kafanCheckinSucceeded({ status: 500, submitText: "签到成功", verifyText: "", delta: 1 }), false);
});
