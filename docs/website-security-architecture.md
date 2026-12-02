# FlyteOS 官网正规化 · 合规与安全架构设计 + 任务分解

| 项目信息 | 内容 |
|---|---|
| 文档版本 | v1.0 |
| 架构师 | 高见远（Gao）· 软件架构师 |
| 撰写日期 | 2026-06-01 |
| 项目代号 | `flyteos_website_compliance` |
| 上游输入 | PRD v1.0（许清楚）、SECURITY_AUDIT_REPORT.md（云中鹤，2026-05-02） |
| 下游交付 | QA（严过关）→ 合规与安全验证清单 |
| 语言 | 中文（与需求一致） |

> 本设计覆盖 PRD 的 F01–F13、C01–C14、S01–S14，并纳入既有审计报告剩余风险（生产 HTTPS、GitHub main 分支保护、Three.js 依赖跟踪）。**只做架构设计与任务分解，不含实现代码与测试清单。**

---

## 0. 关键假设（董事长尚未拍板 · 按最稳妥方案设计）

| # | 假设项 | 本设计采用的假设 | 影响范围 | 若变更的影响 |
|---|---|---|---|---|
| A1 | 域名 | 主用 `.com`（`flyteos.com`），防御性持有 `.cn` / `.org` 并 301 跳转 | DNS / 证书 / SEO | 换 `.io` 仅改配置，不影响架构 |
| A2 | 服务器 | 国内腾讯云节点（备案主体）+ 海外 CDN 双线 | 拓扑 / 跨境隔离 | 若纯海外节点则无需 ICP，但失去国内访问速度 |
| A3 | 互动范围 | 首期开放「注册 + 评论 + 下载 + 反馈」，**支付/在线交易暂缓** | 后端规模 / 等保 / ICP 类型 | 一旦上线支付 → 需 ICP 经营许可 + 等保三级评估 + 支付合规 |
| A4 | 等保定级 | 二级 | 技术措施清单 / 测评投入 | 升三级 → 增加入侵检测、双因素、独立审计区等 |
| A5 | 运营主体 | 武汉福莱特航空科技有限公司（全额责权利主体） | 备案 / 合同 / 商标 | — |
| A6 | 数据区域 | 国内用户数据存腾讯云国内区，海外用户数据存海外区，不主动跨境同步 | 数据库 / 合规 | 若需集中存储 → 必须做 PIPL 出境评估 + SCCs |

---

## 1. 实现方案与框架选型

### 1.1 核心技术挑战

| 挑战 | 说明 | 对应需求 |
|---|---|---|
| 合规关键路径长 | ICP/公安备案 1–20 工作日，须先行启动，否则「六月正规上线」受阻 | C-01 / C-02 |
| 全球访问与备案矛盾 | 国内备案要求境内节点，海外用户又要低延迟 → 需双线分流 | F-01 / F-04 / C-09 |
| 数据跨境合规 | PIPL/GDPR 要求数据本地化与传输合法性 → 需区域化存储与隔离 | C-05 / C-06 / C-09 |
| 安全基线高 | 高危/严重漏洞=0，需 WAF/DDoS/注入/XSS/CSRF/加密/审计全栈防护 | S-01~S-14 |
| 成本与轻量 | 开源免费 + 增值服务的商业模式，官网不宜重型后端 | 商业约束 |

### 1.2 方案选型：静态站 + CDN 边缘能力 + 轻量后端（混合架构）

**结论：采用「静态前台 + CDN/WAF 边缘防护 + 轻量 API 后端 + 区域化数据库」的混合架构。**

| 层 | 选型 | 选型理由（合规 / 安全 / 成本） |
|---|---|---|
| 前端 | Vite + React + MUI + Tailwind CSS（沿用 PRD 建议） | 静态产物可全量上 CDN，攻击面小、无需服务器端渲染，成本极低；双语 i18n 成熟 |
| 边缘防护 | 腾讯云 EdgeOne（CDN + WAF + DDoS 一体化） | WAF/DDoS 前移到边缘，攻击在到达源站前被清洗；一体化降低运维与成本 |
| 静态托管 | 腾讯云 COS + CDN；海外入口保留 GitHub Pages 跳转 | COS 静态托管免运维；GitHub Pages 作为海外镜像/兜底，与自有域名并行 |
| 轻量后端 | Node.js + TypeScript + Fastify（容器化，腾讯云 TKE/轻量应用服务器） | 仅承载注册/登录/评论/反馈/数据主体权利等少量 API；Fastify 性能高、插件生态安全可控 |
| 数据库 | 腾讯云 TDSQL-C / MySQL（国内区）+ 海外区独立实例 | 关系型满足审计与事务；区域化实例实现数据隔离 |
| 密钥管理 | 腾讯云 KMS | 托管 CMK，避免自管密钥泄露；满足等保与审计要求 |
| 对象存储 | 腾讯云 COS（下载文件 + 备份） | 版本控制 + 校验和防篡改；跨区域复制支撑 3-2-1 备份 |

**为何不选纯静态（无后端）：** PRD 明确要求注册/登录（F-05）、评论（F-06）、反馈（F-08）与数据主体权利接口（C-05/C-06），必须有服务端承载用户数据与审计日志，纯静态无法合规实现。

**为何不选重型后端（SSR/微服务）：** 官网交互简单，SSR 与微服务增加攻击面、运维成本与等保测评范围，违背「轻量、低成本、快速上线」目标。

### 1.3 架构模式

