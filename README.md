<p align="center">
  <img src="src/web/logo.png" alt="SignMate Logo" width="120" height="120">
</p>

# SignMate （签伴）

基于 Node.js 的 Docker 化多论坛自动签到系统，插件式 Driver 架构，支持不同签到方式的论坛扩展。

## 免责声明

SignMate 仅作为开源的自托管自动化工具，供学习、研究及合法的个人使用。使用者在部署和运行前，必须自行确认目标站点的服务条款、自动化政策及适用法律法规，并确保对所使用的账号、Cookie、Token、2FA Secret、代理和通知配置拥有合法授权。严禁将本项目用于未授权访问、绕过验证码或风控、规避站点限制、批量骚扰请求、账号共享或其他违反站点规则及法律法规的行为；遇到验证码、人机验证或访问限制时，应按站点要求人工处理，不得尝试绕过。

项目不保证第三方站点始终可访问、登录态持续有效、签到必然成功或任何特定功能持续可用。因使用本项目导致的账号限制、封禁、数据丢失、凭据泄露、服务中断或其他直接、间接损失，由部署者和使用者自行承担；项目维护者不对目标站点的行为、内容、政策变更或服务可用性负责。请勿将包含真实凭据、Cookie、Token 或日志的配置文件提交到公开仓库，并在不确定目标站点是否允许自动化时停止使用并向站点运营方确认。

## 快速开始

### 方式 A：直接使用 GHCR Docker 镜像（推荐）

镜像地址：

```text
ghcr.io/hughryu/signmate:latest   # 最新稳定版（随 v* 正式版本标签更新）
ghcr.io/hughryu/signmate:edge     # main 分支最新构建，包含尚未发版的新功能/修复
ghcr.io/hughryu/signmate:v0.1.44  # 固定正式版本
```

创建目录与配置文件：

```bash
mkdir -p /opt/docker/signmate/{config,data,logs}
cd /opt/docker/signmate

ADMIN_PASSWORD="$(openssl rand -base64 24)"
cat > .env <<EOF
TZ=Asia/Shanghai
LOG_LEVEL=info
RUN_ON_START=false
HTTP_TIMEOUT=30000
SIGNMATE_AUTH_USERNAME=admin
SIGNMATE_AUTH_PASSWORD=${ADMIN_PASSWORD}
SIGNMATE_AUTH_DISABLED=false
# 仅当对外通过 HTTPS 反向代理访问时取消下一行注释
# SIGNMATE_COOKIE_SECURE=true
EOF
echo "SignMate 初始管理员密码：${ADMIN_PASSWORD}"

```

创建 `docker-compose.yml`：

```yaml
services:
  signmate:
    image: ghcr.io/hughryu/signmate:latest
    container_name: signmate
    restart: unless-stopped
    ports:
      - "9999:6668"
    env_file:
      - .env
    environment:
      - TZ=Asia/Shanghai
      - WEB_PORT=6668
      - SIGNMATE_AUTH_USERNAME=${SIGNMATE_AUTH_USERNAME:-admin}
      - SIGNMATE_AUTH_PASSWORD=${SIGNMATE_AUTH_PASSWORD:-}
      - SIGNMATE_AUTH_DISABLED=${SIGNMATE_AUTH_DISABLED:-false}
    volumes:
      - ./config:/app/config
      - ./data:/app/data
      - ./logs:/app/logs
```

启动：

```bash
docker compose pull
docker compose up -d
docker compose logs -f
```

#### Linux 宿主机代理

若 SignMate 必须访问同一台 Linux 宿主机上、仅绑定在宿主机网卡的代理端口，可启用仓库提供的 host-network 覆盖文件：

```bash
docker compose -f docker-compose.yml -f docker-compose.host-network.yml up -d --build
```

该模式会让 SignMate 直接使用宿主机网络，并让 Web 面板继续监听 `9999`。仅应在可信的 Linux 自托管环境启用；不要同时保留其他服务占用 `9999`。

首次启动如果还没有 `config/sites.yaml`，面板会以空站点列表正常打开；后续在网页里手动添加站点、维护 Cookie、代理和通知配置即可。默认 `RUN_ON_START=false`，避免全新部署尚未维护 Cookie 时自动执行签到。请保存上面输出的初始管理员密码，不要使用示例固定密码公开部署。

