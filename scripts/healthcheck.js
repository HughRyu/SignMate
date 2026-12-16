#!/usr/bin/env node
import { requestLocal } from "./local-http.js";

try {
  const response = await requestLocal({ timeoutMs: 4000 });
  process.exit(response.status >= 200 && response.status < 300 ? 0 : 1);
} catch {
  process.exit(1);
}
