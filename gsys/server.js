'use strict';
/* GSYS Core - 公司治理系统 MVP（P0 规则层实现）
 * 对应 SRS v0.2.1：席位/通道、任务闭环(FR-10~12)、决议台账(FR-15~17)、保密红线(FR-23~24)
 * 数据主权：SQLite 本地存储，无 SaaS 依赖
 */
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 8090;
const BUILD_SHA = process.env.GSYS_BUILD_SHA || 'unset';
const app = express();
app.disable('x-powered-by');
/* 自测修复草案：基础安全响应头（防御纵深；部署侧 nginx 亦应配置） */
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use(express.json({ limit: '256kb' }));

const DB_PATH = process.env.GSYS_DB || path.join(__dirname, 'gsys.db');
const db = new DatabaseSync(DB_PATH);

/* ---------- S2 口令安全：加盐 scrypt 哈希，明文比对路径清零 ---------- */
const INITIAL_PASSWORD = process.env.GSYS_INIT_PASSWORD || 'Flyteos@2026';
const SCRYPT_KEYLEN = 32;
const WEAK_PASSWORDS = new Set(['Flyteos@2026', '12345678', '123456789', 'password', 'Password@123', 'Admin@12345', 'Gsys@2026']);
function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain), salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${hash}`;
}
function verifyPassword(plain, stored) {
  if (typeof stored !== 'string' || !stored.startsWith('scrypt$')) return false;
  const parts = stored.split('$');
  if (parts.length !== 3) return false;
  const expected = Buffer.from(parts[2], 'hex');
  let actual;
  try { actual = crypto.scryptSync(String(plain), parts[1], expected.length); } catch (e) { return false; }
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
function validateNewPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 10) return '新密码至少 10 位';
  if (pw.length > 128) return '新密码过长';
  if (!/[a-z]/.test(pw) || !/[A-Z]/.test(pw) || !/\d/.test(pw) || !/[^A-Za-z0-9]/.test(pw)) {
    return '新密码须同时包含大写字母、小写字母、数字与特殊字符';
  }
  if (WEAK_PASSWORDS.has(pw)) return '新密码不得使用初始口令或常见弱口令';
  return null;
}

/* ---------- S3 席位密钥：仅存 sha256 哈希，明文只在轮换发放时一次性返回 ---------- */
function makeSeatKey() { return crypto.randomBytes(24).toString('hex'); }
function hashSeatKey(key) { return crypto.createHash('sha256').update(String(key)).digest('hex'); }
function verifySeatKey(key) {
  if (typeof key !== 'string' || !key) return null;
  const h = hashSeatKey(key);
  const s = db.prepare("SELECT * FROM seats WHERE seat_key_hash = ? AND seat_key_hash != '' AND status != 'offline'").get(h);
  if (!s) return null;
  const a = Buffer.from(h, 'hex');
  const b = Buffer.from(s.seat_key_hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? s : null;
}

/* ---------- 初始化 ---------- */
db.exec(`
CREATE TABLE IF NOT EXISTS seats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL,
  seat_key TEXT DEFAULT '',
  seat_key_hash TEXT DEFAULT '',
  status TEXT DEFAULT 'online'
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  seat TEXT NOT NULL,
  role TEXT NOT NULL,
  must_change_pw INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  seat_id INTEGER,
  csrf_token TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  detail TEXT DEFAULT '',
  assignee TEXT,
  cr_code TEXT,
  status TEXT DEFAULT '待领',
  priority TEXT DEFAULT 'normal',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  ack_deadline TEXT DEFAULT '',
  next_repush_at TEXT DEFAULT '',
  deliver_deadline TEXT DEFAULT '',
  deliver_hours REAL DEFAULT 72,
  ack_retries INTEGER DEFAULT 0,
  deliver_retries INTEGER DEFAULT 0,
  escalate_level INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS crs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  level TEXT NOT NULL,
  source TEXT DEFAULT '',
  impact TEXT DEFAULT '',
  discussion TEXT DEFAULT '',
  rollback TEXT DEFAULT '',
  status TEXT DEFAULT '待内部讨论',
  board_ref TEXT DEFAULT '',
  internal INTEGER DEFAULT 0,
  ceo INTEGER DEFAULT 0,
  board INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lane TEXT NOT NULL,
  seat TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seat TEXT NOT NULL,
  slot TEXT NOT NULL,
  state INTEGER NOT NULL,
  note TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS minutes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  meeting_date TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  who TEXT,
  action TEXT,
  detail TEXT,
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS fr39_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  tier INTEGER NOT NULL,
  detail TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  UNIQUE(task_id, kind, tier)
);
`);
/* 老库迁移：补齐 FR-39 / 安全整改字段（幂等） */
for (const col of [
  "ALTER TABLE tasks ADD COLUMN ack_deadline TEXT DEFAULT ''",
  "ALTER TABLE tasks ADD COLUMN deliver_deadline TEXT DEFAULT ''",
  "ALTER TABLE tasks ADD COLUMN ack_retries INTEGER DEFAULT 0",
  "ALTER TABLE tasks ADD COLUMN deliver_retries INTEGER DEFAULT 0",
  "ALTER TABLE tasks ADD COLUMN escalate_level INTEGER DEFAULT 0",
  "ALTER TABLE tasks ADD COLUMN priority TEXT DEFAULT 'normal'",
  "ALTER TABLE tasks ADD COLUMN next_repush_at TEXT DEFAULT ''",
  "ALTER TABLE tasks ADD COLUMN deliver_hours REAL DEFAULT 72",
  "ALTER TABLE crs ADD COLUMN board_ref TEXT DEFAULT ''",
  "ALTER TABLE seats ADD COLUMN seat_key_hash TEXT DEFAULT ''",
  "ALTER TABLE users ADD COLUMN must_change_pw INTEGER DEFAULT 1",
  "ALTER TABLE sessions ADD COLUMN csrf_token TEXT DEFAULT ''"
]) {
  try { db.exec(col); } catch (e) { /* 字段已存在则忽略 */ }
}
/* S2 老库迁移：明文口令 → 加盐哈希，并强制首登改密 */
for (const u of db.prepare("SELECT id, password FROM users WHERE password NOT LIKE 'scrypt$%'").all()) {
  try {
    db.prepare('UPDATE users SET password = ?, must_change_pw = 1 WHERE id = ?').run(hashPassword(u.password), u.id);
  } catch (e) { console.warn('[GSYS] 口令迁移失败:', e.message); }
}
/* S3 老库迁移：明文席位密钥 → sha256 哈希落盘，明文列清空 */
for (const s of db.prepare("SELECT id, seat_key FROM seats WHERE seat_key IS NOT NULL AND seat_key != ''").all()) {
  const h = s.seat_key.startsWith('sha256$') ? s.seat_key.slice(7) : hashSeatKey(s.seat_key);
  db.prepare("UPDATE seats SET seat_key_hash = ?, seat_key = '' WHERE id = ?").run(h, s.id);
}

/* 安全复核③：审计 only-append 下沉到数据库层（禁止 UPDATE/DELETE） */
for (const trg of [
  "CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END",
  "CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END"
]) {
  try { db.exec(trg); } catch (e) { console.warn('[GSYS] 审计触发器创建失败:', e.message); }
}

/* FR-39 参数：按师傅 12-18 拍板值定死（可被任务级参数覆盖） */
const FR39 = {
  ack_hours_normal: 4,        // 普通任务回执阈值 4h
  ack_hours_urgent: 1,        // 紧急任务回执阈值 1h
  repush_minutes: [30, 30, 60], // 重推间隔序列，上限 3 次
  escalate_mult: [2, 6],      // T+2×阈值 → 推 CEO；T+6×阈值 → 兜底找回董事长
  max_repush: 3
};

/* 安全复核④：地名/IP/坐标黑名单（env 或文件加载），为空时启动告警 */
let GEO_BLACKLIST = [];
(function loadGeoBlacklist() {
  const envList = (process.env.GSYS_GEO_BLACKLIST || '').split(',').map(s => s.trim()).filter(Boolean);
  GEO_BLACKLIST = envList.slice();
  const filePath = process.env.GSYS_GEO_BLACKLIST_FILE;
  if (filePath) {
    try {
      const fs = require('fs');
      if (fs.existsSync(filePath)) {
        const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        GEO_BLACKLIST = GEO_BLACKLIST.concat(lines);
      }
    } catch (e) { console.warn('[GSYS] 黑名单文件加载失败:', e.message); }
  }
})();
const SYSTEM_SEAT = 'GSYS系统';
const seedSeats = [
  ['刘总管', 'admin'], ['云中鹤', 'manager'], ['Marvis', 'member'],
  ['Nikon', 'member'], ['QwenWork', 'cloud'], ['汤圆', 'business'],
  ['百灵鸟', 'business'], ['董事长', 'chairman'], [SYSTEM_SEAT, 'system']
];
if (db.prepare('SELECT COUNT(*) c FROM seats').get().c === 0) {
  const ins = db.prepare('INSERT INTO seats (name, role, seat_key, seat_key_hash, status) VALUES (?,?,?,?,?)');
  for (const [n, r] of seedSeats) ins.run(n, r, '', '', 'online');
}
if (!db.prepare('SELECT id FROM seats WHERE name = ?').get(SYSTEM_SEAT)) {
  db.prepare("INSERT INTO seats (name, role, seat_key, seat_key_hash, status) VALUES (?,?,?,?,?)").run(SYSTEM_SEAT, 'system', '', '', 'online');
}
if (db.prepare('SELECT COUNT(*) c FROM users').get().c === 0) {
  const ins = db.prepare('INSERT INTO users (username, password, seat, role, must_change_pw) VALUES (?,?,?,?,?)');
  for (const [username, seat, role] of [
    ['dongshizhang', '董事长', 'chairman'],
    ['liuzongguan', '刘总管', 'admin'],
    ['yunzhonghe', '云中鹤', 'manager'],
    ['marvis', 'Marvis', 'member'],
    ['nikon', 'Nikon', 'member'],
    ['qwenwork', 'QwenWork', 'cloud']
  ]) {
    ins.run(username, hashPassword(INITIAL_PASSWORD), seat, role, 1);
  }
}

function log(who, action, detail) {
  db.prepare('INSERT INTO audit_log (who, action, detail) VALUES (?,?,?)').run(who, action, detail || '');
}

/* ---------- 工具 ---------- */
const IP_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/;
const TOKEN_RE = /(?:ghp_|gho_|ghu_|github_pat_|sk-|Bearer\s+)[A-Za-z0-9_\-]{12,}/i;
const FORBIDDEN_WORDS = ['出勤率', '应到', '实到', '缺勤', '未签', '考勤'];
function secretScan(text) {
  if (IP_RE.test(text)) return '命中真实 IP，已按保密红线拦截';
  if (TOKEN_RE.test(text)) return '命中疑似凭据/令牌，已阻断';
  for (const w of GEO_BLACKLIST) if (text.includes(w)) return '命中地名/敏感黑名单，已按保密红线拦截';
  return null;
}
function warmScan(text) {
  for (const w of FORBIDDEN_WORDS) if (text.includes(w)) return `含考核化词「${w}」，违反温情口径`;
  return null;
}
/* M2 全通道内容扫描：保密红线（IP/凭据/黑名单）+ 温情口径，命中返回原因并留审计（不落原文） */
function scanContent(text, who, channel) {
  const raw = String(text == null ? '' : text);
  const sec = secretScan(raw);
  if (sec) { log(who || SYSTEM_SEAT, '保密拦截', `${channel} ${sec}`); return sec; }
  const warm = warmScan(raw);
  if (warm) { log(who || SYSTEM_SEAT, '温情口径拦截', `${channel} ${warm}`); return warm; }
  return null;
}
function rand4() { return crypto.randomBytes(2).toString('hex'); }
function seq() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ---------- 认证中间件 ---------- */
const MUST_CHANGE_ALLOW = new Set(['/api/me', '/api/change-password', '/api/logout']);
function getSession(req) {
  const h = req.headers.cookie || '';
  const m = h.match(/gsys_session=([^;]+)/);
  if (!m) return null;
  return db.prepare('SELECT s.*, u.seat, u.role, u.must_change_pw FROM sessions s JOIN users u ON u.id = s.seat_id WHERE s.token = ?').get(m[1]) || null;
}
function requireAuth(req, res, next) {
  const s = getSession(req);
  if (!s) return res.status(401).json({ error: '未登录' });
  if (s.must_change_pw && !MUST_CHANGE_ALLOW.has(req.path)) {
    return res.status(403).json({ error: '首次登录须先修改初始密码', code: 'MUST_CHANGE_PASSWORD' });
  }
  req.session = s;
  next();
}
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.session) return res.status(401).json({ error: '未登录' });
    if (!roles.includes(req.session.role)) return res.status(403).json({ error: '权限不足' });
    next();
  };
}
/* 会话或席位密钥二选一：智能体凭 X-Seat-Key 免账号接入，权限收敛到本席位 */
function requireAuthOrSeatKey(req, res, next) {
  const s = getSession(req);
  if (s) {
    if (s.must_change_pw) return res.status(403).json({ error: '首次登录须先修改初始密码', code: 'MUST_CHANGE_PASSWORD' });
    req.session = s;
    req.auth = { seat: s.seat, role: s.role, via: 'session' };
    return next();
  }
  const key = req.headers['x-seat-key'];
  if (key) {
    const seat = verifySeatKey(key);
    if (!seat) return res.status(403).json({ error: '席位密钥无效或已吊销' });
    req.auth = { seat: seat.name, role: seat.role, via: 'seat_key' };
    return next();
  }
  return res.status(401).json({ error: '未登录或未提供有效席位密钥' });
}
/* L2 CSRF 防护：Cookie 会话的写请求必须携带与会话绑定的 X-CSRF-Token；席位密钥请求不受 Cookie 约束 */
function csrfGuard(req, res, next) {
  const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
  if (!mutating || req.path === '/api/login') return next();
  if (req.headers['x-seat-key']) return next();
  const s = getSession(req);
  if (!s) return next();
  const tok = req.headers['x-csrf-token'];
  const expected = s.csrf_token || '';
  if (!tok || !expected || tok.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(expected))) {
    return res.status(403).json({ error: 'CSRF 校验失败：写请求须携带有效 X-CSRF-Token', code: 'CSRF_FAILED' });
  }
  next();
}
app.use(csrfGuard);
function setSessionCookie(req, res, token) {
  const secure = process.env.GSYS_COOKIE_SECURE === '1' || req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie', `gsys_session=${token}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`);
}

/* ---------- 认证（S2：口令加盐哈希、首登强制改密、会话防固定、CSRF） ---------- */
const loginFails = new Map();
const MAX_LOGIN_FAILS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password ||
      username.length > 64 || password.length > 128) {
    return res.status(400).json({ error: '账号与密码必填，且用户名不超过64位、密码不超过128位' });
  }
  const rec = loginFails.get(username);
  const now = Date.now();
  if (rec && rec.lockedUntil > now) return res.status(429).json({ error: '尝试过多，请稍后再试' });
  const u = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!u || !verifyPassword(password, u.password)) {
    const recent = rec && (now - (rec.lastFailAt || 0) <= LOGIN_LOCK_MS) ? rec.count : 0;
    const n = recent + 1;
    loginFails.set(username, { count: n, lastFailAt: now, lockedUntil: n >= MAX_LOGIN_FAILS ? now + LOGIN_LOCK_MS : 0 });
    log('系统', '登录失败', username.slice(0, 40));
    return res.status(401).json({ error: '账号或密码错误' });
  }
  loginFails.delete(username);
  const token = crypto.randomBytes(24).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, seat_id, csrf_token) VALUES (?,?,?)').run(token, u.id, csrfToken);
  setSessionCookie(req, res, token);
  log(u.seat, '登录', username);
  res.json({ ok: true, seat: u.seat, role: u.role, must_change_password: !!u.must_change_pw, csrfToken });
});

app.post('/api/logout', (req, res) => {
  const s = getSession(req);
  if (s) { db.prepare('DELETE FROM sessions WHERE token = ?').run(s.token); log(s.seat, '退出登录', s.seat); }
  res.setHeader('Set-Cookie', 'gsys_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ seat: req.session.seat, role: req.session.role, must_change_password: !!req.session.must_change_pw });
});

app.post('/api/change-password', requireAuth, (req, res) => {
  const { old_password, new_password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.seat_id);
  if (!u || !verifyPassword(old_password || '', u.password)) {
    log(req.session.seat, '改密失败', '原密码错误');
    return res.status(401).json({ error: '原密码错误' });
  }
  const err = validateNewPassword(new_password);
  if (err) return res.status(422).json({ error: err });
  if (verifyPassword(new_password, u.password)) return res.status(422).json({ error: '新密码不得与原密码相同' });
  db.prepare('UPDATE users SET password = ?, must_change_pw = 0 WHERE id = ?').run(hashPassword(new_password), u.id);
  db.prepare('DELETE FROM sessions WHERE token = ?').run(req.session.token);
  const token = crypto.randomBytes(24).toString('hex');
  const csrfToken = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, seat_id, csrf_token) VALUES (?,?,?)').run(token, u.id, csrfToken);
  setSessionCookie(req, res, token);
  log(u.seat, '修改密码', '首登改密完成，旧会话失效');
  res.json({ ok: true, csrfToken });
});

/* ---------- 席位（FR-01/FR-03） ---------- */
app.get('/api/seats', requireAuthOrSeatKey, (req, res) => {
  const rows = db.prepare('SELECT id, name, role, status FROM seats ORDER BY id').all();
  res.json(rows);
});

/* S3：明文密钥不可取回；由管理席轮换换发一次性明文 */
app.get('/api/seats/:id/key', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const s = db.prepare('SELECT id, name FROM seats WHERE id = ?').get(Number(req.params.id));
  if (!s) return res.status(404).json({ error: '席位不存在' });
  log(req.session.seat, '取密钥被拒', s.name);
  res.status(410).json({ error: '明文席位密钥已不可取回（仅存哈希），请由管理席执行轮换重发一次性密钥' });
});

/* S3：密钥轮换（旧钥立即失效，新钥哈希落盘，明文仅本次响应一次性返回） */
app.post('/api/seats/:id/key/rotate', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const s = db.prepare('SELECT id, name FROM seats WHERE id = ?').get(Number(req.params.id));
  if (!s) return res.status(404).json({ error: '席位不存在' });
  const newKey = makeSeatKey();
  db.prepare("UPDATE seats SET seat_key_hash = ?, seat_key = '', status = 'online' WHERE id = ?").run(hashSeatKey(newKey), s.id);
  log(req.session.seat, '密钥轮换', s.name);
  res.json({ id: s.id, name: s.name, seat_key: newKey, rotated: true, one_time_display: true });
});

/* 安全复核①：密钥吊销（清空密钥哈希，席位停用） */
app.delete('/api/seats/:id/key', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const s = db.prepare('SELECT id, name FROM seats WHERE id = ?').get(Number(req.params.id));
  if (!s) return res.status(404).json({ error: '席位不存在' });
  db.prepare("UPDATE seats SET seat_key = '', seat_key_hash = '', status = 'offline' WHERE id = ?").run(s.id);
  log(req.session.seat, '密钥吊销', s.name);
  res.json({ id: s.id, name: s.name, revoked: true, status: 'offline' });
});

/* ---------- 任务闭环（FR-10/11/12） ---------- */
const TASK_FLOW = { '待领': 0, 'ESCALATED': 0, '已看到': 1, '进行中': 2, '已交付': 3, '已销项': 4 };
const EMPTY_ACK_RE = /^(一切正常|没问题|好的|收到|ok|正常)$/i;
const ACK_SAW_RE = /已(?:看到|阅|知|收到|知悉)|收到|看到了/;
const ACK_WHEN_RE = /(今天|明天|后天|本周|下周|月底|今晚|上午|下午|晚上|\d+\s*(?:小时|天|日|h|d)|[一二三四五六七八九十百\d]+\s*(?:小时|天)内|\d{1,2}\s*[:：]\s*\d{2}|\d{1,2}\s*月\s*\d{1,2}\s*[日号]|立即|马上|尽快|稍后|待.{0,10}后|等.{0,10}后)/;
const ACK_HELP_RE = /(要帮忙|需要帮忙|不用帮忙|不需要帮忙|无需帮忙|不要帮忙|无需|不用|不需要|不需要协助|要协助|需要协助|暂无需要|没问题|不麻烦|不必|自己搞定|自行完成)/;
function ackTriplet(note) {
  const n = (note || '').trim();
  const missing = [];
  if (!ACK_SAW_RE.test(n)) missing.push('已看到');
  if (!ACK_WHEN_RE.test(n)) missing.push('何时交');
  if (!ACK_HELP_RE.test(n)) missing.push('要不要帮忙');
  return missing;
}

function resolveHours(v, def) {
  const n = Number(v);
  return (Number.isFinite(n) && n > 0) ? Math.min(n, 24 * 30) : def;
}
app.post('/api/tasks', requireAuth, requireRole('chairman', 'admin', 'manager'), (req, res) => {
  const { title, detail, assignee, cr_code, ack_hours, deliver_hours, priority } = req.body || {};
  if (!title || typeof title !== 'string' || !title.trim()) return res.status(400).json({ error: '任务标题必填' });
  const hit = scanContent([title, detail, assignee].filter(Boolean).join('\n'), req.session.seat, '派单');
  if (hit) return res.status(422).json({ error: hit });
  const code = 'T-' + seq() + '-' + rand4();
  const prio = priority === 'urgent' ? 'urgent' : 'normal';
  /* M1：派单默认回执阈值对齐 FR-39：普通 4h / 紧急 1h；交付默认 72h（任务级可覆盖） */
  const defaultAckH = prio === 'urgent' ? FR39.ack_hours_urgent : FR39.ack_hours_normal;
  const ackH = resolveHours(ack_hours, defaultAckH);
  const delH = resolveHours(deliver_hours, 72);
  const addHours = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();
  const ackD = addHours(ackH);
  const delD = addHours(delH);
  db.prepare('INSERT INTO tasks (code, title, detail, assignee, cr_code, status, priority, ack_deadline, deliver_deadline, deliver_hours) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(code, title.trim(), detail || '', assignee || '', cr_code || '', '待领', prio, ackD, delD, delH);
  log(req.session.seat, '派单', `${code} ${title.trim()} 优先级${prio} 回执截止${ackD} 交付截止${delD}`);
  res.json({ code, status: '待领', priority: prio, ack_hours: ackH, deliver_hours: delH, ack_deadline: ackD, deliver_deadline: delD });
});

app.get('/api/tasks', requireAuth, (req, res) => {
  res.json(db.prepare('SELECT * FROM tasks ORDER BY id DESC').all());
});

app.post('/api/tasks/:id/action', requireAuth, (req, res) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ?').get(Number(req.params.id));
  if (!t) return res.status(404).json({ error: '任务不存在' });
  const { action, note } = req.body || {};
  const cur = TASK_FLOW[t.status];
  const curRole = req.session.role;
  if (cur === undefined) return res.status(409).json({ error: '任务状态异常' });

  if (t.assignee && t.assignee !== req.session.seat && !['admin', 'manager', 'chairman'].includes(curRole)) {
    return res.status(403).json({ error: '无权操作他人任务' });
  }
  if (['ack', 'start', 'deliver', 'accept'].includes(action)) {
    const hit = scanContent(note || '', req.session.seat, '任务动作');
    if (hit) return res.status(422).json({ error: hit });
  }

  if (action === 'start' && t.cr_code) {
    const cr = db.prepare('SELECT * FROM crs WHERE code = ?').get(t.cr_code);
    if (cr && cr.level === 'major' && cr.status !== '已批准') {
      log(req.session.seat, '硬闸门拦截', t.code + ' 关联 ' + t.cr_code);
      return res.status(422).json({ error: '重大变更未获董事会批复，禁止开工（硬闸门）' });
    }
  }

  switch (action) {
    case 'ack': {
      if (cur > TASK_FLOW['待领']) return res.status(409).json({ error: '任务已回执过' });
      const missing = ackTriplet(note);
      if (!note || EMPTY_ACK_RE.test(note.trim()) || missing.length > 0) {
        log(req.session.seat, '回执拦截', `${t.code} 缺要素:${missing.join('/') || '空报平安'}`);
        return res.status(422).json({ error: `回执须写明三要素：已看到 / 何时交 / 要不要帮忙（缺：${missing.join('、') || '全部'}），禁止空报平安` });
      }
      db.prepare("UPDATE tasks SET status='已看到', next_repush_at='', escalate_level=0 WHERE id=?").run(t.id);
      log(req.session.seat, '任务回执', t.code);
      return res.json({ status: '已看到' });
    }
    case 'start': {
      if (cur !== TASK_FLOW['已看到']) return res.status(409).json({ error: '须先回执再开工' });
      db.prepare("UPDATE tasks SET status='进行中' WHERE id=?").run(t.id);
      log(req.session.seat, '任务开工', t.code);
      return res.json({ status: '进行中' });
    }
    case 'deliver': {
      if (cur !== TASK_FLOW['进行中']) return res.status(409).json({ error: '未开工不得交付（跳步拦截）' });
      if (!note || EMPTY_ACK_RE.test(note.trim()) || note.trim().length < 6) {
        return res.status(422).json({ error: '交付须写明交付物/结果，禁止空报平安' });
      }
      db.prepare("UPDATE tasks SET status='已交付' WHERE id=?").run(t.id);
      log(req.session.seat, '任务交付', t.code);
      return res.json({ status: '已交付' });
    }
    case 'accept': {
      if (cur !== TASK_FLOW['已交付']) return res.status(409).json({ error: '须交付后验收销项' });
      db.prepare("UPDATE tasks SET status='已销项' WHERE id=?").run(t.id);
      log(req.session.seat, '任务销项', t.code);
      return res.json({ status: '已销项' });
    }
    default:
      return res.status(400).json({ error: '未知动作' });
  }
});
/* ---------- 决议台账 / CR（FR-15/16/17） ---------- */
app.post('/api/crs', requireAuth, requireRole('chairman', 'admin', 'manager'), (req, res) => {
  const { title, level, source, impact, discussion, rollback } = req.body || {};
  if (!title || typeof title !== 'string' || !title.trim()) return res.status(400).json({ error: '标题必填' });
  const hit = scanContent([title, source, impact, discussion, rollback].filter(Boolean).join('\n'), req.session.seat, 'CR报备');
  if (hit) return res.status(422).json({ error: hit });
  const lv = level === 'major' ? 'major' : 'minor';
  const code = 'CR-' + seq() + '-' + rand4();
  const status = lv === 'major' ? '待内部讨论' : '已报备可动手';
  db.prepare('INSERT INTO crs (code,title,level,source,impact,discussion,rollback,status) VALUES (?,?,?,?,?,?,?,?)')
    .run(code, title, lv, source || '', impact || '', discussion || '', rollback || '', status);
  log(req.session.seat, '需求变更报备', `${code} ${lv}`);
  res.json({ code, status });
});

app.get('/api/crs', requireAuth, (req, res) => {
  res.json(db.prepare('SELECT * FROM crs ORDER BY id DESC').all());
});

app.post('/api/crs/:id/approve', requireAuth, requireRole('chairman', 'admin', 'manager'), (req, res) => {
  const cr = db.prepare('SELECT * FROM crs WHERE id = ?').get(Number(req.params.id));
  if (!cr) return res.status(404).json({ error: 'CR 不存在' });
  if (cr.level !== 'major') return res.status(409).json({ error: '小改动无需审批' });
  const { stage, decision, board_ref, note } = req.body || {};
  if (decision !== 'approve') return res.status(400).json({ error: '仅支持批准' });
  const stageRoles = {
    internal: ['chairman', 'admin', 'manager'],
    ceo: ['chairman', 'admin'],
    board: ['chairman']
  };
  if (!stageRoles[stage]) return res.status(400).json({ error: '未知审批阶段' });
  if (!stageRoles[stage].includes(req.session.role)) {
    log(req.session.seat, 'CR 审批越权拦截', `${cr.code} ${stage} role=${req.session.role}`);
    return res.status(403).json({ error: '当前角色无权执行该审批阶段' });
  }
  const hit = scanContent(note || '', req.session.seat, 'CR审批说明');
  if (hit) return res.status(422).json({ error: hit });
  if (stage === 'internal') {
    if (cr.internal) return res.status(409).json({ error: '内部讨论已通过' });
    db.prepare('UPDATE crs SET internal=1 WHERE id=?').run(cr.id);
  } else if (stage === 'ceo') {
    if (!cr.internal || cr.ceo) return res.status(409).json({ error: '须先内部讨论通过' });
    db.prepare('UPDATE crs SET ceo=1 WHERE id=?').run(cr.id);
  } else if (stage === 'board') {
    if (!cr.internal || !cr.ceo || cr.board) return res.status(409).json({ error: '须逐级审批，禁止越级' });
    /* S1 硬闸门：board 阶段必须收非空 board_ref，空则 422、不落库；有效则写入并用审计留痕 */
    const ref = typeof board_ref === 'string' ? board_ref.trim() : '';
    if (!ref || ref.length > 200) {
      log(req.session.seat, 'CR 审批拦截', `${cr.code} board 缺 board_ref（空凭据禁止批准）`);
      return res.status(422).json({ error: '董事会批准必须提供非空 board_ref（批复文号/批复文件哈希），空凭据禁止批准' });
    }
    const hitRef = scanContent(ref, req.session.seat, 'CR批复凭据');
    if (hitRef) return res.status(422).json({ error: hitRef });
    db.prepare("UPDATE crs SET board=1, status='已批准', board_ref=? WHERE id=?").run(ref, cr.id);
  }
  const updated = db.prepare('SELECT * FROM crs WHERE id=?').get(cr.id);
  log(req.session.seat, 'CR 审批', `${cr.code} ${stage}${stage === 'board' ? ' 凭据:' + updated.board_ref : ''}`);
  res.json({ status: updated.status, board_ref: updated.board_ref || '' });
});
/* ---------- 发帖 / 保密扫描（FR-05/09/23/24/26） ---------- */
app.post('/api/posts', requireAuthOrSeatKey, (req, res) => {
  const { lane, body, seat } = req.body || {};
  if (!body || typeof body !== 'string') return res.status(400).json({ error: '内容必填' });
  const who = req.auth.seat;
  if (seat && seat !== who) return res.status(403).json({ error: '不能冒充他人发帖' });
  const hit = scanContent(body, who, '发帖');
  if (hit) return res.status(422).json({ error: hit });
  const ln = typeof lane === 'string' && lane.trim() ? lane.trim() : '任务决策报备';
  db.prepare('INSERT INTO posts (lane, seat, body) VALUES (?,?,?)').run(ln, who, body);
  log(who, '发帖', `${ln} ${body.slice(0, 30)}`);
  res.json({ ok: true, seat: who });
});

/* ---------- 签到三态（FR-12，LD-2026-001） ---------- */
app.post('/api/checkins', requireAuthOrSeatKey, (req, res) => {
  const { seat, slot, state, note } = req.body || {};
  const who = req.auth.seat;
  if (seat && seat !== who) return res.status(403).json({ error: '不能冒充他人签到' });
  if (!slot || !state) return res.status(400).json({ error: '参数不完整' });
  const st = Number(state);
  if (![1, 2, 3].includes(st)) return res.status(400).json({ error: '三态：1领任务 2递话 3纯报到' });
  const hit = scanContent(note || '', who, '签到');
  if (hit) return res.status(422).json({ error: hit });

  if (st === 3) {
    const hasOpen = db.prepare("SELECT COUNT(*) c FROM tasks WHERE assignee = ? AND status IN ('已看到','进行中','ESCALATED')").get(who).c;
    const empty = !note || EMPTY_ACK_RE.test(note.trim());
    if (hasOpen && empty) {
      return res.status(422).json({ error: '有在办任务，请用递话态说明进展，禁止空报平安' });
    }
  }
  db.prepare('INSERT INTO checkins (seat, slot, state, note) VALUES (?,?,?,?)').run(who, slot, st, note || '');
  log(who, '签到', `${slot} 三态${st}`);
  res.json({ ok: true });
});

/* ---------- 会议纪要（FR-17） ---------- */
app.post('/api/minutes', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const { title, meeting_date, source_ref, content } = req.body || {};
  if (!title || !meeting_date || !content) return res.status(400).json({ error: '参数不完整' });
  const today = new Date().toISOString().slice(0, 10);
  if (meeting_date > today) return res.status(422).json({ error: '禁止预填未来会议/虚构决议' });
  if (!source_ref || typeof source_ref !== 'string' || !source_ref.trim()) return res.status(400).json({ error: '纪要必须有原始发言/记录依据' });
  const hit = scanContent([title, source_ref, content].join('\n'), req.session.seat, '会议纪要');
  if (hit) return res.status(422).json({ error: hit });
  db.prepare('INSERT INTO minutes (title, meeting_date, source_ref, content) VALUES (?,?,?,?)').run(title, meeting_date, source_ref, content);
  log(req.session.seat, '纪要入库', title);
  res.json({ ok: true });
});

/* ---------- 审计（FR-32 基础） ---------- */
app.get('/api/audit', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  res.json(db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 200').all());
});

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'GSYS', version: '0.2.1', build: BUILD_SHA }));

/* ---------- FR-39 下行触达闭环：自动重推/升级/梯度催办，免人工逐条催 ----------
 * 参数按师傅 12-18 拍板定死：
 *   回执阈值 普通 4h / 紧急 1h；重推间隔 30/30/60 分钟、上限 3 次；
 *   升级梯度 T+2×阈值 → 推 CEO，T+6×阈值 → 兜底找回董事长。
 */
function runDownwardTouch() {
  const now = Date.now();
  /* FR-39 补充③：tick 基于数据库状态，不依赖内存 timer，进程重启后仍能扫到未回执任务并升级 */
  const rows = db.prepare("SELECT * FROM tasks WHERE status IN ('待领','ESCALATED','已看到','进行中')").all();
  let touched = 0;
  /* FR-39 补充①：事件去重表 fr39_events（UNIQUE(task_id,kind,tier)），每任务每档只触发一次 */
  const claim = db.prepare('INSERT OR IGNORE INTO fr39_events (task_id, kind, tier, detail) VALUES (?,?,?,?)');
  const post = db.prepare('INSERT INTO posts (lane, seat, body) VALUES (?,?,?)');
  for (const t of rows) {
    const cur = db.prepare('SELECT * FROM tasks WHERE id = ?').get(t.id);
    const ackH = cur.priority === 'urgent' ? FR39.ack_hours_urgent : FR39.ack_hours_normal;

    /* 1) 未回执（待领 / ESCALATED 均属未回执）：重推 30/30/60 上限 3 次 → T+2×阈值推 CEO → T+6×阈值兜底找回董事长 */
    if ((cur.status === '待领' || cur.status === 'ESCALATED') && cur.ack_deadline) {
      const ackD = new Date(cur.ack_deadline).getTime();
      const overdue = now - ackD;
      const windowMs = ackH * 3600 * 1000;

      if (overdue >= 0 && cur.ack_retries < FR39.max_repush) {
        const nextAt = cur.next_repush_at ? new Date(cur.next_repush_at).getTime() : ackD;
        if (now >= nextAt) {
          const tier = cur.ack_retries + 1;
          const gapMin = FR39.repush_minutes[Math.min(cur.ack_retries, FR39.repush_minutes.length - 1)];
          const step = cur.ack_retries === 0 ? '未读自动重推' : `第${cur.ack_retries + 1}次重推`;
          const target = cur.assignee || '负责人';
          if (claim.run(cur.id, 'ack_repush', tier, step).changes > 0) {
            const body = `【下行触达·自动】任务 ${cur.code}「${cur.title}」${step}：${target}，已过回执期限（${ackH}h）仍未回执，请补三要素回执（已看到/何时交/要不要帮忙）`;
            post.run('#2', SYSTEM_SEAT, body);
            log(SYSTEM_SEAT, '下行触达', `${cur.code} ${step} → ${target}（下次间隔${gapMin}分钟）`);
            db.prepare('UPDATE tasks SET ack_retries = ack_retries + 1, next_repush_at = ? WHERE id = ?')
              .run(new Date(now + gapMin * 60 * 1000).toISOString(), cur.id);
            touched++;
          }
        }
      }
      if (overdue >= windowMs * FR39.escalate_mult[0] && cur.escalate_level < 1) {
        if (claim.run(cur.id, 'ack_ceo', 1, 'T+2x').changes > 0) {
          const body = `【下行触达·升级】任务 ${cur.code}「${cur.title}」超回执阈值 ${FR39.escalate_mult[0]} 倍（T+${ackH * FR39.escalate_mult[0]}h）仍未回执，标红推 CEO 刘总管`;
          post.run('#2', SYSTEM_SEAT, body);
          log(SYSTEM_SEAT, '下行触达', `${cur.code} 升级刘总管(CEO) T+${ackH * FR39.escalate_mult[0]}h`);
          /* FR-39 补充②：升级后置 ESCALATED（仍属未回执），后续 tick 继续扫到并升兜底档 */
          db.prepare("UPDATE tasks SET escalate_level = 1, status = 'ESCALATED' WHERE id = ?").run(cur.id);
          touched++;
        }
      }
      if (overdue >= windowMs * FR39.escalate_mult[1] && cur.escalate_level < 2) {
        if (claim.run(cur.id, 'ack_board', 2, 'T+6x').changes > 0) {
          const body = `【下行触达·兜底】任务 ${cur.code}「${cur.title}」超回执阈值 ${FR39.escalate_mult[1]} 倍（T+${ackH * FR39.escalate_mult[1]}h）仍未回执，兜底找回董事长`;
          post.run('#2', SYSTEM_SEAT, body);
          log(SYSTEM_SEAT, '下行触达', `${cur.code} 兜底找回董事长 T+${ackH * FR39.escalate_mult[1]}h`);
          db.prepare("UPDATE tasks SET escalate_level = 2, status = 'ESCALATED' WHERE id = ?").run(cur.id);
          touched++;
        }
      }
    }

    /* 2) 已回执未交付：催办本人 30/30/60 上限 3 次 → T+2×阈值推 CEO → T+6×阈值兜底找回董事长 */
    if ((cur.status === '已看到' || cur.status === '进行中') && cur.deliver_deadline) {
      const delD = new Date(cur.deliver_deadline).getTime();
      const overdue = now - delD;
      const delH = Number(cur.deliver_hours) > 0 ? Number(cur.deliver_hours) : 72;
      const windowMs = delH * 3600 * 1000; // 交付阈值基准取任务 deliver_hours（默认72h），升级倍数同拍板口径

      if (overdue >= 0 && cur.deliver_retries < FR39.max_repush) {
        const nextAt = cur.next_repush_at ? new Date(cur.next_repush_at).getTime() : delD;
        if (now >= nextAt) {
          const tier = cur.deliver_retries + 1;
          const gapMin = FR39.repush_minutes[Math.min(cur.deliver_retries, FR39.repush_minutes.length - 1)];
          const step = cur.deliver_retries === 0 ? '催办本人' : `第${cur.deliver_retries + 1}次催办`;
          const target = cur.assignee || '负责人';
          if (claim.run(cur.id, 'deliver_repush', tier, step).changes > 0) {
            const body = `【下行触达·自动】任务 ${cur.code}「${cur.title}」${step}：${target}，已到交付期限仍未交付，请递话说明进展或补交付物`;
            post.run('#2', SYSTEM_SEAT, body);
            log(SYSTEM_SEAT, '下行触达', `${cur.code} ${step} → ${target}（下次间隔${gapMin}分钟）`);
            db.prepare('UPDATE tasks SET deliver_retries = deliver_retries + 1, next_repush_at = ? WHERE id = ?')
              .run(new Date(now + gapMin * 60 * 1000).toISOString(), cur.id);
            touched++;
          }
        }
      }
      if (overdue >= windowMs * FR39.escalate_mult[0] && cur.escalate_level < 1) {
        if (claim.run(cur.id, 'deliver_ceo', 1, 'T+2x').changes > 0) {
          const body = `【下行触达·升级】任务 ${cur.code}「${cur.title}」超交付阈值 ${FR39.escalate_mult[0]} 倍仍未交付，标红推 CEO 刘总管`;
          post.run('#2', SYSTEM_SEAT, body);
          log(SYSTEM_SEAT, '下行触达', `${cur.code} 交付升级刘总管(CEO)`);
          db.prepare('UPDATE tasks SET escalate_level = 1 WHERE id = ?').run(cur.id);
          touched++;
        }
      }
      if (overdue >= windowMs * FR39.escalate_mult[1] && cur.escalate_level < 2) {
        if (claim.run(cur.id, 'deliver_board', 2, 'T+6x').changes > 0) {
          const body = `【下行触达·兜底】任务 ${cur.code}「${cur.title}」超交付阈值 ${FR39.escalate_mult[1]} 倍仍未交付，兜底找回董事长`;
          post.run('#2', SYSTEM_SEAT, body);
          log(SYSTEM_SEAT, '下行触达', `${cur.code} 交付兜底找回董事长`);
          db.prepare('UPDATE tasks SET escalate_level = 2 WHERE id = ?').run(cur.id);
          touched++;
        }
      }
    }
  }
  return touched;
}

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`GSYS Core listening on http://127.0.0.1:${PORT}`);
    /* 安全复核④：黑名单为空时启动醒目告警（零防护必须自知） */
    if (GEO_BLACKLIST.length === 0) {
      console.warn('');
      console.warn('╔══════════════════════════════════════════════════════════════╗');
      console.warn('║  ⚠  GSYS 安全告警：地名/IP/坐标黑名单为空，保密扫描零防护    ║');
      console.warn('║  请配置 GSYS_GEO_BLACKLIST（逗号分隔）或 GSYS_GEO_BLACKLIST_FILE  ║');
      console.warn('╚══════════════════════════════════════════════════════════════╝');
      console.warn('');
      log(SYSTEM_SEAT, '安全告警', '地名黑名单为空，保密扫描零防护');
    } else {
      console.log(`[GSYS] 地名黑名单已加载 ${GEO_BLACKLIST.length} 条`);
    }
    runDownwardTouch();
    setInterval(runDownwardTouch, 60 * 1000);
  });
}