更新稳定版：

```bash
cd /opt/docker/signmate
docker compose pull
docker compose up -d
```

如果需要立即体验 main 分支最新构建，可将 compose 镜像 tag 改为 `ghcr.io/hughryu/signmate:edge`。

> 如果 GHCR 包被设为私有，需要先执行 `docker login ghcr.io`。公开包无需登录即可拉取。

### 方式 B：从源码构建部署

```bash
git clone https://github.com/HughRyu/SignMate.git /opt/docker/signmate
cd /opt/docker/signmate

# 配置环境变量
cp .env.example .env
vim .env        # 填入 Telegram Bot Token（可选）

# 构建并启动
docker compose up -d --build

# 查看日志
docker compose logs -f
```

### 2. 在 Web 面板添加站点

浏览器打开 SignMate 面板，登录后在“站点配置”中从已适配列表添加站点，并在面板内维护 Cookie / 2FA / 代理等信息。

### 3. 配置 Telegram 通知（可选）

1. 在 Telegram 中 @BotFather 创建 Bot，获取 Token
2. @userinfobot 获取你的 Chat ID
3. 填入 `.env`:

```
TELEGRAM_BOT_TOKEN=123456:ABC-DEF...
TELEGRAM_CHAT_ID=123456789
```


## 支持站点

SignMate 内置以下站点 Driver / 站点模板。站点凭据请在 Web 面板中维护，公开镜像不包含任何 Cookie、Token 或账号信息。

### 论坛 / 社区

| 站点 | Key | Driver | 类型 | 方式 |
|------|-----|--------|------|------|
| 威锋论坛 | `feng-com` | `feng` | 签到 | API |
| NodeSeek | `nodeseek` | `nodeseek` | 签到 | API-first（浏览器兜底） |
| V2EX | `v2ex` | `v2ex` | 签到 | API-first（浏览器兜底） |
| 奶昔论坛 | `naixi` | `naixi` | 签到 | API-first（浏览器兜底） |
| 吾爱破解 | `pojie52` | `pojie52` | 签到 | API-first（浏览器兜底） |
| NodeLoc | `nodeloc` | `nodeloc` | 签到 | API-first（浏览器兜底） |
| PCEVA | `pceva` | `pceva` | 签到 | API-first（浏览器兜底） |
| Chiphell | `chiphell-com` | `chiphell` | 保活 | API-first（浏览器兜底） |
| 恩山无线论坛 | `right` | `right` | 签到 | API-first（浏览器兜底） |
| 卡饭论坛 | `kafan` | `kafan` | 签到 | API-first（浏览器兜底） |
| 阡陌居 | `qianmoju` | `qianmoju` | 签到 | API-first（浏览器兜底） |
| PCBeta | `pcbeta` | `pcbeta` | 签到 | API |
| LINUX SB | `linux-sb` | `forum-visit` | 签到 | HTTP 每日签到页 |
| 烧饼论坛 | `sb-sb` | `sb-signin` | 签到 | API-first（浏览器兜底） |
| 百度贴吧 | `baidu-tieba` | `tieba` | 签到 | API |

### PT / NexusPHP

以下站点使用通用 `nexusphp` Driver，并按站点配置区分“签到”或“保活”。

| 站点 | Key | 类型 | 方式 |
|------|-----|------|------|
| Audiences | `audiences-me` | 保活 | API-first（浏览器兜底） |
| M-Team | `mteam` | 保活 | API Token（存取令牌） |
| BTSCHOOL | `pt-btschool-club` | 保活 | API-first（浏览器兜底） |
| CarPT | `carpt-net` | 签到 | API-first（浏览器兜底） |
| FARMM / 0ff | `pt-0ff-cc` | 签到 | API-first（浏览器兜底） |
| HHanClub | `hhanclub-net` | 签到 | API-first（浏览器兜底） |
| HDDolby | `hddolby-com` | 签到 | API-first（浏览器兜底） |
| HDFans | `hdfans-org` | 签到 | API-first（浏览器兜底） |
| HDHome | `hdhome-org` | 签到 | API-first（浏览器兜底） |
| HDSky | `hdsky-me` | 签到 | HTTP（共享 GD Giant 图片验证码） |
| OpenCD | `open-cd` | 签到 | HTTP（共享 GD Giant 图片验证码） |
| OurBits | `ourbits-club` | 签到 | HTTP 状态确认；未签到时由浏览器处理 Turnstile |
| Piggo | `piggo-me` | 保活 | API-first（浏览器兜底） |
| PTTime | `pttime-org` | 签到 | HTTP（签到页二次确认） |
| PterClub | `pterclub-net` | 签到 | API-first（浏览器兜底） |

