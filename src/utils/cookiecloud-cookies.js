// CookieCloud array order is not a creation/update timestamp. Resolve cookies
// by their actual request scope, and refuse ambiguous same-scope credentials.
export function cookieDomainMatch(hostname = "", domain = "", hostOnly = false) {
  const host = String(hostname).toLowerCase();
  const clean = String(domain).toLowerCase().replace(/^\./, "");
  return Boolean(host && clean && (host === clean || (!hostOnly && host.endsWith(`.${clean}`))));
}

export function cookieExpiresOk(cookie = {}, now = Date.now()) {
  const expires = Number(cookie.expirationDate ?? cookie.expires ?? 0);
  return !Number.isFinite(expires) || expires <= 0 || expires > now / 1000;
}

function pathMatches(requestPath, cookiePath) {
  return requestPath === cookiePath || (requestPath.startsWith(cookiePath)
    && (cookiePath.endsWith("/") || requestPath[cookiePath.length] === "/"));
}

export function selectCookieCloudCookies(cookieData = {}, targetUrl, now = Date.now()) {
  const url = new URL(targetUrl);
  const candidates = [];
  const matchedDomains = new Set();
  for (const [bucket, cookies] of Object.entries(cookieData || {})) {
    if (!Array.isArray(cookies)) continue;
    for (const item of cookies) {
      if (!item || !item.name || item.value == null) continue;
      const domain = String(item.domain || bucket).toLowerCase().replace(/^\./, "");
      const path = String(item.path || "/");
      if (!cookieDomainMatch(url.hostname, domain, item.hostOnly === true)
        || !pathMatches(url.pathname || "/", path)
        || (item.secure && url.protocol !== "https:")
        || item.partitionKey || item.partitioned === true
        || !cookieExpiresOk(item, now)) continue;
      const name = String(item.name);
      const value = String(item.value);
      if (!/^[!#$%&'*+.^_`|~\w-]+$/.test(name) || /[\x00-\x1f\x7f;]/.test(value)) continue;
      matchedDomains.add(bucket);
      candidates.push({ name, value, domain, path, hostOnly: item.hostOnly === true });
    }
  }
  // Prefer the most specific applicable path/domain. Never choose between
  // conflicting records of equal scope based on their array order or expiry.
  candidates.sort((a, b) => b.path.length - a.path.length || b.domain.length - a.domain.length
    || Number(b.hostOnly) - Number(a.hostOnly) || a.name.localeCompare(b.name));
  const selected = new Map();
  const conflicts = new Set();
  for (const item of candidates) {
    const previous = selected.get(item.name);
    if (!previous) selected.set(item.name, item);
    else if (previous.path === item.path && previous.domain === item.domain
      && previous.value !== item.value) conflicts.add(item.name);
  }
  const cookieNames = [...selected.keys()].sort();
  const cookieImportError = conflicts.size
    ? `同一作用域存在冲突 Cookie：${[...conflicts].sort().join(", ")}；已跳过覆盖，请检查 CookieCloud 的浏览器来源`
    : "";
  return {
    cookie: cookieImportError ? "" : [...selected.values()].map(item => `${item.name}=${item.value}`).join("; "),
    cookieCount: selected.size,
    cookieNames,
    matchedDomains: [...matchedDomains].sort(),
    cookieImportError,
  };
}
