'use strict';
/* 自测修复草案：部署版 Node/Express 后端的通用加固片段（按实际路由名适配后合入）
 * 对应发现：F-04 异常信息泄露 / F-05 请求体上限与限流 / 登录入参类型校验 / F-06 响应头
 * 说明：部署版后端源码不在本仓库（见 F-01），本文件为可直接搬用的最小改动片段
 */

// 1) 基础安全响应头（nginx 已统一配置时可不重复）
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-store');
  next();
});

// 2) JSON 请求体上限（必须放在所有路由之前；登录接口 64kb 足够）
app.use(express.json({ limit: '64kb' }));

// 3) 登录入参先做类型/长度校验，再进数据库；对象/数组一律拒绝，避免 sqlite 命名参数异常被回显
function parseLoginBody(body) {
  const { username, password } = body || {};
  if (typeof username !== 'string' || typeof password !== 'string') return null;
  if (!username || !password || username.length > 64 || password.length > 128) return null;
  return { username, password };
}
// 路由内用法：
// const cred = parseLoginBody(req.body);
// if (!cred) return res.status(400).json({ error: '账号或密码不合法' });

// 4) 登录 IP 级限流（示例阈值：10 分钟窗口最多 30 次失败；账号级 5 次锁定沿用业务实现）
const ipFails = new Map();
const IP_WINDOW_MS = 10 * 60 * 1000;
const IP_MAX_FAILS = 30;
function ipBlocked(ip) {
  const r = ipFails.get(ip);
  return !!(r && r.until > Date.now());
}
function noteLoginFail(ip) {
  const now = Date.now();
  const r = ipFails.get(ip);
  const cur = r && (now - r.since) <= IP_WINDOW_MS ? r : { count: 0, since: now, until: 0 };
  cur.count += 1;
  if (cur.count >= IP_MAX_FAILS) cur.until = now + IP_WINDOW_MS;
  ipFails.set(ip, cur);
}

// 5) 统一 404 / 错误出口：只返回通用文案，绝不回显 err.message（放在所有路由之后）
app.use((req, res) => res.status(404).json({ error: '接口不存在' }));
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: '请求体过大' });
  if (err && (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400))) {
    return res.status(400).json({ error: '请求体不是合法 JSON' });
  }
  console.error('[GSYS] 内部错误', req.method, req.path, err && err.message); // 细节只进服务端日志
  if (res.headersSent) return next(err);
  res.status(500).json({ error: '服务内部错误' });
});

// 6) 部署一致性：部署脚本注入 GSYS_BUILD_SHA=$(git rev-parse HEAD)，由 /api/health 或受保护 /api/version 返回
// const BUILD_SHA = process.env.GSYS_BUILD_SHA || 'unset';
// res.json({ ok: true, service: 'GSYS', version: '0.2.1', build: BUILD_SHA });