- **前后端分离**（静态 SPA ↔ REST API），通过 CORS 白名单严格约束来源。
- **边缘优先安全**（Security-at-Edge）：TLS 终止、WAF、DDoS、速率限制、Bot 管理全部在 CDN 边缘完成。
- **最小权限 + 默认拒绝**（RBAC / Default-Deny）贯穿前后端。
- **数据分域隔离**（Data Residency by Region）：按用户区域路由到对应数据库实例。

---

## 2. 整体架构拓扑图

```mermaid
flowchart TB
    subgraph Users["用户层"]
        CN_U["国内用户<br/>(中文)"]
        OV_U["海外用户<br/>(English)"]
        OPS["运维/管理员"]
    end

    subgraph DNS["DNS 层 (DNSSEC 签名)"]
        DNS_ROOT["flyteos.com<br/>权威 DNS + DNSSEC"]
    end

    subgraph Edge["边缘层 (腾讯云 EdgeOne)"]
        CNAME["CNAME 接入<br/>CDN 国内/海外双线"]
        DDoS["DDoS 防护<br/>(流量清洗/弹性)"]
        WAF["WAF<br/>(OWASP Top10/CC/Bot)"]
        RATE["速率限制<br/>120 req/min/IP"]
        TLS["TLS 1.3 终止<br/>+ HSTS"]
        CNAME --> DDoS --> WAF --> RATE --> TLS
    end

    subgraph LB["负载均衡 (CLB)"]
        CLB["七层 CLB<br/>(健康探测/会话保持)"]
    end

    subgraph App["应用层"]
        STATIC["静态站<br/>COS + Vite/React<br/>(国内)"]
        GHP["GitHub Pages<br/>(海外镜像/跳转)"]
        API["轻量 API<br/>Fastify/TKE<br/>(注册/登录/评论/反馈/DSR)"]
        ADMIN["管理后台<br/>(RBAC)"]
    end

    subgraph Data["数据层 (区域隔离)"]
        CN_DB[("国内 TDSQL-C<br/>国内用户数据")]
        OV_DB[("海外 DB 实例<br/>海外用户数据")]
        COS["COS 对象存储<br/>(下载文件/备份)"]
        KMS["KMS 密钥管理"]
        LOG["审计日志库<br/>(WORM, 留存180天)"]
    end

    CN_U --> DNS_ROOT
    OV_U --> DNS_ROOT
    OPS --> DNS_ROOT
    DNS_ROOT --> CNAME
    TLS --> CLB
    CLB --> STATIC
    CLB --> API
    CLB --> ADMIN
    OV_U -.->|海外直连| GHP
    GHP -.->|跳转到自有域名| DNS_ROOT
    API --> CN_DB
    API --> OV_DB
    API --> LOG
    API --> KMS
    API --> COS
    STATIC --> COS
    ADMIN --> LOG

    classDef edge fill:#e1f5fe,stroke:#0288d1;
    classDef data fill:#f3e5f5,stroke:#7b1fa2;
    classDef app fill:#e8f5e9,stroke:#388e3c;
    class CNAME,DDoS,WAF,RATE,TLS edge;
    class CN_DB,OV_DB,COS,KMS,LOG data;
    class STATIC,API,ADMIN,GHP app;
```

**数据流向说明：**

| 流向 | 路径 | 说明 |
|---|---|---|
| 国内用户访问 | 国内用户 → DNSSEC DNS → EdgeOne 国内节点 → CLB → 静态站/API → 国内 DB | 全程境内，满足备案与 PIPL 本地化 |
| 海外用户访问 | 海外用户 → DNSSEC DNS → EdgeOne 海外节点 → CLB → 静态站/API → 海外 DB | 海外数据留在海外区，GDPR 友好 |
| GitHub Pages | 海外用户 → GitHub Pages 镜像 → 301 跳转自有域名 | 仅做静态展示/兜底，不承载用户数据 |
| 管理操作 | 运维 → EdgeOne → CLB → 管理后台 → 审计日志库 | 所有敏感操作写 WORM 审计日志 |
| 密钥调用 | API → KMS（加解密信封） | 应用不落明文密钥 |

---

## 3. 域名与 DNS 安全架构

### 3.1 域名体系设计

| 域名 | 用途 | 解析策略 | 优先级 |
|---|---|---|---|
| `flyteos.com` | 主域名（全球访问） | A/AAAA → EdgeOne CNAME | P0 |
| `www.flyteos.com` | 主站别名 | CNAME → `flyteos.com`，301 统一 | P0 |
| `flyteos.cn` | 国内品牌保护 | 301 → `flyteos.com` | P1 |
| `flyteos.org` | 开源社区习惯 | 301 → `flyteos.com` | P1 |
| `api.flyteos.com` | API 网关入口 | CNAME → EdgeOne → CLB | P0 |
| `security@flyteos.com` | 安全披露邮箱（S-13） | 企业邮箱 MX | P2 |

### 3.2 DNS 安全配置

| 措施 | 配置要点 |
|---|---|
| DNSSEC | 在权威 DNS 开启 DNSSEC 签名，发布 DS 记录到注册商；验证链完整，防止 DNS 缓存投毒/劫持 |
| CNAME 扁平化 | 主域使用 CNAME 接入 EdgeOne，避免 CNAME 与 MX/NS 冲突（ apex 用 ANAME/ALIAS 或厂商提供的 A 记录） |
| 注册商安全 | 开启注册商账户 2FA、域名锁定（Registrar-Lock）、转移密码保护；WHOIS 隐私保护 |
| 解析最小暴露 | 仅暴露必要记录；内部服务用私有 DNS，不公网解析 |
| DNS 监控 | 监控解析变更与劫持告警（腾讯云 DNS 安全/第三方监测） |

