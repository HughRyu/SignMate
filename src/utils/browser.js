import { existsSync, readdirSync } from "fs";
import { join } from "path";

function firstExisting(candidates = []) {
  return candidates.find(path => path && existsSync(path));
}

function discoverLocalChromiumPath() {
  return firstExisting([
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ]);
}

function discoverPlaywrightChromiumPath() {
  const root = "/ms-playwright";
  if (!existsSync(root)) return undefined;
  const candidates = [];
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || !dir.name.startsWith("chromium")) continue;
    const base = join(root, dir.name);
    candidates.push(
      join(base, "chrome-linux64", "chrome"),
      join(base, "chrome-linux", "chrome"),
      join(base, "chrome-linux", "headless_shell"),
    );
  }
  return candidates.find(path => existsSync(path));
}

export async function resolveChromiumExecutablePath(chromium) {
  const configured = process.env.CHROMIUM_PATH || process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  if (configured) return configured;
  const detected = typeof chromium?.executablePath === "function" ? chromium.executablePath() : "";
  if (detected && existsSync(detected)) return detected;
  return discoverPlaywrightChromiumPath() || discoverLocalChromiumPath() || detected;
}

// Playwright expects proxy credentials as separate fields. Passing a URL with
// embedded credentials as `server` makes Chromium report
// ERR_INVALID_AUTH_CREDENTIALS for authenticated proxy endpoints.
export function parseBrowserProxy(value = "") {
  const raw = String(value || "").trim();
  if (!raw) return undefined;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
    const server = `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ""}`;
    return {
      server,
      ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
      ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    };
  } catch {
    return { server: raw };
  }
}

function normalizePlaywrightProxy(proxy) {
  if (!proxy) return undefined;
  if (typeof proxy === "string") return parseBrowserProxy(proxy);
  const parsed = parseBrowserProxy(proxy.server || "");
  return {
    ...(parsed || {}),
    ...proxy,
    ...(parsed ? { server: parsed.server } : {}),
  };
}

function truthy(value = "") {
  return ["1", "true", "yes", "on", "cloak"].includes(String(value || "").trim().toLowerCase());
}

const DEFAULT_BROWSER_ARGS = [
  "--disable-crashpad",
  "--disable-crash-reporter",
  "--disable-breakpad",
  "--crash-dumps-dir=/tmp/signmate-chrome-crashes",
];

function mergeBrowserArgs(args = []) {
  const merged = [];
  for (const arg of [...DEFAULT_BROWSER_ARGS, ...(Array.isArray(args) ? args : [])]) {
    if (arg && !merged.includes(arg)) merged.push(arg);
  }
  return merged;
}

export function buildPlaywrightLaunchOptions(launchOptions = {}) {
  return {
    ...launchOptions,
    ...(launchOptions.proxy ? { proxy: normalizePlaywrightProxy(launchOptions.proxy) } : {}),
    args: mergeBrowserArgs(launchOptions.args),
  };
}

export function browserEngine() {
  return String(process.env.SIGNMATE_BROWSER_ENGINE || "playwright").trim().toLowerCase();
}

export function shouldUseCloakBrowser(siteConfig = {}) {
  const siteEngine = String(siteConfig.browser_engine || siteConfig.browserEngine || "").trim().toLowerCase();
  if (siteEngine) return siteEngine === "cloak" || siteEngine === "cloakbrowser";
  return browserEngine() === "cloak" || truthy(process.env.SIGNMATE_CLOAK_ENABLED);
}

export function buildCloakLaunchOptions({ headless = true, proxy, args = [], timeout, siteConfig = {} } = {}) {
  const mergedArgs = mergeBrowserArgs(args);
  if (process.env.SIGNMATE_CLOAK_ARGS) mergedArgs.push(...process.env.SIGNMATE_CLOAK_ARGS.split(/\s+/).filter(Boolean));
  const options = {
    headless: String(process.env.SIGNMATE_CLOAK_HEADLESS || "").trim() === "false" ? false : headless,
    humanize: truthy(process.env.SIGNMATE_CLOAK_HUMANIZE ?? siteConfig.cloak_humanize),
    geoip: truthy(process.env.SIGNMATE_CLOAK_GEOIP ?? siteConfig.cloak_geoip),
    args: mergedArgs,
  };
  // CloakBrowser accepts Playwright's proxy object. Flattening it to `server`
  // silently discards HTTP proxy credentials after parseBrowserProxy splits them.
  if (proxy) options.proxy = normalizePlaywrightProxy(proxy);
  if (timeout) options.timeout = timeout;
  if (process.env.SIGNMATE_CLOAK_LOCALE || siteConfig.cloak_locale) options.locale = process.env.SIGNMATE_CLOAK_LOCALE || siteConfig.cloak_locale;
  if (process.env.SIGNMATE_CLOAK_TIMEZONE || siteConfig.cloak_timezone) options.timezone = process.env.SIGNMATE_CLOAK_TIMEZONE || siteConfig.cloak_timezone;
  return options;
}

export async function launchBrowser({ chromium, siteConfig = {}, launchOptions = {} } = {}) {
  if (shouldUseCloakBrowser(siteConfig)) {
    const cloak = await import("cloakbrowser");
    return cloak.launch(buildCloakLaunchOptions({ ...launchOptions, siteConfig }));
  }
  return chromium.launch(buildPlaywrightLaunchOptions(launchOptions));
}
