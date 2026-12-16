const DEFAULT_FALLBACK = "/";

export function parseCookieHeader(header = "") {
  const out = {};
  for (const part of String(header || "").split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    try {
      const name = decodeURIComponent(part.slice(0, idx).trim());
      const value = decodeURIComponent(part.slice(idx + 1).trim());
      if (name) out[name] = value;
    } catch {
      // A malformed cookie must not turn an authenticated request into a 500.
    }
  }
  return out;
}

export function safeRedirectTarget(value, fallback = DEFAULT_FALLBACK) {
  const fallbackTarget = isSafeLocalPath(fallback) ? String(fallback) : DEFAULT_FALLBACK;
  return isSafeLocalPath(value) ? String(value) : fallbackTarget;
}

function isSafeLocalPath(value) {
  if (typeof value !== "string" || !value) return false;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\")) return false;
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  const path = value.split(/[?#]/, 1)[0];
  try {
    const decodedPath = decodeURIComponent(path);
    if (decodedPath.includes("\\") || decodedPath.startsWith("//")) return false;
  } catch {
    return false;
  }
  try {
    const base = new URL("http://signmate.invalid");
    return new URL(value, base).origin === base.origin;
  } catch {
    return false;
  }
}

export function createLoginRateLimiter({
  maxFailures = 5,
  windowMs = 15 * 60 * 1000,
  blockMs = 15 * 60 * 1000,
  maxEntries = 10_000,
  now = Date.now,
} = {}) {
  const records = new Map();
  const failureLimit = Math.max(1, Number(maxFailures) || 5);
  const timeWindow = Math.max(1, Number(windowMs) || 15 * 60 * 1000);
  const blockDuration = Math.max(1, Number(blockMs) || 15 * 60 * 1000);
  const entryLimit = Math.max(1, Number(maxEntries) || 10_000);

  const deny = retryAfterMs => ({
    allowed: false,
    blocked: true,
    retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
  });

  const check = key => {
    const timestamp = Number(now());
    const record = records.get(String(key || "unknown"));
    if (!record) return { allowed: true, blocked: false, retryAfterSeconds: 0 };
    if (record.blockedUntil > timestamp) return deny(record.blockedUntil - timestamp);
    const expired = record.blockedUntil > 0
      ? record.blockedUntil <= timestamp
      : timestamp - record.firstFailureAt >= timeWindow;
    if (expired) {
      records.delete(String(key || "unknown"));
      return { allowed: true, blocked: false, retryAfterSeconds: 0 };
    }
    return { allowed: true, blocked: false, retryAfterSeconds: 0 };
  };

  const recordFailure = key => {
    const timestamp = Number(now());
    const normalizedKey = String(key || "unknown");
    let record = records.get(normalizedKey);
    if (!record || timestamp - record.firstFailureAt >= timeWindow) {
      record = { firstFailureAt: timestamp, failures: 0, blockedUntil: 0 };
    }
    record.lastFailureAt = timestamp;
    record.failures += 1;
    if (record.failures >= failureLimit) record.blockedUntil = timestamp + blockDuration;
    records.delete(normalizedKey);
    while (records.size >= entryLimit) records.delete(records.keys().next().value);
    records.set(normalizedKey, record);
    if (record.blockedUntil > timestamp) return deny(record.blockedUntil - timestamp);
    return {
      allowed: true,
      blocked: false,
      failures: record.failures,
      remaining: failureLimit - record.failures,
      retryAfterSeconds: 0,
    };
  };

  const reset = key => {
    records.delete(String(key || "unknown"));
  };

  return { check, recordFailure, reset };
}