### 3.3 GitHub Pages 与自有域名关系

- GitHub Pages 入口 `https://fulaite3-afk.github.io/flyteos-sim/` **保留为海外镜像/在线体验兜底**。
- 自有域名上线后，首页显著位置以 301/显著按钮引导至 `flyteos.com`，避免 SEO 双内容。
- GitHub Pages 不使用自定义域（避免与备案主体混淆），仅作为跳转源。

### 3.4 HTTPS 证书 + HSTS 方案

| 项 | 配置 |
|---|---|
| 证书来源 | 边缘由腾讯云 SSL 提供免费/企业证书（DV/OV），自动续期；源站 CLB 配置同源证书 |
| 协议 | TLS 1.3 优先，最低 TLS 1.2；禁用 TLS 1.0/1.1、SSLv3 |
| 加密套件 | 仅 ECDHE + AES-GCM / ChaCha20-Poly1305；禁用 RC4/3DES/EXPORT |
| 证书监控 | 到期前 30 天告警；OCSP Stapling 开启 |
| HTTP→HTTPS | 全站 301 跳转，无例外 |
| HSTS | `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`，稳定后提交 preload list |

> 衔接审计报告剩余风险 #1（生产环境必须启用 HTTPS）：本方案在生产全链路强制 HTTPS + HSTS，关闭该风险。

---

## 4. 安全架构设计（对应 S-01 ~ S-14）

### 4.1 WAF + DDoS 防护（S-02 / S-03）

| 项 | 部署位置 | 配置要点 |
|---|---|---|
| DDoS | EdgeOne 边缘入口（BGP 高防） | 弹性防护阈值按基线流量 3 倍；CC 防护开启；SYN Flood/UDP Flood 清洗 |
| WAF | EdgeOne 边缘（TLS 终止后、CLB 前） | 启用 OWASP Top 10 规则集；开启 CC 攻击防护、Bot 管理、IP 信誉库；自定义规则拦截后台路径扫描 |
| 速率限制 | 边缘 + 应用层双写 | 边缘：单 IP 120 req/min（延续审计报告修复值）；登录/注册接口单独更严（如 10 次/分钟/IP） |
| 规则更新 | 托管规则自动更新 + 每周人工复核自定义规则 | 攻击日志留存 ≥180 天并接入审计 |

### 4.2 防注入 / XSS / CSRF（S-04 / S-05 / S-12）

| 威胁 | 技术措施 | 具体配置 |
|---|---|---|
| SQL/NoSQL 注入 | 全部使用参数化查询 / ORM（Prisma/TypeORM）；禁止字符串拼接 SQL；最小数据库账号权限 | 代码审查 + SAST 门禁；渗透测试注入类=0 |
| 命令注入 | 禁止 `exec` 拼接用户输入；白名单参数校验 | 输入校验中间件（zod schema） |
| XSS | React 默认转义；富文本用 DOMPurify 白名单清洗；输出编码 | CSP 限制脚本来源（见下） |
| CSRF | 状态变更接口校验 CSRF Token（Double-Submit Cookie）；Cookie 设 `SameSite=Strict/Lax` | 关键操作二次校验来源 Origin/Referer |
| 点击劫持 | `X-Frame-Options: DENY` + CSP `frame-ancestors 'none'` | 衔接审计报告点击劫持修复 |
| 安全响应头 | 统一中间件注入（见下代码块） | 覆盖率 100% |

**CSP 策略（示例，具体哈希随构建产物调整）：**
```
Content-Security-Policy:
  default-src 'self';
  script-src 'self' https://cdn.jsdelivr.net 'sha256-<构建时生成的哈希>';
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: https://*.githubusercontent.com;
  connect-src 'self' https://api.flyteos.com;
  frame-ancestors 'none';
  base-uri 'self';
  form-action 'self';
  object-src 'none'
```

**安全响应头基线：**
```
Strict-Transport-Security: max-age=31536000; includeSubDomains; preload
X-Content-Type-Options: nosniff
X-Frame-Options: DENY
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: geolocation=(), microphone=(), camera=(), payment=()
X-XSS-Protection: 0   # 由 CSP 取代，避免旧版 XSS auditor 引入风险
```

### 4.3 用户数据加密存储（S-06）

| 数据类别 | 保护措施 |
|---|---|
| 密码 | **Argon2id**（首选，memory≥64MB / iterations≥3 / parallelism≥4）或 bcrypt cost≥12；严禁明文/MD5/SHA1 |
| 敏感字段（邮箱/手机号/IP） | AES-256-GCM 字段级加密，密钥由 KMS 托管（信封加密：DEK 加密数据，CMK 加密 DEK） |
| 传输中 | 全链路 TLS 1.2+（见 S-01） |
| 密钥管理 | 腾讯云 KMS，CMK 90 天轮换；应用通过最小权限角色调用，不落明文密钥到代码/配置 |
| 密钥泄露应急 | KMS 密钥禁用 + 轮换 + 审计告警；密钥永不入 Git（`.gitignore` + 密钥扫描） |

> 衔接审计报告修复 #15（MD5→SHA256）：本方案进一步升级为 Argon2id 密码哈希 + AES-GCM 字段加密。

### 4.4 RBAC 最小权限与审计日志（S-07 / S-09）

**RBAC 角色矩阵：**

| 角色 | 权限 | 说明 |
|---|---|---|
| anonymous | 浏览公开页、提交反馈（受限） | 默认角色 |
| registered_user | 评论、下载、管理自己的数据 | 注册后 |
| moderator | + 评论审核、敏感词处理 | 运营 |
| admin | + 用户管理、配置、审计查看 | 高权限，需 2FA |
| service_account | 仅 API 间必要调用 | 默认拒绝，白名单授权 |

