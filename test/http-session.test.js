import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHttpSession } from "../src/utils/http-session.js";

async function listen(handler) {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}` };
}

test("HTTP session keeps cookies on same-origin requests and rejects cross-origin targets", async () => {
  const received = [];
  const owner = await listen((req, res) => {
    received.push({ host: req.headers.host, url: req.url, cookie: req.headers.cookie || "" });
    if (req.url === "/redirect") {
      res.writeHead(302, { location: `${other.url}/redirected` });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  const leaked = [];
  const other = await listen((req, res) => {
    leaked.push({ url: req.url, cookie: req.headers.cookie || "" });
    res.writeHead(200);
    res.end("other");
  });
  try {
    const session = createHttpSession({ baseUrl: owner.url, cookie: "session=secret" });
    const same = await session.get("/same");
    assert.equal(same.status, 200);
    assert.equal(received[0].cookie, "session=secret");

    await assert.rejects(session.get(`${other.url}/absolute`), /拒绝跨源请求/);
    await assert.rejects(session.get(`//127.0.0.1:${new URL(other.url).port}/relative`), /拒绝跨源请求/);
    await assert.rejects(session.get("file:///etc/passwd"), /仅允许 HTTP\(S\)/);
    await assert.rejects(session.get("/redirect"), /拒绝跨源请求/);
    assert.equal(leaked.length, 0);
  } finally {
    await new Promise(resolve => owner.server.close(resolve));
    await new Promise(resolve => other.server.close(resolve));
  }
});

test("HTTP session follows validated redirects and only shares cookies with explicit origins", async () => {
  let destinationCookie = "";
  const destination = await listen((req, res) => {
    destinationCookie = req.headers.cookie || "";
    res.writeHead(200);
    res.end("done");
  });
  const source = await listen((req, res) => {
    res.writeHead(302, { location: `${destination.url}/landing` });
    res.end();
  });
  try {
    const denied = createHttpSession({ baseUrl: source.url, cookie: "session=secret" });
    await assert.rejects(denied.get("/start"), /拒绝跨源请求/);
    const allowed = createHttpSession({
      baseUrl: source.url,
      cookie: "session=secret",
      allowedOrigins: [destination.url],
    });
    const response = await allowed.get("/start");
    assert.equal(response.status, 200);
    assert.equal(destinationCookie, "session=secret");
  } finally {
    await new Promise(resolve => source.server.close(resolve));
    await new Promise(resolve => destination.server.close(resolve));
  }
});

test("HTTP session applies same-origin Set-Cookie updates and removals", async () => {
  const received = [];
  const server = await listen((req, res) => {
    received.push({ url: req.url, cookie: req.headers.cookie || "" });
    if (req.url === "/set") {
      res.setHeader("set-cookie", [
        "c_csrf=fresh; Path=/; HttpOnly",
        "remember=yes; Path=/; Max-Age=3600",
      ]);
    } else if (req.url === "/clear") {
      res.setHeader("set-cookie", "c_csrf=; Path=/; Max-Age=0");
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  try {
    const session = createHttpSession({ baseUrl: server.url, cookie: "session=secret; c_csrf=stale" });
    await session.get("/set");
    await session.get("/check");
    await session.get("/clear");
    await session.get("/final");
    assert.equal(received[0].cookie, "session=secret; c_csrf=stale");
    assert.match(received[1].cookie, /c_csrf=fresh/);
    assert.match(received[1].cookie, /remember=yes/);
    assert.match(received[2].cookie, /c_csrf=fresh/);
    assert.doesNotMatch(received[3].cookie, /c_csrf=/);
    assert.match(received[3].cookie, /session=secret/);
  } finally {
    await new Promise(resolve => server.server.close(resolve));
  }
});
