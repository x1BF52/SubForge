# SubForge

轻量级自托管 **Mihomo (Clash Meta)** 订阅聚合、规则全量内联、链式代理与节点排序管理后台。

专为个人多机场 + 自建落地机场景设计：把各机场订阅中的节点提取清洗出来，剥离原始杂乱规则，按你自己的策略组与分流规则合成为一份**离线秒开、可直接导入**的 Mihomo 订阅配置。

---

## 核心特性

### 1. 多机场订阅聚合与缓存兜底
- **多格式自动识别**：支持 Clash YAML、Base64 通用订阅、明文分享链接。
- **每机场独立选项卡**：每个机场可一键开启「自动生成独立策略组（选项卡）」（支持 `select` / `url-test` / `fallback`），并自动挂载至主选择组，多机场切换一目了然。
- **独立抓取参数**：每个机场可单独配置 `User-Agent`（如 `clash-verge/v2.2.3`）与独立/全局抓取代理（支持 HTTP / HTTPS / SOCKS5）。
- **节点清洗流水线**：来源前缀、包含/排除正则（预置常见流量/到期/官网垃圾节点过滤）、结构化批量正则重命名、`udp` / `skip-cert-verify` 批量覆写。
- **流量监控与容错**：自动解析 `Subscription-Userinfo` 展示剩余流量与到期时间，合成订阅时支持汇总下发；任意上游拉取失败自动回退本地缓存并标红告警，不拖垮整体订阅。

### 2. 自建节点与链式代理 (`dialer-proxy`)
- **多协议链接批量导入**：原生解析并支持 `vless`（含 Reality）、`vmess`、`ss`（SIP002 / Legacy / 插件）、`trojan`、`hysteria2` / `hy2`、`tuic`、`anytls`、`wireguard`、`socks5`、`http`，也支持单节点完整 YAML 自由编辑。
- **可视化链式代理**：选择任意「落地节点」（自建节点或机场节点）+「前置中转 `dialer-proxy`」（可选某个节点，或直接选策略组如 `🇭🇰 香港节点` 实现自动故障切换），自动克隆为独立链式节点，原落地节点保持直连互不干扰。

### 3. 规则集服务端全量缓存、精选库与图形化匹配测试
- **拒绝启动慢与拉取失败**：服务端定时拉取远程规则集（支持 classical YAML / domain / ipcidr / list 格式）并持久化至 SQLite，支持配置 GitHub 镜像加速前缀或抓取代理。
- **精选规则集库（一键添加）**：内置分类规则集商店，覆盖**去广告/隐私拦截**（AdvertisingLite、秋风 AWAvenue、Privacy）、**AI 服务**（OpenAI / Claude / Gemini / Copilot）、**流媒体与开发**、**国内直连**，点选即可同步入库。
- **图形化规则流水线 & 命中模拟器**：直观展示规则自上而下的执行顺序与「被上层覆盖/去重」明细，支持**单条自定义规则与远程规则集自由交错编排（点击上下移动层级）**；输入任意域名、网址或 IP，模拟 Mihomo 真实短路匹配并可视化画出完整路由路径。
- **subconverter `.ini` 模板 & 规则导入/导出**：支持一键导入 subconverter `.ini` 模板（自动解析 `custom_proxy_group=` 和 `ruleset=`、严格保留交错顺序、自动将 jsDelivr 与 `.mrs` 转为同目录 `.yaml` 文本源全量内联），也支持粘贴/上传 Clash `rules:` YAML 或 `.txt` 以及一键导出。
- **全量内联输出**：合成时按 `置顶自定义规则 → 远程规则集展开去重（IP 自动补 no-resolve） → MATCH` 顺序直接内联并自动剥离 `rule-providers`，同时支持响应 Gzip 压缩。客户端秒开秒连，无外部依赖。

### 4. 三层稳定节点排序、多方案差异化输出 & 独立 Token 分发
- **多方案差异化输出（完整版 / 阉割分享版）**：支持按方案选择机场、策略组、规则集、节点包含/排除正则、是否包含自建/链式/全局自定义规则与是否隐藏流量头。
- **独立 Token 分发中心**：支持为一个输出方案签发多个带备注的独立 Token（随机高熵或手动自定义），支持随时**热切换绑定方案**（客户端免换链接）、设置过期时间、单独启停/重置/吊销以及独立统计拉取次数与最近来源 IP/客户端 UA；支持 `/sub/<token>/<slug>.yaml` 与 `/sub?token=<token>`。
1. **自定义关键词选项卡**：无需手写正则，直接填逗号或 `|` 分隔的关键词（如 `家宽, 住宅, ISP`、`IEPL, 专线`、`0.1, 低倍`），自动将命中的节点聚合成独立选项卡。
2. **第一层（来源优先级）**：调整大类顺序（如 `链式代理 → 自建节点 → 机场 A → 机场 B`）。
3. **第二层（自动排序器）**：支持按地区顺序（港→台→日→新→美→欧→其他）+ 自然数字序（`HK 2` 排在 `HK 10` 前）、按名称自然序或保持原序。
4. **第三层（节点级可视化拖拽）**：拖拽时带蓝色插入目标线，支持按来源筛选、移到最顶/最底、置顶锁定与单方案临时排除；底层按稳定键保存，机场刷新不乱序。