**最小权限要点：** 默认拒绝（Default-Deny）；数据库账号按读写分离授权；后台接口逐个声明所需角色；服务账号权限收敛到单接口。

**审计日志（防篡改 + 留存 180 天）：**

| 字段 | 说明 |
|---|---|
| actor_id / actor_role | 操作者身份与角色 |
| action / resource / resource_id | 操作类型与对象 |
| ip / user_agent / timestamp | 上下文 |
| result | 成功/失败 |
| detail_hash | 操作详情哈希，链式哈希防篡改（前一条 hash 参与本条计算） |
| retention | 180 天（满足《网络安全法》≥6 个月，C-03） |

- 日志写入 WORM（一次写入多次读取）存储，管理员不可删除/修改。
- 记录范围：登录/登出、权限变更、敏感操作（数据导出/删除）、后台配置变更。

### 4.5 供应链与依赖安全（S-10）

| 措施 | 配置 |
|---|---|
| SRI | 所有 CDN 外链脚本/样式加 `integrity` 哈希 + `crossorigin="anonymous"`（延续审计报告 Three.js SRI 修复做法） |
| 依赖扫描 | CI 集成 `npm audit` / Snyk / Dependabot；高危依赖阻断合并；每周自动扫描 |
| 锁文件 | 提交 `package-lock.json`，CI 用 `npm ci` 可复现构建 |
| 制品签名 | 构建产物生成校验和；下载文件附 SHA-256 校验和（S-11） |
| 分支保护 | **GitHub main 分支开启保护**（衔接审计报告剩余风险 #2）：必填 PR、≥1 审批、CI 通过、禁止强推、签名提交 |
| 密钥扫描 | CI 集成 gitleaks / trufflehog，防止密钥入库 |

### 4.6 备份与灾备 3-2-1（S-08）

| 项 | 方案 |
|---|---|
| 3 份副本 | 生产数据 + 本地快照 + 跨区域 COS 备份 |
| 2 种介质 | 数据库快照 + 对象存储（COS） |
| 1 份异地 | 跨区域复制（国内区 → 另一可用区/海外区独立备份桶） |
| 自动备份 | 数据库每日全量 + binlog 增量；COS 开启版本控制 |
| RPO / RTO | RPO ≤ 24 小时；RTO ≤ 4 小时 |
| 恢复演练 | 每半年 ≥1 次恢复演练并留存记录 |
| 防勒索 | 备份桶开启对象锁定（WORM），与生产账号权限隔离 |

---

## 5. 合规技术落地（对应 C-01 ~ C-14）

### 5.1 ICP / 公安备案与页脚展示（C-01 / C-02）

| 备案 | 流程 | 技术实现 |
|---|---|---|
| ICP 备案 | 腾讯云备案系统提交 → 主体（武汉福莱特航空科技有限公司）核验 → 管局审核 1–20 工作日 | 页脚常驻展示 ICP 备案号 + 工信部链接（`beian.miit.gov.cn`）；非经营性备案，支付上线则评估经营许可 |
| 公安备案 | 网站开通 30 日内在全国互联网安全管理服务平台办理 | 页脚展示公安备案编号 + 公安机关链接；备案号存配置，双语一致 |

- 备案号为配置项（非硬编码），页脚组件读取 i18n 配置渲染，保证中英一致。
- 备案是上线**关键路径**，架构设计不阻塞备案启动（见第 11 节风险）。

### 5.2 等保二级技术措施清单（C-10 / C-03）

| 等保控制域 | 技术措施 | 对应实现 |
|---|---|---|
| 身份鉴别 | 密码复杂度策略、登录失败锁定（5 次锁 15 分钟）、admin 强制 2FA | 认证模块 |
| 访问控制 | RBAC、最小权限、默认拒绝、会话超时（30 分钟） | 4.4 节 |
| 安全审计 | 全覆盖审计日志、防篡改、留存 180 天 | 4.4 节 |
| 数据完整性/保密性 | TLS 1.2+、字段加密、校验和 | S-01 / S-06 / S-11 |
| 入侵防范 | WAF、DDoS、主机 HIDS、最小_installed 组件 | 4.1 节 |
| 恶意代码防范 | 依赖扫描、上传文件病毒扫描（如开放上传） | 4.5 节 |
| 资源控制 | 速率限制、请求大小限制（延续审计报告 2048 字符 URL / 5MB 限制）、超时 | 4.1 节 |
| 数据备份恢复 | 3-2-1 备份、定期演练 | 4.6 节 |
| 安全通信网络 | 网络分区、边缘防护、DNSSEC | 第 2 / 3 节 |

### 5.3 GDPR / PIPL 数据主体权利技术实现（C-05 / C-06 / C-07）

| 权利 | 法规 | API 实现 | 说明 |
|---|---|---|---|
| 访问/可携带 | GDPR Art.15/20, PIPL 第45条 | `GET /api/me/data-export` | 导出用户全部数据为 JSON 归档，鉴权后返回 |
| 更正 | GDPR Art.16, PIPL 第46条 | `PATCH /api/me` | 用户更正个人资料 |
| 删除/注销 | GDPR Art.17, PIPL 第47条 | `DELETE /api/me` | 软删后 30 天硬删（含关联数据级联清理） |
| 撤回同意 | GDPR Art.7(3), PIPL 第15条 | `POST /api/consent/withdraw` | 撤回后停止对应处理活动 |
| 反对/限制处理 | GDPR Art.18/21 | `POST /api/me/restrict` | 标记限制处理 |
| 不出售（CCPA/CPRA） | CCPA | `POST /api/privacy/do-not-sell` | 设置 DNT 标志（本站不出售数据，声明式实现） |

