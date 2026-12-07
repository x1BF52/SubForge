# SubForge

轻量级自托管 **Mihomo (Clash Meta)** 订阅聚合、规则全量内联、链式代理与节点排序管理后台。

专为个人多机场 + 自建落地机场景设计：把各机场订阅中的节点提取清洗出来，剥离原始杂乱规则，按你自己的策略组与分流规则合成为一份**离线秒开、可直接导入**的 Mihomo 订阅配置。

---

## 核心特性

### 1. 多机场订阅聚合与缓存兜底
- **多格式自动识别**：支持 Clash YAML、Base64 通用订阅、明文分享链接。
- **独立抓取参数**：每个机场可单独配置 `User-Agent`（如 `clash-verge/v2.2.3`）与独立/全局抓取代理（支持 HTTP / HTTPS / SOCKS5）。
- **节点清洗流水线**：来源前缀、包含/排除正则（预置常见流量/到期/官网垃圾节点过滤）、结构化批量正则重命名、`udp` / `skip-cert-verify` 批量覆写。
- **流量监控与容错**：自动解析 `Subscription-Userinfo` 展示剩余流量与到期时间，合成订阅时支持汇总下发；任意上游拉取失败自动回退本地缓存并标红告警，不拖垮整体订阅。

### 2. 自建节点与链式代理 (`dialer-proxy`)
- **多协议链接批量导入**：原生解析并支持 `vless`（含 Reality）、`vmess`、`ss`（SIP002 / Legacy / 插件）、`trojan`、`hysteria2` / `hy2`、`tuic`、`anytls`、`wireguard`、`socks5`、`http`，也支持单节点完整 YAML 自由编辑。
- **可视化链式代理**：选择任意「落地节点」（自建节点或机场节点）+「前置中转 `dialer-proxy`」（可选某个节点，或直接选策略组如 `🇭🇰 香港节点` 实现自动故障切换），自动克隆为独立链式节点，原落地节点保持直连互不干扰。

### 3. 规则集服务端全量缓存与离线内联
- **拒绝启动慢与拉取失败**：服务端定时拉取远程规则集（支持 classical YAML / domain / ipcidr / list 格式）并持久化至 SQLite，支持配置 GitHub 镜像加速前缀或抓取代理。
- **全量内联输出**：合成时按 `置顶自定义规则 → 远程规则集展开去重（IP 自动补 no-resolve） → MATCH` 顺序直接内联并自动剥离 `rule-providers`，同时支持响应 Gzip 压缩。客户端秒开秒连，无外部依赖。
- **开箱预置**：内置 `Lan`、`OpenAI`、`Claude`、`Gemini`、`GitHub`、`Telegram`、`YouTube`、`Google`、`Apple`、`China`、`CN CIDR` 常用分流规则集及地区自动测速策略组。

### 4. 三层稳定节点排序
1. **第一层（来源优先级）**：调整大类顺序（如 `链式代理 → 自建节点 → 机场 A → 机场 B`）。
2. **第二层（自动排序器）**：支持按地区顺序（港→台→日→新→美→欧→其他）+ 自然数字序（`HK 2` 排在 `HK 10` 前）、按名称自然序或保持原序。
3. **第三层（节点级精细控制）**：在每个订阅方案中可视化拖拽调整节点顺序、一键置顶、单方案临时排除节点；底层按节点稳定键保存，机场刷新增删节点后既有顺序不乱。

### 5. 多方案输出与配置校验
- 支持创建多个输出方案（如主力全量、手机精简），各自绑定来源、规则集、节点顺序与独立高熵订阅 Token。
- 同时提供 **Mihomo YAML**（`/sub/<token>/<slug>.yaml`）与 **Base64 纯节点**（`/sub/<token>/<slug>.txt`）订阅地址，并内置二维码弹窗。
- 合成时自动进行策略组 + 链式代理统一有向图 DFS 破环、代理与策略组命名冲突消解、失效 `dialer-proxy` 清理与空组剪枝，提供网页实时预览与校验提示。

### 6. 安全与运维设计
- **双层鉴权**：
  - 后台管理：异步 `scrypt` 密码哈希 + `HttpOnly / SameSite=Lax` 服务端 Session Cookie + 登录/改密 IP 限流 + CSRF `Origin` 校验。首次未设密码时须凭启动日志中的一次性 `Setup Token` 初始化，防止公网接管；亦支持 `DISABLE_AUTH=true` 直接搭配 Cloudflare Access / Authelia。
  - 订阅拉取：192-bit 独立随机 Token（恒定时间校验），支持一键重置 Token 与拉取审计日志。