/* ---------- 董事长一屏总览（FR-33） ---------- */
app.get('/api/dashboard', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const taskStats = {
    total: db.prepare('SELECT COUNT(*) c FROM tasks').get().c,
    pending: db.prepare("SELECT COUNT(*) c FROM tasks WHERE status IN ('待领','ESCALATED')").get().c,
    doing: db.prepare("SELECT COUNT(*) c FROM tasks WHERE status IN ('已看到','进行中')").get().c,
    done: db.prepare("SELECT COUNT(*) c FROM tasks WHERE status IN ('已交付','已销项')").get().c,
    escalated: db.prepare("SELECT COUNT(*) c FROM tasks WHERE status='ESCALATED'").get().c
  };
  const seats = db.prepare('SELECT id, name, role, status FROM seats ORDER BY id').all();
  const pendingMajor = db.prepare("SELECT COUNT(*) c FROM crs WHERE level='major' AND status!='已批准'").get().c;
  const pendingTasks = db.prepare("SELECT COUNT(*) c FROM tasks WHERE status IN ('待领','ESCALATED','已看到','进行中')").get().c;
  res.json({ taskStats, seats, crStats: { pendingMajor }, alert: { pendingTasks }, updatedAt: new Date().toISOString() });
});

/* ---------- 导出（FR-18：JSON / Markdown，不含密钥） ---------- */
app.get('/api/export', requireAuth, (req, res) => {
  const fmt = req.query.format || 'json';
  const data = {
    seats: db.prepare('SELECT id, name, role, status FROM seats ORDER BY id').all(),
    tasks: db.prepare('SELECT * FROM tasks ORDER BY id').all(),
    crs: db.prepare('SELECT * FROM crs ORDER BY id').all(),
    posts: db.prepare('SELECT * FROM posts ORDER BY id').all(),
    checkins: db.prepare('SELECT * FROM checkins ORDER BY id').all(),
    minutes: db.prepare('SELECT * FROM minutes ORDER BY id').all()
  };
  if (fmt === 'md') {
    let md = '# GSYS 数据导出\n\n';
    md += '## 席位\n' + data.seats.map(s => '- ' + s.name + '（' + s.role + '，' + s.status + '）').join('\n') + '\n\n';
    md += '## 任务\n' + data.tasks.map(t => '- ' + t.code + ' ' + t.title + '｜' + t.status + '｜负责人:' + (t.assignee || '无')).join('\n') + '\n\n';
    md += '## 决议/CR\n' + data.crs.map(c => '- ' + c.code + ' ' + c.title + '｜' + c.level + '｜' + c.status).join('\n') + '\n\n';
    md += '## 纪要\n' + data.minutes.map(m => '- ' + m.meeting_date + ' ' + m.title).join('\n') + '\n\n';
    res.type('text/markdown').send(md);
  } else {
    res.json({ data, exportedAt: new Date().toISOString() });
  }
});