### 5. 多方案输出、微调开关与配置校验
- 支持创建多个输出方案（如主力全量、手机精简），各自绑定来源、规则集、节点顺序与独立高熵订阅 Token。
- **输出微调开关**：支持一键去除策略组 Emoji（自动同步改写所有规则与 `dialer-proxy` 引用不出错）、一键去除节点名 Emoji、强制 IP 规则加 `no-resolve`、全局 UDP 覆写、按 `协议+服务器+端口` 自动去重重复节点。
- **一键导入客户端 & 极速缓存**：同时提供 **Mihomo YAML**（`/sub/<token>/<slug>.yaml`）、**Base64 纯节点**（`/sub/<token>/<slug>.txt`）、二维码弹窗及 **`clash://install-config` 一键拉起客户端导入**；内置按配置版本自动失效的内存缓存 + `ETag / 304 Not Modified`，多设备刷新零重复开销。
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

### 方式 A：直接拉取预构建镜像（推荐，零本地编译开销）
GitHub Actions 已自动构建 `linux/amd64` 与 `linux/arm64` 多架构镜像至 `ghcr.io/x1bf52/subforge:latest`。取消 `docker-compose.yml` 中 `image:` 行注释并注释 `build:` 即可：
```bash
docker compose pull && docker compose up -d
```

### 方式 B：本地构建（国内机支持镜像源）
国内机器如需本地构建，可在 `.env` 中指定国内源避免超时：
```bash
# 可选：国内 Docker/NPM 镜像加速
NPM_REGISTRY=https://registry.npmmirror.com
# NODE_IMAGE=docker.m.daocloud.io/library/node:24-alpine

docker compose up -d --build
```

### 一键自签 HTTPS 证书（无域名直接开 HTTPS）
```bash
sh scripts/gen-self-signed-cert.sh ./certs 你的服务器IP
```
然后在 `.env` 中配置 `TLS_CERT_FILE=/app/certs/fullchain.pem` 与 `TLS_KEY_FILE=/app/certs/privkey.pem`，取消 `docker-compose.yml` 中 `./certs:/app/certs:ro` 挂载注释并重启容器，即可直接通过 `https://<IP>:8787` 访问。

> **持久化数据卷说明**  
> `docker-compose.yml` 默认使用 Docker 命名卷 `subforge-data:/app/data`，自动继承容器内非 root 用户 `node` (UID 1000) 权限。若希望挂载宿主机本地目录（如 `./data:/app/data`），请先在宿主机执行：
> ```bash
> mkdir -p data && chown 1000:1000 data
> ```

### 原生 HTTPS / 反代 / Cloudflare Access

- **原生 HTTPS（自带证书直开）**：无需额外配置 Nginx/Caddy，在 `docker-compose.yml` 中只读挂载已有证书目录（如 `- /etc/letsencrypt/live/your.domain:/app/certs:ro`），并在 `.env` 设置 `TLS_CERT_FILE=/app/certs/fullchain.pem` 与 `TLS_KEY_FILE=/app/certs/privkey.pem` 即可直接开启原生 HTTPS（自动启用 `Secure` Cookie，支持定时检测证书变更与 `SIGHUP` 热重载，配合 `acme.sh` 续签无需重启容器）。
- **Nginx / Caddy / Cloudflare Tunnel HTTPS 反代**：在 `.env` 中开启 `COOKIE_SECURE=true` 与 `TRUST_PROXY=true`（请确保反代正确覆写 `X-Forwarded-For` / `X-Forwarded-Proto`，且容器端口不直接裸露在公网）。
- **Cloudflare Access 零信任认证**：在 `.env` 中设置 `DISABLE_AUTH=true` 关闭内置登录，后台入口交由 Cloudflare Access 接管；`/sub/*` 路径放行 Bypass 供 Clash 客户端凭独立 Token 拉取。

---

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8787` | 服务监听端口 |
| `DATA_DIR` | `./data` | SQLite 数据持久化目录（Docker 默认 `/app/data`） |
| `ADMIN_PASSWORD` | 空 | 管理员初始密码；留空时启动打印一次性 `Setup Token` 供网页初始化 |
| `TLS_CERT_FILE` | 空 | 原生 HTTPS 证书路径（与 `TLS_KEY_FILE` 同时配置即启用 HTTPS） |
| `TLS_KEY_FILE` | 空 | 原生 HTTPS 私钥路径（支持证书更新自动热重载） |
| `DEFAULT_GITHUB_MIRROR` | 空 | 全局默认 GitHub 镜像加速前缀（支持 `https://ghfast.top/` 与 `/gh/` 网关式） |
| `SETUP_TOKEN` | 随机生成 | 可选，手动指定首次初始化口令 |
| `DISABLE_AUTH` | `false` | 设为 `true` 关闭内置登录（适用于前置 Cloudflare Access / Authelia） |
| `COOKIE_SECURE` | `false` | 部署在 HTTPS 反代后建议设为 `true`（启用原生 TLS 时自动开启） |
| `TRUST_PROXY` | `false` | 部署在可信反向代理后设为 `true` 以获取真实客户端 IP 与协议 |
| `ALLOW_PRIVATE_FETCH` | `false` | 默认关闭（启用 SSRF 防护，禁止抓取内网/回环/元数据地址） |
| `DEFAULT_FETCH_PROXY` | 空 | 全局默认抓取代理（支持 `http://` / `https://` / `socks5://`） |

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