## 添加新论坛

### 简单方式：使用模板

1. 复制 `src/drivers/template.js` 为 `src/drivers/<forum>.js`
2. 实现 `signIn()` 方法
3. 在内置站点模板或 Web 面板配置中补充站点信息
4. 在 `src/index.js` 中注册 Driver:

```js
import ForumDriver from "./drivers/<forum>.js";
registerDriver("<forum>", ForumDriver);
```

### 支持的签到模式

| 模式 | 适用场景 | 依赖 |
|------|----------|------|
| API POST + Cookie | REST API 直接签到 | 内置 fetch |
| API POST + Token | 带 Bearer JWT 的接口 | 内置 fetch |
| 表单提交 | 传统 PHP 论坛 | cheerio（需安装） |
| 无头浏览器 | 需要渲染 JS 的页面 | playwright（可选） |

## 项目结构

```
├── Dockerfile
├── docker-compose.yml
├── .env.example         # 环境变量模板
├── config/
│   └── sites.yaml        # Web 面板维护的站点配置（敏感信息不提交）
├── src/
│   ├── index.js          # 入口：加载配置、注册任务
│   ├── scheduler.js      # Cron 调度器
│   ├── runner.js         # 签到执行引擎
│   ├── notify.js         # 通知系统
│   └── drivers/
│       ├── base.js       # Driver 抽象基类
│       ├── nodeseek.js   # NodeSeek 签到
│       └── template.js   # 新 Driver 模板
└── data/                 # 运行时数据
```

## 日志

日志自动按日期分文件，位于 `logs/` 目录：

```
logs/signmate-2026-05-19.log
```

## 维护命令

```bash
# 查看实时日志
docker compose logs -f

# 重启容器
docker compose restart

# 更新源码后重新构建
docker compose up -d --build

# 手动执行一次签到（测试配置）
docker compose exec signmate node src/index.js
```

### LINUX SB / 烧饼论坛签到

添加 `linux-sb`、`sb-sb` 后，分别维护对应域名的登录 Cookie，再启用调度。LINUX SB 在首页确认登录态后访问每日签到页，由站点自动完成签到；只有页面明确显示今日已完成才报告成功，并记录连续与累计签到天数。烧饼论坛使用其真实签到流程。两个驱动都不执行发帖或回帖；公开页面、登录页、无法确认登录态、没有完成证据的页面和安全验证页均不会报告签到成功；安全验证需在相同代理出口人工处理。

若 LINUX SB 或烧饼论坛直连失败，或返回的不是正常论坛首页，请在站点设置中启用可用代理后重试。CookieCloud 同步成功不代表直连网络可用。

## 生产运维

生产建议固定镜像 digest，使用带自动备份和失败恢复的部署脚本。参见 [运维手册](docs/operations-runbook.md)。`npm test` 为离线测试，真实站点冒烟需要显式执行。

### 卡片展示信息

点击任意站点卡片的信息区域，打开「执行过程」，在「卡片展示项目」中勾选展示信息并保存：签到站点最多两项、保活站点最多四项。签到站点两项横向居中排列，数值使用图标加完整数字、等级显示 Lv 数字、用户组直接显示名称，并保留签到栏，与保活卡片的摘要区域同高。未选信息仍可在执行详情查看；展示选择按站点保存至服务端，刷新或换设备后保留。用户名、邮箱和用户 ID 等个人信息默认不展示，凭据字段不提供展示选项。暂无运行数据的站点需先执行一次，才会出现可选信息。

自动故障保护：同一凭据连续三次明确登录失效后暂停；更新凭据恢复。自动/批量任务每日最多三次。连续三天、每天三轮直连和健康代理均不可达才自动禁用，HTTP 错误或代理故障不计离线。详见 [运维说明](docs/operations-runbook.md)。