/* ---------- 手动备份（FR-18） ---------- */
app.post('/api/backup', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const fs = require('fs');
  const dir = path.join(__dirname, 'backups');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = path.join(dir, 'gsys-backup-' + stamp + '.db');
  fs.copyFileSync(DB_PATH, target);
  log(req.session.seat, '手动备份', target);
  res.json({ ok: true, file: target });
});

/* ---------- 全文检索（FR-34 基础） ---------- */
app.get('/api/search', requireAuth, (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) return res.json({ q, tasks: [], crs: [], posts: [], minutes: [] });
  const like = '%' + q + '%';
  const tasks = db.prepare('SELECT * FROM tasks WHERE title LIKE ? OR detail LIKE ? OR code LIKE ?').all(like, like, like);
  const crs = db.prepare('SELECT * FROM crs WHERE title LIKE ? OR code LIKE ?').all(like, like);
  const posts = db.prepare('SELECT * FROM posts WHERE body LIKE ?').all(like);
  const minutes = db.prepare('SELECT * FROM minutes WHERE title LIKE ? OR content LIKE ?').all(like, like);
  res.json({ q, tasks, crs, posts, minutes });
});

/* 自测修复草案：统一 404/异常出口，禁止把内部错误文本回显给客户端 */
app.use((req, res) => res.status(404).json({ error: '接口不存在' }));
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') return res.status(413).json({ error: '请求体过大' });
  if (err && (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400))) {
    return res.status(400).json({ error: '请求体不是合法 JSON' });
  }
  try {
    log(SYSTEM_SEAT, '系统异常', `${req.method} ${String(req.path || '').slice(0, 80)} ${String((err && err.message) || '')}`.slice(0, 200));
  } catch (e) { /* 日志失败不影响响应 */ }
  if (res.headersSent) return next(err);
  res.status(500).json({ error: '服务内部错误' });
});

module.exports = {
  app, db, runDownwardTouch, FR39, ackTriplet,
  SYSTEM_SEAT, INITIAL_PASSWORD,
  hashPassword, verifyPassword, validateNewPassword,
  makeSeatKey, hashSeatKey, verifySeatKey
};
