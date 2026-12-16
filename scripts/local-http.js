import http from "node:http";

// Node's fetch rejects some valid TCP ports (for example 6668) as forbidden
// HTTP ports before making a request. Local probes use node:http directly so
// they work with every port the application can listen on.
export function requestLocal({
  port = process.env.WEB_PORT || "9999",
  path = "/api/health",
  method = "GET",
  headers = {},
  body,
  timeoutMs = 10000,
} = {}) {
  return new Promise((resolve, reject) => {
    const numericPort = Number(port);
    if (!Number.isInteger(numericPort) || numericPort < 1 || numericPort > 65535) {
      reject(new Error("Invalid local port"));
      return;
    }
    const request = http.request({
      host: "127.0.0.1",
      port: numericPort,
      path,
      method,
      headers,
    }, (response) => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => resolve({
        status: response.statusCode || 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error("Local request timed out")));
    request.on("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}
