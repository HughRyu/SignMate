import test from "node:test";
import assert from "node:assert/strict";
import ForumVisitDriver, { classifyForumPage, parseLinuxCheckinPage } from "../src/drivers/forum-visit.js";
import sites from "../src/builtin-sites.js";

test("LINUX SB requires logged-in identity plus account navigation without login links", () => {
  const html = '<div data-home-keyword-filter-user-id="42"></div><a href="/profile">设置</a><a href="/direct_messages">私信</a>';
  assert.equal(classifyForumPage(html, 'https://linux.sb/'), 'authenticated');
  assert.equal(classifyForumPage(html, 'https://sb.sb/'), 'unknown');
  assert.equal(classifyForumPage(html.replace('"42"', '"0"'), 'https://linux.sb/'), 'unknown');
  assert.equal(classifyForumPage(html.replace('/profile', '/topic/42'), 'https://linux.sb/'), 'unknown');
  assert.equal(classifyForumPage(html + '<a href="/login">登录</a>', 'https://linux.sb/'), 'logged_out');
  assert.equal(classifyForumPage('<script>' + html + '</script>', 'https://linux.sb/'), 'unknown');
  assert.equal(classifyForumPage('<title>Just a moment...</title>' + html, 'https://linux.sb/'), 'challenge');
  // Cloudflare also injects background detection into normal authenticated pages.
  assert.equal(classifyForumPage(html + '<script src="/cdn-cgi/challenge-platform/h/b/scripts/jsd/main.js"></script>', 'https://linux.sb/'), 'authenticated');
  assert.equal(classifyForumPage(html + '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>', 'https://linux.sb/'), 'challenge');
  assert.equal(classifyForumPage(html + '<script>window._cf_chl_opt = {};</script>', 'https://linux.sb/'), 'challenge');
});

test("forum authentication requires account evidence and both forum sites are sign-in capable", () => {
  for (const key of ["linux-sb", "sb-sb"]) {
    const site = sites[key];
    assert.equal(site.kind, "signin");
    assert.notEqual(site.enforced_kind, "visit");
    const url = site.base_url;
    assert.equal(classifyForumPage('<a href="/logout/">退出</a>', url), "authenticated");
    assert.equal(classifyForumPage('<form action="/user/logout"></form>', url), "authenticated");
    assert.equal(classifyForumPage('<a href="/login/">登录</a>', url), "logged_out");
    assert.equal(classifyForumPage('<p>公开内容</p>', url), "unknown");
    assert.equal(classifyForumPage('<a href="https://evil.example/logout">退出</a>', url), "unknown");
    assert.equal(classifyForumPage('<script>const s = `<a href="/logout">退出</a>`</script>', url), "unknown");
    assert.equal(classifyForumPage('<title>Just a moment...</title><a href="/logout">退出</a>', url), "challenge");
  }
});

test("missing credentials never visits the site", async () => {
  const d = new ForumVisitDriver({ ...sites['linux-sb'], key: 'linux-sb' }, {});
  d.fetchPage = () => assert.fail("missing Cookie must not make a request");
  assert.equal((await d.signIn()).success, false);
});

test("public HTTP 200, errors, challenges and redirects cannot produce false success", async () => {
  for (const response of [
    new Response('<a href="/login">登录</a>'), new Response('public page'),
    new Response('<title>安全验证</title>'), new Response('<a href="/logout">退出</a>', { status: 503 }),
    new Response('', { status: 302, headers: { location: 'https://evil.example/' } }),
    new Response('', { status: 302, headers: { location: '/login/' } }),
  ]) {
    const d = new ForumVisitDriver({ ...sites['sb-sb'], key: 'sb-sb' }, { 'sb-sb': { cookie: 'session=test' } });
    let calls = 0;
    d.fetchPage = async () => { calls++; return response; };
    assert.equal((await d.signIn()).success, false);
    assert.equal(calls, 1);
  }
});

test("authenticated page yields keepalive success after a same-origin redirect", async () => {
  const d = new ForumVisitDriver({ ...sites['linux-sb'], key: 'linux-sb', kind: 'visit' }, { 'linux-sb': { cookie: 'session=test' } });
  const urls = [];
  d.fetchPage = async url => {
    urls.push(url);
    return urls.length === 1 ? new Response('', { status: 302, headers: { location: '/home' } }) : new Response('<a href="/logout">退出</a>');
  };
  assert.equal((await d.signIn()).success, true);
  assert.deepEqual(urls, ['https://linux.sb/', 'https://linux.sb/home']);
});

