import fs from "node:fs";
import { requestLocal } from "./local-http.js";
const env = { ...process.env };
for (const path of [".env", "config/.env", "config/settings.env"]) {
  if (!fs.existsSync(path)) continue;
  for (const line of fs.readFileSync(path, "utf8").split(/\r?\n/)) {
    const match = line.trim().match(/^([A-Z_]+)=(.*)$/);
    if (match) env[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, "");
  }
}
const login = await requestLocal({ path: "/login", method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ username: env.SIGNMATE_AUTH_USERNAME || "admin", password: env.SIGNMATE_AUTH_PASSWORD || "" }).toString() });
const cookie = (login.headers["set-cookie"] || []).map(value => value.split(";")[0]).join("; ");
const response = await requestLocal({ path: "/api/batch-state", headers: { Cookie: cookie } });
if (response.status < 200 || response.status >= 300) throw new Error("无法确认服务空闲：身份认证失败");
const batch = JSON.parse(response.body);
if (!batch.ok || batch.data?.active !== false) throw new Error("批量任务正在执行或状态未知，暂不部署");
const health = JSON.parse((await requestLocal({ path: "/api/health" })).body);
if (health.activeCount > 0) throw new Error("单站任务正在执行，暂不部署");
console.log("idle");