- 所有 DSR 接口需强鉴权 + 审计日志记录（谁在何时执行了导出/删除）。
- 响应时限：GDPR 1 个月、PIPL 及时响应；系统设定 SLA ≤72 小时完成受理（G3）。
- 隐私政策页常驻入口，跳转上述权利操作。

### 5.4 Cookie 同意管理平台（C-08）

| 组件 | 实现 |
|---|---|
| Banner | 首访弹出：接受 / 拒绝 / 自定义；按浏览器语言默认双语 |
| Cookie 分类 | necessary（始终开启）、analytics、marketing；默认非必要项关闭 |
| 同意记录 | `cookie_consent` 表记录用户/匿名 ID、同意类别、政策版本、时间戳（见第 6 节） |
| 标签门控 | 仅在 analytics/marketing 同意后加载对应脚本（GTM/统计），否则不加载 |
| 撤回 | 页脚「Cookie 设置」可随时撤回，撤回即时生效并更新记录 |
| 版本化 | 政策版本变更时要求重新同意 |

### 5.5 跨境数据流技术隔离（C-09）

| 措施 | 实现 |
|---|---|
| 区域化存储 | 国内用户数据写入国内 TDSQL-C；海外用户写入海外 DB 实例；注册时按 IP/区域打标 `data_region` |
| 不主动跨境同步 | 两区域 DB 独立，无跨区复制用户数据；仅备份走独立加密通道 |
| 出境合规 | 若业务确需出境：采用 SCCs / 标准合同 + PIPL 出境安全评估（如达阈值），形成书面跨境方案 |
| GitHub Pages | 海外镜像仅静态内容，不收集/存储用户数据，规避数据出境 |
| 书面化 | 输出《数据流向与跨境传输说明》文档，作为等保/审计材料 |

### 5.6 法律文本与版权商标（C-11 / C-12 / C-13 / C-14）

| 需求 | 技术落地 |
|---|---|
| C-13 法律文本 | 《用户协议》《隐私政策》《Cookie 政策三份文档版本化存于仓库 `docs/legal/`，页脚常驻入口，更新留痕（Git + 版本号） |
| C-11 版权 | 建立 `THIRD_PARTY_NOTICES.md`（依赖/素材许可证清单，OSM/ESRI/Three.js/MIT 署名），页脚/文档保留署名 |
| C-12 商标 | 域名注册前完成商标检索；品牌使用规范文档；本设计不承载技术实现 |
| C-14 未成年人 | 注册页年龄声明（14 周岁以下需监护人同意）；未成年数据保护流程说明 |

---

## 6. 数据结构与接口设计

### 6.1 核心数据表（字段级）

**用户表 `users`**

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| id | UUID PK | — | 主键 |
| email | VARCHAR(255) | UNIQUE, 加密存储 | 邮箱（AES-GCM 加密） |
| password_hash | VARCHAR(255) | NOT NULL | Argon2id 哈希 |
| display_name | VARCHAR(100) | — | 昵称 |
| role | ENUM | DEFAULT 'registered_user' | anonymous/registered_user/moderator/admin |
| data_region | ENUM | NOT NULL | 'cn' / 'overseas'，决定数据落库区域 |
| status | ENUM | DEFAULT 'active' | active / restricted / deleted |
| email_verified | BOOLEAN | DEFAULT false | 邮箱验证 |
| created_at / updated_at | DATETIME | — | ISO 8601 UTC |
| deleted_at | DATETIME | NULL | 软删时间（30 天后硬删） |

**评论表 `comments`**

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| id | UUID PK | — | 主键 |
| user_id | UUID FK | → users.id | 评论者 |
| target_type / target_id | VARCHAR / UUID | — | 评论对象（文档/页面） |
| content | TEXT | NOT NULL | 内容（富文本经 DOMPurify 清洗后存） |
| status | ENUM | DEFAULT 'pending' | pending / approved / rejected（审核） |
| sensitive_hit | BOOLEAN | DEFAULT false | 敏感词命中标记 |
| ip_encrypted | VARCHAR | — | 加密 IP（审计用） |
| created_at | DATETIME | — | ISO 8601 UTC |

**审计日志表 `audit_logs`**

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| id | BIGINT PK AUTO | — | 主键 |
| actor_id / actor_role | UUID / VARCHAR | — | 操作者身份与角色 |
| action | VARCHAR | NOT NULL | login / logout / data_export / data_delete / role_change / config_change |
| resource / resource_id | VARCHAR / UUID | — | 操作对象 |
| ip / user_agent | VARCHAR | — | 上下文 |
| result | ENUM | success / failure | 结果 |
| detail_hash | CHAR(64) | NOT NULL | 链式哈希（含前一条 hash）防篡改 |
| created_at | DATETIME | — | ISO 8601 UTC，留存 180 天 |

**Cookie 同意记录表 `cookie_consent`**

| 字段 | 类型 | 约束 | 说明 |
|---|---|---|---|
| id | UUID PK | — | 主键 |
| subject_id | VARCHAR | — | 用户 ID 或匿名设备 ID |
| necessary | BOOLEAN | DEFAULT true | 必要 Cookie（始终 true） |
| analytics / marketing | BOOLEAN | DEFAULT false | 分类同意状态 |
| policy_version | VARCHAR | NOT NULL | 政策版本 |
| action | ENUM | accept / reject / custom / withdraw | 动作 |
| created_at / updated_at | DATETIME | — | ISO 8601 UTC |