test("LINUX SB check-in parser requires visible completion evidence and reads day counters", () => {
  const completed = `<main class="daily-checkin-page-panel"><h1>每日签到</h1>
    <div class="daily-checkin-done">今天已签到</div>
    <div><strong>67</strong> 连续天数</div><div><strong>87</strong> 累计签到</div></main>`;
  assert.deepEqual(parseLinuxCheckinPage(completed), { confirmed: true, streakDays: 67, totalDays: 87 });
  assert.equal(parseLinuxCheckinPage(`<div class="daily-checkin-done"><span>今天</span><span>已签到</span></div>`).confirmed, true);
  assert.equal(parseLinuxCheckinPage(`<main class="daily-checkin-page-panel"><button>立即签到</button>
    <script>const copy = "今天已签到 已帮您完成自动签到";</script></main>`).confirmed, false);
  assert.equal(parseLinuxCheckinPage(`<main class="daily-checkin-page-panel"><p>今天签到</p><button>开始</button></main>`).confirmed, false);
  assert.equal(parseLinuxCheckinPage(`<div class="daily-checkin-done">等待签到</div>`).confirmed, false);
});

const LINUX_HOME = `<div data-home-keyword-filter-user-id="42"></div><a href="/logout">退出</a>
  <aside><div class="sidebar-card user-card"><a class="user-name" href="/user/42">Demo</a>
  <div class="user-rank">积分 1,234</div><a href="/community_wallet">我的烧饼</a></div></aside>`;
const LINUX_DAILY = `<main class="daily-checkin-page-panel"><h1>每日签到</h1>
  <div class="daily-checkin-done">今天已签到</div>
  <div><strong>67</strong> 连续天数</div><div><strong>87</strong> 累计签到</div></main>`;

test("LINUX SB sign-in visits the daily page after authentication and preserves account metrics", async () => {
  const d = new ForumVisitDriver(
    { ...sites['linux-sb'], key: 'linux-sb' },
    { 'linux-sb': { cookie: 'fixture=only' } }
  );
  const urls = [];
  d.fetchPage = async url => {
    urls.push(url);
    if (url === "https://linux.sb/") return new Response(LINUX_HOME);
    if (url === "https://linux.sb/community_wallet") return new Response(
      '<a href="/logout">退出</a><aside><div class="sidebar-card user-card"><a class="user-name" href="/user/42">Demo</a></div></aside><div class="community-wallet-balance">可用余额<strong>🧇12.5</strong></div>'
    );
    if (url === "https://linux.sb/daily_checkin") return new Response(LINUX_DAILY);
    assert.fail(`unexpected URL: ${url}`);
  };
  const result = await d.signIn();
  assert.equal(result.success, true);
  assert.equal(result.details.username, "Demo");
  assert.equal(result.details.totalPoints, 1234);
  assert.equal(result.details.totalCoins, 12.5);
  assert.equal(result.details.streakDays, 67);
  assert.equal(result.details.totalDays, 87);
  assert.equal(result.details.checkinAction, "api_signed");
  assert.equal(result.details.clickedSignIn, true);
  assert.match(result.message, /连续签到 67 天/);
  assert.deepEqual(urls, [
    "https://linux.sb/",
    "https://linux.sb/community_wallet",
    "https://linux.sb/daily_checkin",
  ]);
});

test("LINUX SB sign-in never reports a manual or unknown check-in page as success", async () => {
  const d = new ForumVisitDriver(
    { ...sites['linux-sb'], key: 'linux-sb' },
    { 'linux-sb': { cookie: 'fixture=only' } }
  );
  let calls = 0;
  d.fetchPage = async () => new Response(++calls === 1
    ? '<a href="/logout">退出</a>'
    : '<main class="daily-checkin-page-panel"><h1>每日签到</h1><button>立即签到</button></main>');
  const result = await d.signIn();
  assert.equal(result.success, false);
  assert.equal(result.details.checkinAction, "api_unconfirmed");
  assert.equal(result.details.clickedSignIn, false);
  assert.match(result.message, /未确认/);
});

test("LINUX SB session verification stops after the authenticated homepage", async () => {
  const d = new ForumVisitDriver(
    { ...sites['linux-sb'], key: 'linux-sb', verify_only: true },
    { 'linux-sb': { cookie: 'fixture=only' } }
  );
  const urls = [];
  d.fetchPage = async url => {
    urls.push(url);
    return new Response('<a href="/logout">退出</a>');
  };
  const result = await d.signIn();
  assert.equal(result.success, true);
  assert.equal(result.details.checkinAction, "api_verified");
  assert.match(result.message, /未执行签到/);
  assert.deepEqual(urls, ["https://linux.sb/"]);
});