- **SSRF 防护**：默认拦截私网、回环、链路本地、云元数据（`169.254.169.254`）、NAT64/6to4 等保留地址，通过固定校验 IP 的自定义 `lookup` 防止 DNS Rebinding，逐跳校验重定向并流式限制响应体积上限。
- **极简轻量**：`Node.js 24 (node:sqlite) + Hono + Vue 3 + Tailwind CSS`，零 C++ 原生编译依赖，单容器非 root 运行，支持一键导出/导入 JSON 备份。

---

## 快速部署（Docker Compose）

```bash
git clone https://github.com/x1BF52/SubForge.git
cd SubForge
cp .env.example .env
```

建议编辑 `.env` 设置 `ADMIN_PASSWORD`（若留空，首次启动后执行 `docker logs subforge` 获取一次性初始化口令 `First-time setup token`）：

```bash
docker compose up -d --build
```

启动后访问 `http://<你的服务器IP>:8787` 即可进入管理后台。

> **持久化数据卷说明**  
> `docker-compose.yml` 默认使用 Docker 命名卷 `subforge-data:/app/data`，自动继承容器内非 root 用户 `node` (UID 1000) 权限。若希望挂载宿主机本地目录（如 `./data:/app/data`），请先在宿主机执行：
> ```bash
> mkdir -p data && chown 1000:1000 data
> ```

### 搭配反代 / Cloudflare Access

- **Nginx / Caddy / Cloudflare Tunnel HTTPS 反代**：在 `.env` 中开启 `COOKIE_SECURE=true` 与 `TRUST_PROXY=true`（请确保反代正确覆写 `X-Forwarded-For` / `X-Forwarded-Proto`，且容器端口不直接裸露在公网）。
- **Cloudflare Access 零信任认证**：在 `.env` 中设置 `DISABLE_AUTH=true` 关闭内置登录，后台入口交由 Cloudflare Access 接管；`/sub/*` 路径放行 Bypass 供 Clash 客户端凭独立 Token 拉取。

---

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 服务监听端口 |
| `DATA_DIR` | `./data` | SQLite 数据持久化目录（Docker 默认 `/app/data`） |
| `ADMIN_PASSWORD` | 空 | 管理员初始密码；留空时启动打印一次性 `Setup Token` 供网页初始化 |
| `SETUP_TOKEN` | 随机生成 | 可选，手动指定首次初始化口令 |
| `DISABLE_AUTH` | `false` | 设为 `true` 关闭内置登录（适用于前置 Cloudflare Access / Authelia） |
| `COOKIE_SECURE` | `false` | 部署在 HTTPS 反代后建议设为 `true` |
| `TRUST_PROXY` | `false` | 部署在可信反向代理后设为 `true` 以获取真实客户端 IP 与协议 |
| `ALLOW_PRIVATE_FETCH` | `false` | 默认关闭（启用 SSRF 防护，禁止抓取内网/回环/元数据地址） |
| `DEFAULT_FETCH_PROXY` | 空 | 全局默认抓取代理（支持 `http://` / `https://` / `socks5://`） |
| `DEFAULT_GITHUB_MIRROR` | 空 | 全局默认 GitHub 镜像加速前缀（支持 `https://ghfast.top/` 与 `/gh/` 网关式） |

---

## 本地开发与测试

环境要求：**Node.js >= 24**（使用内置 `node:sqlite`）。

```bash
# 安装前后端依赖
npm run install:all

# 开发模式（分别启动后端与 Vite 前端）
npm run dev:server
npm run dev:web

# 生产构建
npm run build

# 运行单元测试与集成测试
npm test

# 启动生产服务
npm start
```

---

## 项目结构

```text
.
├── Dockerfile                 # 多阶段 Alpine 非 root 构建镜像
├── docker-compose.yml         # 一键编排（含命名卷与健康检查）
├── server/
│   ├── src/
│   │   ├── auth/              # 异步 scrypt、Session Cookie、限流、CSRF、Setup Token
│   │   ├── db/                # node:sqlite 建表、WAL 管理、默认模板与种子数据
│   │   ├── parsers/           # 多协议 URI、订阅格式、规则集解析器
│   │   ├── services/          # SSRF 防护抓取器、定时同步、Mihomo 核心合成引擎
│   │   └── routes/            # 管理后台 REST API 与 /sub/* 订阅下发路由
│   └── test/                  # 解析器、合成引擎、鉴权与 API 自动化测试
└── web/
    └── src/
        ├── components/        # LoginView、Modal、QrModal、Badge
        └── views/             # 概览、机场、自建与链式、规则集、策略组、方案排序、系统设置
```

---

## 免责声明与许可

本项目仅供个人学习网络代理配置管理与规则编排使用，请遵守所在地区法律法规。

基于 [MIT License](./LICENSE) 开源。