### 6.2 核心 API 列表

| 方法 | 路径 | 功能 | 鉴权 | 对应需求 |
|---|---|---|---|---|
| POST | `/api/auth/register` | 邮箱注册（密码强度校验、发验证邮件） | 无（限流） | F-05 |
| POST | `/api/auth/login` | 登录（失败锁定、返回 Token） | 无（限流） | F-05 |
| POST | `/api/auth/logout` | 登出（吊销 Token） | 登录 | F-05 |
| GET | `/api/me` | 查询当前用户资料 | 登录 | C-05 |
| PATCH | `/api/me` | 更正资料 | 登录 | C-05/C-06 |
| GET | `/api/me/data-export` | 数据导出（可携带权） | 登录 + 审计 | C-05/C-06 |
| DELETE | `/api/me` | 注销/删除（软删→30天硬删） | 登录 + 审计 | C-05/C-06 |
| POST | `/api/me/restrict` | 限制/反对处理 | 登录 | C-06 |
| POST | `/api/consent` | 记录 Cookie 同意 | 匿名/登录 | C-08 |
| POST | `/api/consent/withdraw` | 撤回同意 | 登录 | C-08 |
| POST | `/api/privacy/do-not-sell` | CCPA 不出售标志 | 登录 | C-07 |
| GET | `/api/comments` | 评论列表（审核通过的） | 无 | F-06 |
| POST | `/api/comments` | 发表评论（敏感词/反垃圾） | 登录 | F-06 |
| POST | `/api/feedback` | 站内反馈（→ 工单 + 邮件通知） | 登录/匿名受限 | F-08 |
| GET | `/api/downloads/:id/checksum` | 下载校验和 | 无 | F-07 / S-11 |

- 统一响应格式：`{ code, data, message }`。
- 认证：JWT（HttpOnly + Secure + SameSite Cookie 承载 Refresh Token；Access Token 短时效）。
- 所有日期：ISO 8601 UTC。
- 所有写接口：CSRF Token 校验 + Origin/Referer 校验。

---

## 7. 文件清单与目录结构

```
flyteos-website/
├── .github/
│   ├── workflows/
│   │   ├── ci.yml                      # 构建 + SAST + 依赖扫描 + 密钥扫描
│   │   └── deploy.yml                  # 构建产物上传 COS + CDN 刷新
│   └── BRANCH_PROTECTION.md            # main 分支保护规则说明（S-10）
├── frontend/
│   ├── index.html                      # 入口 + CSP meta（如需要）
│   ├── package.json                    # 依赖声明
│   ├── vite.config.ts
│   ├── tailwind.config.ts
│   ├── tsconfig.json
│   ├── src/
│   │   ├── main.tsx
│   │   ├── App.tsx
│   │   ├── i18n/
│   │   │   ├── index.ts                # i18n 初始化（预留多语言 F-13）
│   │   │   ├── zh.json
│   │   │   └── en.json
│   │   ├── pages/
│   │   │   ├── Home.tsx                # 首页（导航/Hero/特性/GitHub入口）
│   │   │   ├── Docs.tsx                # 文档中心 F-10
│   │   │   ├── Downloads.tsx           # 下载 F-07
│   │   │   ├── Services.tsx            # 增值服务/企业/教育/硬件 F-11
│   │   │   ├── Feedback.tsx            # 反馈 F-08
│   │   │   ├── Auth.tsx                # 注册/登录 F-05
│   │   │   ├── Account.tsx             # 数据主体权利入口 C-05/C-06
│   │   │   └── legal/
│   │   │       ├── Privacy.tsx         # 隐私政策 C-13
│   │   │       ├── Terms.tsx           # 用户协议 C-13
│   │   │       └── CookiePolicy.tsx    # Cookie 政策 C-13
│   │   ├── components/
│   │   │   ├── Layout.tsx
│   │   │   ├── Footer.tsx              # 备案号/合规入口常驻
│   │   │   ├── CookieBanner.tsx        # Cookie 同意 C-08
│   │   │   ├── LanguageSwitch.tsx      # 中英切换 F-03
│   │   │   └── CommentSection.tsx      # 评论 F-06
│   │   ├── lib/
│   │   │   ├── api.ts                  # API 客户端（CSRF Token 注入）
│   │   │   └── sanitize.ts             # DOMPurify 封装
│   │   └── styles/globals.css
│   └── public/
│       ├── downloads/                  # SDK/文档/安装包（含 .sha256 校验和）
│       └── beian-config.json           # ICP/公安备案号配置
├── backend/
│   ├── package.json
│   ├── tsconfig.json
│   ├── src/
│   │   ├── index.ts                    # Fastify 入口
│   │   ├── app.ts                      # 中间件注册（安全头/CORS/限流/CSRF）
│   │   ├── config.ts                   # 环境变量读取
│   │   ├── middleware/
│   │   │   ├── securityHeaders.ts      # 安全响应头 + CSP（S-05/S-12）
│   │   │   ├── rateLimit.ts            # 速率限制（S-03）
│   │   │   ├── csrf.ts                 # CSRF Token（S-05）
│   │   │   └── auth.ts                 # JWT 鉴权 + RBAC（S-07）
│   │   ├── routes/
│   │   │   ├── auth.ts                 # 注册/登录/登出
│   │   │   ├── me.ts                   # 查询/更正/导出/删除/限制
│   │   │   ├── consent.ts              # Cookie 同意/撤回
│   │   │   ├── comments.ts             # 评论 + 审核
│   │   │   ├── feedback.ts             # 反馈
│   │   │   └── downloads.ts            # 校验和
│   │   ├── models/
│   │   │   ├── user.ts
│   │   │   ├── comment.ts
│   │   │   ├── auditLog.ts
│   │   │   └── cookieConsent.ts
│   │   ├── services/
│   │   │   ├── crypto.ts               # Argon2id + AES-GCM + KMS 信封
│   │   │   ├── audit.ts                # 链式哈希审计日志
│   │   │   ├── mailer.ts               # 邮件（验证/通知）
│   │   │   └── moderation.ts           # 敏感词/反垃圾
│   │   └── db/
│   │       ├── schema.sql              # 4 张表 DDL
│   │       └── migrations/             # 版本化迁移
│   └── .env.example                    # 环境变量样例（不含真实值）
├── infra/
│   ├── dns/
│   │   └── dnssec-config.md            # DNSSEC/解析/证书配置说明
│   ├── cdn/
│   │   └── edgeone-config.md           # CDN/WAF/DDoS/速率限制配置基线
│   ├── nginx/
│   │   └── security-headers.conf       # 源站安全头与 TLS 配置
│   ├── waf/
│   │   └── waf-rules.md                # WAF 自定义规则清单
│   ├── backup/
│   │   └── backup-policy.md            # 3-2-1 备份与恢复演练方案
│   └── compliance/
│       ├── data-flow.md                # 数据流向与跨境传输说明 C-09
│       ├── third-party-notices.md      # 第三方许可证 C-11
│       └── dsr-runbook.md              # 数据主体请求响应流程 C-05/C-06
├── docs/
│   ├── legal/                          # 三份法律文本（版本化）
│   │   ├── terms.md
│   │   ├── privacy.md
│   │   └── cookie-policy.md
│   ├── website-security-architecture.md   # 本文档
│   └── ...
└── README.md
```

