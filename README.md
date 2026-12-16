<div align="center">

# ⚡ SubForge

**轻量级自托管 Mihomo (Clash Meta) 订阅聚合、规则全量内联、链式代理与多端分发中枢**

[![Build & Publish Docker Image](https://github.com/x1BF52/SubForge/actions/workflows/docker.yml/badge.svg)](https://github.com/x1BF52/SubForge/actions/workflows/docker.yml)
[![Node.js](https://img.shields.io/badge/Node.js-24%2B-339933?logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![Vue 3](https://img.shields.io/badge/Vue-3%20%2B%20Tailwind%204-4FC08D?logo=vuedotjs&logoColor=white)](https://vuejs.org/)
[![SQLite](https://img.shields.io/badge/Database-node%3Asqlite-003B57?logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)
[![Docker](https://img.shields.io/badge/GHCR-amd64%20%7C%20arm64-2496ED?logo=docker&logoColor=white)](https://github.com/x1BF52/SubForge/pkgs/container/subforge)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

[核心特性](#-核心特性) · [架构流程](#-工作流与架构) · [快速部署](#-快速部署) · [多端最佳实践](#-多端最佳实践手机--路由器共存) · [环境变量](#-环境变量) · [本地开发](#-本地开发与测试)

</div>

---

> 专为个人 **多机场 + 自建落地机 + 多终端（手机 / 电脑 / 软硬路由）** 场景打造：
> 提取并清洗各家机场节点，彻底剥离上游杂乱规则，由服务端拉取并缓存远程规则集，按你自己的策略组、链式代理与规则流水线合成为一份 **零外部依赖、离线秒开、自带 Gzip 与 ETag 缓存** 的 Mihomo 配置。

---

## ✨ 为什么选择 SubForge？

| 痛点 | SubForge 的解法 |
| --- | --- |
| 🐌 客户端每次启动拉取几十个远程 `rule-providers` 慢如蜗牛甚至超时 | **服务端全量缓存 + 规则内联**：直接输出完整单 YAML，彻底剥离 `rule-providers`，断网也能秒开 |
| 💸 某家机场到期或流量耗尽，节点还赖在列表里疯狂超时 | **到期/耗尽自动剔除**：自动解析 `Subscription-Userinfo`，到点自动移出节点与流量统计，续费同步后自动恢复 |
| 🔗 链式代理（`dialer-proxy`）手写 YAML 容易写错或循环引用导致内核报错 | **可视化链式工作室 + DFS 自动防环**：一键克隆落地节点，支持前置指向策略组自动故障转移，自动检测并打断环路 |
| 📱 手机、电脑、路由器需要不同配置（重广告 / 精简规则 / 不同 Fake-IP） | **多方案差异化输出 + 独立 Token 分发中心**：同一套节点规则库产出多份方案，Token 可随时**热切换绑定方案**，客户端免换链接 |
| 🪶 小内存 VPS（512MB~1GB）跑不动重型面板 | **极致轻量**：基于 Node.js 24 原生 `node:sqlite`（零 C++ 依赖）、Gzip 内存缓存与按需懒加载前端，容器常驻内存仅 **~70 MB** |

---

## 🧭 工作流与架构

```mermaid
flowchart LR
    subgraph Sources["上游数据源"]
        A1["✈️ 多机场订阅<br/>Clash YAML / Base64 / URI"]
        A2["🖥️ 自建落地节点<br/>VLESS / HY2 / SS / WG ..."]
        A3["📜 远程规则集 & .ini 模板<br/>YAML / Domain / IPCIDR / List"]
    end

    subgraph Engine["SubForge 核心引擎 (Node 24 + node:sqlite)"]
        B1["清洗与监控<br/>正则过滤 / 重命名 / 到期自动剔除"]
        B2["链式代理 & 三层排序<br/>dialer-proxy 克隆 / DFS 防环"]
        B3["交错规则流水线<br/>自定义规则 + 规则集展开去重 + 模拟器"]
        B4["内存 Gzip + ETag 缓存<br/>随配置版本与到期时间自动失效"]
    end

    subgraph Outputs["多方案 & 独立 Token 分发"]
        C1["📱 主力配置 (手机 / 电脑)<br/>完整规则 + 链式代理 + 独立 Token"]
        C2["🌐 路由器专用 (OpenWrt / Mihomo)<br/>精简规则 + 错开 Fake-IP 段"]
        C3["📦 轻量分享版 / Base64 纯节点<br/>可隐藏流量头与自建节点"]
    end

    A1 --> B1 --> B2
    A2 --> B2
    A3 --> B3
    B2 --> B4
    B3 --> B4
    B4 --> C1
    B4 --> C2
    B4 --> C3
```

---

## 🚀 核心特性

### 1. 多机场订阅聚合与智能容错
- **全格式识别**：自动识别 Clash YAML、Base64 通用订阅与明文分享链接，内置严格端口与节点合法性校验。
- **独立机场选项卡**：可为每家机场一键开启独立策略组（支持 `select` / `url-test` / `fallback` / `load-balance`），自动挂载至主选择组。
- **精细清洗流水线**：来源前缀、包含/排除正则（预置流量/到期/官网占位符过滤）、批量正则重命名、`udp` / `skip-cert-verify` 统一覆写。
- **流量监控 & 到期自动剔除**：自动聚合 `Subscription-Userinfo`，支持到期或流量耗尽时自动剔除节点与流量统计；上游拉取失败自动回退本地缓存，绝不拖垮整份订阅。
- **独立抓取网络**：每个机场与规则集可单独指定 `User-Agent`、抓取代理（HTTP/HTTPS/SOCKS5）与 GitHub 镜像加速前缀，内置 Anycast 多 IP 自动轮换重试。

### 2. 自建节点与可视化链式代理 (`dialer-proxy`)
- **10+ 协议原生解析**：支持 `vless`（含 Reality/Vision）、`vmess`、`ss`（SIP002 / Legacy / 插件）、`trojan`、`hysteria2` / `hy2`、`tuic`、`anytls`、`wireguard`、`socks5`、`http` 批量导入，并支持单节点 YAML 自由编辑。
- **无痛链式代理**：选择任意落地节点（自建或机场）+ 前置中转（单节点或策略组），自动克隆为独立链式节点，原落地节点保持直连互不干扰；内置全图 DFS 环路检测，彻底杜绝 Mihomo 启动报循环引用错。

### 3. 规则全量内联、逻辑规则与图形化模拟器
- **服务端规则集缓存 & 精选商店**：内置分类规则商店（去广告、AI 服务、流媒体、开发、国内直连），定时同步至 SQLite，支持 `.mrs` 自动转同目录 `.yaml` 文本全量内联。
- **完整支持 Mihomo 逻辑规则**：原生解析与校验 `AND` / `OR` / `NOT` 复合规则（如精确匹配 TCP 非标端口或排除国内 IP 的 QUIC 规则），完整保留正则逗号量词。
- **统一交错流水线 & 命中模拟器**：自定义规则与远程规则集共享统一 `flow_order` 自由交错排序，直观标记被上层覆盖/去重的规则；输入任意域名、URL 或 IP 即可模拟真实短路匹配路径。
- **Subconverter `.ini` 一键迁移**：直接导入现有 `Custom_Clash.ini` 模板，自动解析 `custom_proxy_group=` 与 `ruleset=` 并严格保留原始交错顺序。

### 4. 三层稳定排序、多方案与独立 Token 分发中心
- **三层节点排序**：`来源优先级` → `地区/自然数字序/保持原序` → `节点级可视化拖拽、置顶与排除`；支持自定义关键词选项卡（如 `家宽, 住宅, ISP`、`IEPL, 专线`）。
- **多方案差异化输出**：按方案独立勾选机场、策略组、规则集、节点包含/排除正则、独立基础 YAML 模板、是否隐藏流量头或 Emoji。
- **独立 Token 管理中心**：一个方案可签发多把带备注的独立 Token（高熵随机或自定义），支持**热切换绑定方案**（客户端免换链接）、独立有效期、单把启停/轮换/吊销及拉取次数与来源 IP/UA 审计；同时支持 `/sub/<token>/<slug>.yaml` 与 `/sub?token=<token>`（加 `&format=base64` 导出纯节点）。

### 5. 轻量、安全与移动优先体验
- **安全加固**：管理员密码异步 `scrypt` 哈希、`HttpOnly` Session Cookie、登录防爆破限流、CSRF 校验、SSRF 防护（拦截私网/回环/元数据地址与 DNS 重绑定）。
- **极致性能**：响应自动 Gzip 压缩、SHA-1 ETag / `304 Not Modified`、RFC5987 中文文件名与 `profile-title` 下发；前端 Vue 3 全视图懒加载，首屏仅 **~52 KB gzip**，深度适配手机端底部导航与抽屉弹窗。
- **原生 HTTPS 与热重载**：无需前置反代即可直接挂证书开启 HTTPS，支持证书更新自动热重载（与 `SIGHUP`）。

---

## 🛠️ 快速部署

### 方式 A：Docker Compose 一键运行（推荐，GHCR 预构建镜像）

> 支持 `linux/amd64` 与 `linux/arm64`，低内存 VPS 友好。

```bash
mkdir -p subforge && cd subforge
curl -fsSLO https://raw.githubusercontent.com/x1BF52/SubForge/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/x1BF52/SubForge/main/.env.example
cp .env.example .env

# 启动服务
docker compose up -d

# 若未在 .env 预设 ADMIN_PASSWORD，查看首次启动生成的一次性 Setup Token：
docker compose logs subforge | grep -i "Setup Token"
```

访问 `http://<你的服务器IP>:8787`，填入 `Setup Token` 设置管理员密码即可开始使用。

### 方式 B：本地构建（支持国内加速源）

```bash
git clone https://github.com/x1BF52/SubForge.git
cd SubForge
cp .env.example .env

# 可选：国内机器在 .env 中设置镜像加速
# NPM_REGISTRY=https://registry.npmmirror.com
# NODE_IMAGE=docker.m.daocloud.io/library/node:24-alpine

docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

### 原生 HTTPS / 反向代理 / Cloudflare Tunnel

<details>
<summary><b>展开查看 HTTPS 与反代配置说明</b></summary>

- **一键自签证书（无域名直开 HTTPS）**：
  ```bash
  sh scripts/gen-self-signed-cert.sh ./certs 你的服务器IP
  ```
  在 `.env` 设置 `TLS_CERT_FILE=/app/certs/fullchain.pem` 与 `TLS_KEY_FILE=/app/certs/privkey.pem`，取消 `docker-compose.yml` 中 `./certs:/app/certs:ro` 挂载注释并重启容器即可。
- **Nginx / Caddy / Cloudflare Tunnel 反代**：
  - 建议 `docker-compose.yml` 仅绑定 `127.0.0.1:8787:8787`；
  - 在 `.env` 中设置 `TRUST_PROXY=true` 与 `COOKIE_SECURE=true`。
- **Cloudflare Access 零信任认证**：
  - 在 `.env` 中设置 `DISABLE_AUTH=true` 关闭内置登录，后台交由 Cloudflare Access 保护，`/sub/*` 路径配置 Bypass 供客户端凭独立 Token 拉取。
- **持久化目录权限**：
  - 默认使用命名卷 `subforge-data:/app/data`（自动归属非 root 用户 `node` / UID 1000）；若改挂宿主机目录，请先执行 `mkdir -p data && chown 1000:1000 data`。

</details>

---

## 🌐 多端最佳实践（手机 + 路由器共存）

利用 SubForge 的**多方案独立基础模板**功能，可以轻松做到手机/电脑与家中路由器（OpenWrt / Mihomo）无缝共存不撞车：

1. **主力配置（手机 / 电脑）**：
   - 使用默认 `fake-ip-range: 198.18.0.1/16`，`dns.listen: 127.0.0.1:1053`；
   - 保留完整规则（含可选重型去广告组，默认 `PASS` 随时按需切 `REJECT`），按需开启 `ipv6: true`。
2. **路由器专用方案（硬路由 / 软路由）**：
   - 取消勾选十万级重型广告规则集与冗余 `cn` CIDR（交由路由器本地 `GEOIP,cn`），规则体积立减 95%+；
   - 独立基础模板将 `fake-ip-range` 错开为 **`198.19.128.1/17`**，开启 `allow-lan: true`、`find-process-mode: off`、`log-level: warning`；
   - 手机临时开启本机分应用代理时，两层 Fake-IP 互不冲突，彻底告别双层套娃。

---

## ⚙️ 环境变量

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 服务监听端口 |
| `DATA_DIR` | `./data` | SQLite 数据目录（Docker 内默认 `/app/data`） |
| `ADMIN_PASSWORD` | 空 | 管理员初始密码；留空时启动打印一次性 `Setup Token` 供网页初始化 |
| `SETUP_TOKEN` | 随机生成 | 可选，手动指定首次初始化口令（初始化完成后自动失效，建议清空） |
| `TLS_CERT_FILE` | 空 | 原生 HTTPS 证书路径（与 `TLS_KEY_FILE` 同时配置即启用 HTTPS） |
| `TLS_KEY_FILE` | 空 | 原生 HTTPS 私钥路径（支持自动检测与 `SIGHUP` 热重载） |
| `DEFAULT_GITHUB_MIRROR` | 空 | 全局默认 GitHub 镜像加速前缀（支持 `https://ghfast.top/` 及 `/gh/` 网关格式） |
| `DEFAULT_FETCH_PROXY` | 空 | 全局默认抓取代理（支持 `http://` / `https://` / `socks5://`） |
| `TRUST_PROXY` | `false` | 位于 Nginx / Caddy / Cloudflare Tunnel 后时设为 `true` |
| `COOKIE_SECURE` | `false` | 通过 HTTPS 反代访问时设为 `true`（原生 TLS 模式自动开启） |
| `DISABLE_AUTH` | `false` | 设为 `true` 关闭内置登录（仅限内网或前置 Cloudflare Access / Authelia 时使用） |
| `ALLOW_PRIVATE_FETCH` | `false` | 默认关闭（启用 SSRF 防护，禁止抓取内网/回环/云元数据地址） |

---

## 💻 本地开发与测试

环境要求：**Node.js >= 24**（使用内置 `node:sqlite`，无需编译原生模块）。

```bash
# 安装前后端依赖
npm run install:all

# 开发模式（分别启动后端热重载与 Vite 前端）
npm run dev:server
npm run dev:web

# 生产构建（TypeScript + Vite）
npm run build

# 运行单元测试与集成测试
npm test

# 启动生产服务
npm start
```

### 项目结构

```text
SubForge/
├── Dockerfile                 # 多阶段 Alpine 非 root 镜像（代码目录运行期只读）
├── docker-compose.yml         # 一键编排（命名卷 + 健康检查）
├── scripts/                   # 一键生成自签 HTTPS 证书脚本
├── server/
│   ├── src/
│   │   ├── auth/              # 异步 scrypt、Session Cookie、限流、CSRF、Setup Token
│   │   ├── db/                # node:sqlite Schema、自动迁移、WAL 与精选规则库
│   │   ├── parsers/           # 多协议 URI、订阅格式、规则集与 .ini 模板解析器
│   │   ├── services/          # SSRF 防护抓取器、定时同步、缓存、合成引擎与规则模拟器
│   │   └── routes/            # 管理后台 REST API、Token 中心与 /sub/* 订阅下发
│   └── test/                  # 解析器、合成引擎、鉴权与 API 自动化测试
└── web/
    └── src/
        ├── components/        # LoginView、Modal、QrModal、NodeOrderModal、IniImportModal 等
        └── views/             # 概览、机场、自建与链式、规则流水线、策略组、方案与 Token、设置
```

---

## 📄 免责声明与开源许可

本项目仅供个人学习网络代理配置管理与规则编排使用，请遵守所在地区法律法规。

基于 [MIT License](./LICENSE) 开源。
