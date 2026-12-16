import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const healthcheck = fileURLToPath(new URL("../scripts/healthcheck.js", import.meta.url));

function runHealthcheck() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [healthcheck], {
      env: { ...process.env, WEB_PORT: "6668" },
      stdio: "ignore",
    });
    child.on("error", reject);
    child.on("exit", code => resolve(code));
  });
}

test("container healthcheck reaches the app on port 6668", async t => {
  let status = 200;
  const server = http.createServer((req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.url, "/api/health");
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: status === 200 }));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(6668, "127.0.0.1", resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));

  assert.equal(await runHealthcheck(), 0);
  status = 503;
  assert.equal(await runHealthcheck(), 1);
});