---

## 8. 实施任务列表（有序 · 含依赖 · 优先级 · 预估工作量）

> 遵循「按模块/层次分组、每任务≥3 个文件、总计 ≤5 个任务、依赖尽量短」的原则。备案为并行关键路径，不编码但纳入 T01/T05 协调。

| 任务 | 名称 | 源文件（关键） | 依赖 | 优先级 | 预估工作量 |
|---|---|---|---|---|---|
| **T01** | 项目基础设施与合规启动 | `frontend/{package.json,vite.config.ts,tailwind.config.ts,tsconfig.json,index.html,src/main.tsx,src/App.tsx}`、`backend/{package.json,tsconfig.json,src/index.ts,src/config.ts,.env.example}`、`infra/dns/dnssec-config.md`、`infra/cdn/edgeone-config.md`、启动 ICP/公安备案 | — | P0 | 5–7 人日（备案等待不计入） |
| **T02** | 数据层与后端核心 API | `backend/src/db/schema.sql`、`models/{user,comment,auditLog,cookieConsent}.ts`、`routes/{auth,me,consent,comments,feedback,downloads}.ts`、`services/{crypto,audit,mailer,moderation}.ts`、`middleware/{securityHeaders,csrf,auth,rateLimit}.ts` | T01 | P0 | 8–10 人日 |
| **T03** | 前端页面与合规入口 | `frontend/src/pages/**`（Home/Docs/Downloads/Services/Feedback/Auth/Account/legal/*）、`components/{Layout,Footer,CookieBanner,LanguageSwitch,CommentSection}.tsx`、`i18n/{index,zh,en}.ts`、`lib/{api,sanitize}.ts`、`public/beian-config.json` | T01 | P0 | 7–9 人日 |
| **T04** | 安全加固与供应链 | `infra/nginx/security-headers.conf`、`infra/waf/waf-rules.md`、`infra/backup/backup-policy.md`、`.github/workflows/{ci,deploy}.yml`、`.github/BRANCH_PROTECTION.md`、`backend/src/middleware/{securityHeaders,csrf}.ts`（联调） | T01, T02 | P0 | 4–6 人日 |
| **T05** | 合规落地与集成联调 | `infra/compliance/{data-flow,third-party-notices,dsr-runbook}.md`、`docs/legal/*`、`frontend/src/components/Footer.tsx`（备案号联调）、全链路集成 + 渗透测试配合 | T02, T03, T04 | P0 | 5–7 人日 |

**关键路径提示：** T01 中「域名拍板 → 启动备案」是整体最长周期项，须在 T01 启动当天并行发起；T05 的渗透测试（S-14）须在上线前完成且高危/严重=0。

### 任务依赖关系图

```mermaid
graph LR
    T01[T01 基础设施+合规启动] --> T02[T02 数据层与后端API]
    T01 --> T03[T03 前端页面与合规入口]
    T01 --> T04[T04 安全加固与供应链]
    T02 --> T05[T05 合规落地与集成联调]
    T03 --> T05
    T04 --> T05
    T02 -.联调.-> T04
```

---

## 9. 依赖包 / 服务清单

### 9.1 前端依赖

| 包 | 用途 |
|---|---|
| `react` / `react-dom` | UI 框架 |
| `@mui/material` / `@emotion/react` | 组件库 |
| `tailwindcss` / `postcss` / `autoprefixer` | 原子化 CSS |
| `react-router-dom` | 路由（含 i18n 路径） |
| `i18next` / `react-i18next` | 双语 i18n（预留多语言） |
| `dompurify` | 富文本 XSS 清洗 |
| `vite` / `typescript` | 构建工具链 |

### 9.2 后端依赖

| 包 | 用途 |
|---|---|
| `fastify` / `typescript` | API 框架 |
| `prisma`（或 `typeorm`）+ `mysql2` | ORM + 数据库驱动 |
| `argon2` | 密码哈希（Argon2id） |
| `jsonwebtoken` / `jose` | JWT 认证 |
| `zod` | 输入参数校验 |
| `nodemailer`（或腾讯云 SES SDK） | 邮件发送 |
| `helmet` | 安全响应头（或自研中间件） |

### 9.3 云服务与第三方服务

| 服务 | 用途 | 对应需求 |
|---|---|---|
| 腾讯云 EdgeOne（CDN + WAF + DDoS） | 边缘加速与防护 | F-04 / S-02 / S-03 |
| 腾讯云 SSL | 证书签发与自动续期 | S-01 |
| 腾讯云 COS | 静态托管 + 下载 + 备份 | F-07 / S-08 |
| 腾讯云 TDSQL-C / MySQL | 区域化数据库 | 数据层 |
| 腾讯云 KMS | 密钥管理 | S-06 |
| 腾讯云 CLB | 负载均衡 | 拓扑 |
| 腾讯云 DNS + DNSSEC | 权威解析 | 第 3 节 |
| 腾讯云企业邮箱 / SES | 验证与通知邮件 | F-05 |
| Snyk / Dependabot / gitleaks | 依赖扫描与密钥扫描 | S-10 |
| 评论审核服务（敏感词库/接入第三方） | 反垃圾与敏感词 | F-06 |

---

## 10. 共享知识（跨文件约定）

| 类别 | 约定 |
|---|---|
| 命名规范 | TS/JS 用 `camelCase`；DB 字段用 `snake_case`；环境变量/常量用 `UPPER_SNAKE_CASE`；文件名用 `kebab-case` |
| API 响应格式 | 统一 `{ code, data, message }`；错误码分段（4xx 客户端 / 5xx 服务端） |
| 认证 | JWT，Access Token 短时效（15 分钟），Refresh Token HttpOnly + Secure + SameSite Cookie；登出吊销 |
| 日期时间 | 统一 ISO 8601 UTC 存储与传输；前端按 locale 展示 |
| 环境变量 | 客户端仅 `VITE_` 前缀且非敏感；密钥仅在服务端，通过 `.env` 注入且不入库；`.env.example` 提供样例 |
| 密钥管理 | 密钥不落代码/配置/Git；由 KMS 托管；CI 集成密钥扫描；`.gitignore` 覆盖 `.env*` |
| 安全编码 | 禁止字符串拼接 SQL；用户输入一律 zod 校验；富文本必须 DOMPurify；写操作必带 CSRF Token |
| 安全响应头 | 由后端中间件统一注入，前端不重复设置；CSP 哈希随构建生成 |
| 日志 | 结构化 JSON 日志；敏感字段（密码/令牌/明文邮箱）脱敏；审计日志链式哈希 |
| 双语 | 所有用户可见文案走 i18n（`zh.json` / `en.json`），禁止硬编码中文；备案号走配置 |
| 合规文本 | 三份法律文本版本化，更新需重新征求 Cookie 同意 |

---

## 11. 风险与待明确事项

### 11.1 架构层面风险

| # | 风险 | 影响 | 缓解措施 |
|---|---|---|---|
| R1 | 备案周期不可控（1–20 工作日） | 阻断「六月正规上线」 | T01 当天启动备案；备案未完成前用海外入口过渡，不对外宣称「国内正规站」 |
| R2 | 双域/双区增加运维与合规复杂度 | 配置错误导致数据跨境违规 | 区域化存储 + 书面数据流向说明；上线前专项校验 `data_region` 路由 |
| R3 | 捐赠/支付一旦上线触发资质升级 | ICP 经营许可 + 等保三级 + 支付合规 | 首期明确暂缓支付（A3）；架构预留但不开通 |
| R4 | CSP 与第三方脚本冲突导致功能异常 | 页面脚本被拦截 | 构建时生成哈希并纳入 CI；预发布环境验证 CSP 报告模式 |
| R5 | 数据导出/删除接口被滥用 | 越权导出他人数据 | 强鉴权 + 只操作本人数据 + 审计日志 + 限流 |
| R6 | 供应链投毒 | 依赖被植入恶意代码 | SRI + 锁文件 + 依赖扫描 + 分支保护 + 制品校验和 |

### 11.2 需董事长进一步决策的点

| # | 决策项 | 本设计假设 | 需确认 |
|---|---|---|---|
| D1 | 域名最终选择（A1） | `.com` 主 + `.cn`/`.org` 防御 | 是否改用 `.io`；预算 |
| D2 | 服务器区域（A2） | 国内腾讯云 + 海外 CDN 双线 | 是否接受双线运维成本 |
| D3 | 互动范围（A3） | 注册+评论+下载+反馈，暂缓支付 | 是否首期即开通支付/在线交易 |
| D4 | 等保定级（A4） | 二级 | 是否直接定三级 |
| D5 | 跨境数据路径（A6 / Q5） | 区域化存储 + 不主动同步 | 欧盟/加州用户数据具体存储地与合同方案 |
| D6 | 合规文本法律审核（Q8） | 建议律师审核定稿 | 是否聘请外部律师（尤其 GDPR/PIPL 跨境条款） |
| D7 | 商标与素材授权（Q7） | 尽快检索注册 + 许可证清单 | 预算与时间 |

---

> 附：类图与时序图分别见 `docs/class-diagram.mermaid`、`docs/sequence-diagram.mermaid`。
