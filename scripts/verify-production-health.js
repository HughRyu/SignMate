#!/usr/bin/env node
import { requestLocal } from "./local-http.js";

try {
  const response = await requestLocal({ timeoutMs: 10000 });
  const health = JSON.parse(response.body);
  process.exit(
    response.status >= 200 && response.status < 300
      && health.ok === true
      && health.commit === process.env.EXPECTED_REVISION
      && health.version === process.env.EXPECTED_VERSION
      ? 0
      : 1,
  );
} catch {
  process.exit(1);
}
