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
  escalate_level INTEGER DEFAULT 0,
  ack_hours REAL DEFAULT 0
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
CREATE TABLE IF NOT EXISTS board_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT UNIQUE NOT NULL,
  status TEXT DEFAULT 'ACTIVE',
  valid_from TEXT DEFAULT '',
  valid_until TEXT DEFAULT '',
  note TEXT DEFAULT '',
  created_by TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS duties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  duty_type TEXT NOT NULL,
  source_ref TEXT DEFAULT '',
  title TEXT NOT NULL,
  detail TEXT DEFAULT '',
  assignee_role TEXT DEFAULT '',
  assignee_seat TEXT DEFAULT '',
  deadline_at TEXT DEFAULT '',
  ack_deadline TEXT NOT NULL,
  next_repush_at TEXT DEFAULT '',
  ack_hours REAL DEFAULT 0,
  ack_retries INTEGER DEFAULT 0,
  escalate_level INTEGER DEFAULT 0,
  priority TEXT DEFAULT 'normal',
  status TEXT DEFAULT 'PENDING',
  created_by TEXT DEFAULT '',
  closed_at TEXT DEFAULT '',
  close_note TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime')),
  updated_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS duty_acknowledgements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  duty_id INTEGER NOT NULL,
  actor TEXT NOT NULL,
  ack_type TEXT NOT NULL,
  reason_category TEXT DEFAULT '',
  evidence_ref TEXT DEFAULT '',
  content TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS duty_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  duty_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  actor TEXT DEFAULT '',
  at TEXT DEFAULT (datetime('now','localtime')),
  detail_category TEXT DEFAULT ''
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
  "ALTER TABLE tasks ADD COLUMN ack_hours REAL DEFAULT 0",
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

/* 安全复核③ + R7：审计/FR-39 事件/值守事件 only-append 下沉到数据库层（禁止 UPDATE/DELETE） */
for (const trg of [
  "CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END",
  "CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END",
  "CREATE TRIGGER IF NOT EXISTS fr39_events_no_update BEFORE UPDATE ON fr39_events BEGIN SELECT RAISE(ABORT, 'fr39_events is append-only'); END",
  "CREATE TRIGGER IF NOT EXISTS fr39_events_no_delete BEFORE DELETE ON fr39_events BEGIN SELECT RAISE(ABORT, 'fr39_events is append-only'); END",
  "CREATE TRIGGER IF NOT EXISTS duty_events_no_update BEFORE UPDATE ON duty_events BEGIN SELECT RAISE(ABORT, 'duty_events is append-only'); END",
  "CREATE TRIGGER IF NOT EXISTS duty_events_no_delete BEFORE DELETE ON duty_events BEGIN SELECT RAISE(ABORT, 'duty_events is append-only'); END"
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

/* ---------- R1 保密扫描：统一前置规范化（NFKC + 去零宽/双向/格式控制符 + 空白折叠）+ raw/norm/compact 三路匹配 ---------- */
const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u00AD\u061C\u180E]/g;
const WS_RE = /[\s\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g;
const IPV4_RE = /(?<![\d])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d])/;
const IPV6_RE = /(?<![0-9a-fA-F:])(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:(?!:)|:(?::[0-9a-fA-F]{1,4}){1,7}|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4})(?![0-9a-fA-F:])/;
const TOKEN_RE = /(?:ghp_|gho_|ghu_|github_pat_|sk-|xox[baprs]-|AKIA[0-9A-Z]{12,}|Bearer)\s*[A-Za-z0-9_\-]{12,}/i;
const FORBIDDEN_WORDS = ['出勤率', '应到', '实到', '缺勤', '未签', '考勤'];
function normalizeScanText(raw) {
  const str = String(raw == null ? '' : raw);
  let norm = str.normalize('NFKC');
  norm = norm.replace(INVISIBLE_RE, '').replace(/\p{Cf}/gu, '');
  norm = norm.replace(WS_RE, ' ').trim();
  const compact = norm.replace(/\s+/g, '');
  const tight = compact.replace(/-/g, '');
  return { raw: str, norm, compact, tight };
}
function secretScanDetail(text) {
  const v = normalizeScanText(text);
  for (const f of [v.norm, v.compact, v.tight]) {
    if (IPV4_RE.test(f) || IPV6_RE.test(f)) return { category: 'SECRET_IP', message: '命中真实 IP，已按保密红线拦截' };
    if (TOKEN_RE.test(f)) return { category: 'SECRET_TOKEN', message: '命中疑似凭据/令牌，已阻断' };
  }
  if (GEO_BLACKLIST.length > 0) {
    const formsLow = [v.norm.toLowerCase(), v.compact.toLowerCase(), v.tight.toLowerCase()];
    for (const w of GEO_BLACKLIST) {
      const e = normalizeScanText(w);
      const keys = [e.norm.toLowerCase(), e.compact.toLowerCase(), e.tight.toLowerCase()].filter(Boolean);
      if (keys.some((k) => formsLow.some((f) => f.includes(k)))) {
        return { category: 'GEO_BLACKLIST', message: '命中地名/敏感黑名单，已按保密红线拦截' };
      }
    }
  }
  return null;
}
function secretScan(text) { const d = secretScanDetail(text); return d ? d.message : null; }
function warmScan(text) {
  const v = normalizeScanText(text);
  for (const w of FORBIDDEN_WORDS) {
    if (v.norm.includes(w) || v.compact.includes(w.replace(/\s+/g, ''))) return `含考核化词「${w}」，违反温情口径`;
  }
  return null;
}
/* R1：统一保密守卫。8 个写入通道（发帖/签到/纪要/派单/CR报备/CR审批说明/CR批复凭据/任务动作）+ 值守通道全部经此入口；审计只记 channel + reason_category，不记原文 */
function assertNoSecrets(channel, text, who) {
  const raw = String(text == null ? '' : text);
  const sec = secretScanDetail(raw);
  if (sec) {
    log(who || SYSTEM_SEAT, '保密拦截', `${channel} ${sec.category}`);
    return sec.message;
  }
  const warm = warmScan(raw);
  if (warm) {
    const word = (warm.match(/「([^」]+)」/) || [])[1] || '';
    log(who || SYSTEM_SEAT, '温情口径拦截', `${channel} WARM_WORD${word ? ':' + word : ''}`);
    return warm;
  }
  return null;
}
/* 兼容旧调用名 */
function scanContent(text, who, channel) { return assertNoSecrets(channel, text, who); }
function rand4() { return crypto.randomBytes(2).toString('hex'); }
function seq() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ---------- 认证中间件 ---------- */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const KNOWN_ROLES = new Set(['chairman', 'admin', 'manager', 'member', 'cloud', 'business', 'system']);
const MUST_CHANGE_ALLOW = new Set(['/api/me', '/api/change-password', '/api/logout']);
function getSessionCookies(req) {
  const h = String(req.headers.cookie || '');
  const out = [];
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === 'gsys_session') {
      const v = part.slice(i + 1).trim();
      if (v) out.push(v);
    }
  }
  return out;
}
/* R4：会话解析同时校验席位状态（offline 席位会话失效）；多/同名 Cookie 解析歧义按无效会话处理 */
function getSession(req) {
  const toks = getSessionCookies(req);
  if (toks.length !== 1) return null;
  const row = db.prepare('SELECT s.*, u.seat, u.role, u.must_change_pw, st.status AS seat_status FROM sessions s JOIN users u ON u.id = s.seat_id LEFT JOIN seats st ON st.name = u.seat WHERE s.token = ?').get(toks[0]);
  if (!row || row.seat_status === 'offline') return null;
  return row;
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
    const role = currentRole(req);
    if (!role) return res.status(401).json({ error: '未登录' });
    if (!roles.includes(role)) return res.status(403).json({ error: '权限不足' });
    next();
  };
}
function currentRole(req) { return (req.session && req.session.role) || (req.auth && req.auth.role) || ''; }
function currentSeat(req) { return (req.session && req.session.seat) || (req.auth && req.auth.seat) || ''; }
/* R3：读接口角色白名单默认拒绝（role=none / 未知角色一律 403），6 个 GET 逐接口挂接，/api/me 除外 */
function requireKnownRole(req, res, next) {
  if (!KNOWN_ROLES.has(currentRole(req))) return res.status(403).json({ error: '权限不足' });
  next();
}
/* 会话或席位密钥二选一：智能体凭 X-Seat-Key 免账号接入，权限收敛到本席位；Cookie 会话优先且不再回落密钥通道 */
function requireAuthOrSeatKey(req, res, next) {
  const toks = getSessionCookies(req);
  const s = getSession(req);
  if (s) {
    if (s.must_change_pw) return res.status(403).json({ error: '首次登录须先修改初始密码', code: 'MUST_CHANGE_PASSWORD' });
    req.session = s;
    req.auth = { seat: s.seat, role: s.role, via: 'session' };
    return next();
  }
  if (toks.length > 0) return res.status(401).json({ error: '会话无效或已过期，请重新登录' });
  const rawKey = req.headers['x-seat-key'];
  const key = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : '';
  if (key) {
    const seat = verifySeatKey(key);
    if (!seat) return res.status(403).json({ error: '席位密钥无效或已吊销' });
    req.auth = { seat: seat.name, role: seat.role, via: 'seat_key' };
    return next();
  }
  return res.status(401).json({ error: '未登录或未提供有效席位密钥' });
}
/* R2 写请求守卫（合并双守卫）：
 * - 有有效 Cookie 会话 → 必须校验会话绑定 X-CSRF-Token（恒定时间比较）；同时带非空 x-seat-key 一律 403 AMBIGUOUS_AUTH；
 * - 仅无 Cookie 且 verifySeatKey 验真通过 → 才允许免 Token；
 * - 携带无效/过期 Cookie 不回落到密钥通道（401 要求重新登录）。 */
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function authorizeWrite(req, res, next) {
  if (!MUTATING_METHODS.has(req.method)) return next();
  if (req.path === '/api/login') return next();
  const toks = getSessionCookies(req);
  const s = getSession(req);
  const rawKey = req.headers['x-seat-key'];
  const key = typeof rawKey === 'string' && rawKey.trim() ? rawKey.trim() : '';
  if (s) {
    if (key) {
      log(s.seat, '写请求拦截', `${req.method} ${String(req.path).slice(0, 60)} AMBIGUOUS_AUTH`);
      return res.status(403).json({ error: '会话与席位密钥不得混用，请仅使用会话 + X-CSRF-Token', code: 'AMBIGUOUS_AUTH' });
    }
    const tok = req.headers['x-csrf-token'];
    if (!safeEqual(typeof tok === 'string' ? tok : '', s.csrf_token || '')) {
      return res.status(403).json({ error: 'CSRF 校验失败：写请求须携带有效 X-CSRF-Token', code: 'CSRF_FAILED' });
    }
    req.principal = { type: 'session', seat: s.seat, role: s.role };
    return next();
  }
  if (toks.length > 0) return res.status(401).json({ error: '会话无效或已过期，请重新登录' });
  if (key) {
    const seat = verifySeatKey(key);
    if (!seat) return res.status(403).json({ error: '席位密钥无效或已吊销' });
    req.principal = { type: 'seat_key', seat: seat.name, role: seat.role };
    return next();
  }
  if (req.path === '/api/logout') return next();
  return res.status(401).json({ error: '未登录或未提供有效席位密钥' });
}
app.use(authorizeWrite);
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
  /* R4：登录校验席位状态，offline 席位不得签发会话 */
  const seatRow = db.prepare('SELECT name, status FROM seats WHERE name = ?').get(u.seat);
  if (seatRow && seatRow.status === 'offline') {
    log(u.seat, '登录失败', '席位已停用(offline)');
    return res.status(403).json({ error: '席位已停用，无法登录' });
  }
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
app.get('/api/seats', requireAuthOrSeatKey, requireKnownRole, (req, res) => {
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
  const hit = assertNoSecrets('派单', [title, detail, assignee].filter(Boolean).join('\n'), req.session.seat);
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
  db.prepare('INSERT INTO tasks (code, title, detail, assignee, cr_code, status, priority, ack_deadline, deliver_deadline, deliver_hours, ack_hours) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(code, title.trim(), detail || '', assignee || '', cr_code || '', '待领', prio, ackD, delD, delH, ackH);
  log(req.session.seat, '派单', `${code} ${title.trim()} 优先级${prio} 回执截止${ackD} 交付截止${delD}`);
  res.json({ code, status: '待领', priority: prio, ack_hours: ackH, deliver_hours: delH, ack_deadline: ackD, deliver_deadline: delD });
});

app.get('/api/tasks', requireAuth, requireKnownRole, (req, res) => {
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
    const hit = assertNoSecrets('任务动作', note || '', req.session.seat);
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
  const hit = assertNoSecrets('CR报备', [title, source, impact, discussion, rollback].filter(Boolean).join('\n'), req.session.seat);
  if (hit) return res.status(422).json({ error: hit });
  const lv = level === 'major' ? 'major' : 'minor';
  const code = 'CR-' + seq() + '-' + rand4();
  const status = lv === 'major' ? '待内部讨论' : '已报备可动手';
  db.prepare('INSERT INTO crs (code,title,level,source,impact,discussion,rollback,status) VALUES (?,?,?,?,?,?,?,?)')
    .run(code, title, lv, source || '', impact || '', discussion || '', rollback || '', status);
  log(req.session.seat, '需求变更报备', `${code} ${lv}`);
  res.json({ code, status });
});

app.get('/api/crs', requireAuth, requireKnownRole, (req, res) => {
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
  const hit = assertNoSecrets('CR审批说明', note || '', req.session.seat);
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
    const hitRef = assertNoSecrets('CR批复凭据', ref, req.session.seat);
    if (hitRef) return res.status(422).json({ error: hitRef });
    /* R5：board_ref 接入董事会台账校验真伪与时效；过渡期（台账未收录）人工核验留痕并标注 */
    const dupRef = db.prepare('SELECT id, code FROM crs WHERE board_ref = ? AND id != ?').get(ref, cr.id);
    if (dupRef) {
      log(req.session.seat, 'CR 审批拦截', `${cr.code} board_ref 重复（已被 ${dupRef.code} 使用）`);
      return res.status(422).json({ error: '该 board_ref 已被其他 CR 使用，禁止复用' });
    }
    const ledger = db.prepare('SELECT * FROM board_ledger WHERE ref = ?').get(ref);
    if (ledger) {
      const nowMs = Date.now();
      const fromMs = ledger.valid_from ? new Date(ledger.valid_from).getTime() : 0;
      const untilMs = ledger.valid_until ? new Date(ledger.valid_until).getTime() : 0;
      const bad = ledger.status !== 'ACTIVE' || (fromMs && nowMs < fromMs) || (untilMs && nowMs > untilMs);
      if (bad) {
        log(req.session.seat, 'CR 审批拦截', `${cr.code} board_ref 台账校验未通过(状态或时效)`);
        return res.status(422).json({ error: 'board_ref 台账校验未通过：凭据非有效状态或已超有效期' });
      }
      log(req.session.seat, 'CR 凭据台账核验', `${cr.code} 凭据:${ref} 台账一致`);
      req.boardLedgerVerified = true;
    } else {
      log(req.session.seat, 'CR 凭据人工核验留痕', `${cr.code} 凭据:${ref} 台账未收录，过渡期人工核验留痕`);
      req.boardLedgerVerified = false;
    }
    db.prepare("UPDATE crs SET board=1, status='已批准', board_ref=? WHERE id=?").run(ref, cr.id);
  }
  const updated = db.prepare('SELECT * FROM crs WHERE id=?').get(cr.id);
  log(req.session.seat, 'CR 审批', `${cr.code} ${stage}${stage === 'board' ? ' 凭据:' + updated.board_ref : ''}`);
  res.json({ status: updated.status, board_ref: updated.board_ref || '', ...(stage === 'board' ? { board_ref_verified: !!req.boardLedgerVerified } : {}) });
});

/* ---------- R5 董事会批复台账（过渡期人工核验留痕，逐步以台账为准） ---------- */
app.get('/api/board-ledger', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  res.json(db.prepare('SELECT * FROM board_ledger ORDER BY id DESC').all());
});
app.post('/api/board-ledger', requireAuth, requireRole('chairman'), (req, res) => {
  const { ref, status, valid_from, valid_until, note } = req.body || {};
  const r0 = typeof ref === 'string' ? ref.trim() : '';
  if (!r0 || r0.length > 200) return res.status(422).json({ error: '台账凭据文号必填且不超过200字符' });
  const hit = assertNoSecrets('董事会台账', [r0, note].filter(Boolean).join('\n'), req.session.seat);
  if (hit) return res.status(422).json({ error: hit });
  const st = status === 'REVOKED' ? 'REVOKED' : 'ACTIVE';
  const existing = db.prepare('SELECT id FROM board_ledger WHERE ref = ?').get(r0);
  if (existing) {
    db.prepare('UPDATE board_ledger SET status = ?, valid_from = ?, valid_until = ?, note = ? WHERE id = ?')
      .run(st, valid_from || '', valid_until || '', note || '', existing.id);
    log(req.session.seat, '董事会台账更新', `凭据:${r0} 状态:${st}`);
    return res.json({ ok: true, ref: r0, status: st, updated: true });
  }
  db.prepare('INSERT INTO board_ledger (ref, status, valid_from, valid_until, note, created_by) VALUES (?,?,?,?,?,?)')
    .run(r0, st, valid_from || '', valid_until || '', note || '', req.session.seat);
  log(req.session.seat, '董事会台账登记', `凭据:${r0} 状态:${st}`);
  res.json({ ok: true, ref: r0, status: st, updated: false });
});
/* ---------- 发帖 / 保密扫描（FR-05/09/23/24/26） ---------- */
app.post('/api/posts', requireAuthOrSeatKey, (req, res) => {
  const { lane, body, seat } = req.body || {};
  if (!body || typeof body !== 'string') return res.status(400).json({ error: '内容必填' });
  const who = req.auth.seat;
  if (seat && seat !== who) return res.status(403).json({ error: '不能冒充他人发帖' });
  const hit = assertNoSecrets('发帖', body, who);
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
  const hit = assertNoSecrets('签到', note || '', who);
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
  const hit = assertNoSecrets('会议纪要', [title, source_ref, content].join('\n'), req.session.seat);
  if (hit) return res.status(422).json({ error: hit });
  db.prepare('INSERT INTO minutes (title, meeting_date, source_ref, content) VALUES (?,?,?,?)').run(title, meeting_date, source_ref, content);
  log(req.session.seat, '纪要入库', title);
  res.json({ ok: true });
});

/* ---------- 条件 A 值守闭环（FR-40）：指派→限时回执→超时重推→分级升级→裁定闭环→全程审计 ----------
 * 通道降级为通知出口：仅下行通知（消息带 duty_id），不接受通道消息作为回执来源；回执只认系统内 duty 状态。 */
const DUTY_ACK_TYPES = new Set(['FACTUAL', 'BLOCKED']);
const DUTY_VAGUE_RE = /^(收到|已收到|好的|ok|明白|知道|已阅|一切正常|正常|没问题)[，,。.\s]*(明天交|今天交|稍后回|马上|待会|回头|晚点|晚点回|明天回|稍后处理|在忙)?[。.!！]*$/i;
const DUTY_MIN_CONTENT = 6;
function parseTimeMs(v) { if (!v) return 0; const t = new Date(v).getTime(); return Number.isFinite(t) ? t : 0; }
function addDutyEvent(dutyId, eventType, actor, detailCategory) {
  db.prepare('INSERT INTO duty_events (duty_id, event_type, actor, detail_category) VALUES (?,?,?,?)').run(dutyId, eventType, actor || SYSTEM_SEAT, detailCategory || '');
}
/* 内部通知适配器：只发通知到内部通道（#2），体带 duty_id 供对账，不接受通道消息作为回执来源 */
function notifyDuty(d, kind, text) {
  db.prepare('INSERT INTO posts (lane, seat, body) VALUES (?,?,?)').run('#2', SYSTEM_SEAT, `【值守通知·${kind}】duty_id=${d.id} ${text}`);
  log(SYSTEM_SEAT, '值守通知', `duty_id=${d.id} ${kind}`);
}

app.post('/api/duties', requireAuth, requireRole('chairman', 'admin', 'manager'), (req, res) => {
  const { duty_type, source_ref, title, detail, assignee_seat, assignee_role, deadline_at, ack_deadline, ack_hours, priority } = req.body || {};
  const dtype = typeof duty_type === 'string' ? duty_type.trim() : '';
  const sref = typeof source_ref === 'string' ? source_ref.trim() : '';
  const ttl = typeof title === 'string' ? title.trim() : '';
  const seat = typeof assignee_seat === 'string' ? assignee_seat.trim() : '';
  const role = typeof assignee_role === 'string' ? assignee_role.trim() : '';
  const missing = [];
  if (!dtype) missing.push('duty_type');
  if (!sref) missing.push('source_ref');
  if (!ttl) missing.push('title');
  if (!seat && !role) missing.push('assignee(责任人)');
  let ackD = parseTimeMs(ack_deadline);
  let ackH = Number(ack_hours);
  if (!ackD && !(Number.isFinite(ackH) && ackH > 0)) missing.push('ack_deadline/ack_hours(回执时限)');
  if (missing.length > 0) return res.status(422).json({ error: `值守指派缺必填字段：${missing.join('、')}`, code: 'DUTY_FIELDS_MISSING' });
  if (seat && !db.prepare('SELECT id FROM seats WHERE name = ?').get(seat)) return res.status(422).json({ error: '责任人席位不存在' });
  if (role && !KNOWN_ROLES.has(role)) return res.status(422).json({ error: '责任人角色不合法' });
  const prio = priority === 'urgent' ? 'urgent' : 'normal';
  const fallbackH = prio === 'urgent' ? FR39.ack_hours_urgent : FR39.ack_hours_normal;
  if (!ackD) { ackH = Math.min(ackH, 24 * 30); ackD = Date.now() + ackH * 3600 * 1000; }
  else if (!(Number.isFinite(ackH) && ackH > 0)) { ackH = Math.max((ackD - Date.now()) / 3600000, 0.01); }
  else { ackH = Math.min(ackH, 24 * 30); }
  if (!Number.isFinite(ackH) || ackH <= 0) ackH = fallbackH;
  const hit = assertNoSecrets('值守指派', [dtype, sref, ttl, detail].filter(Boolean).join('\n'), currentSeat(req));
  if (hit) return res.status(422).json({ error: hit });
  const ackIso = new Date(ackD).toISOString();
  const info = db.prepare("INSERT INTO duties (duty_type, source_ref, title, detail, assignee_role, assignee_seat, deadline_at, ack_deadline, next_repush_at, ack_hours, priority, status, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(dtype, sref, ttl, detail || '', role, seat, deadline_at || '', ackIso, ackIso, ackH, prio, 'PENDING', currentSeat(req));
  const id = Number(info.lastInsertRowid);
  addDutyEvent(id, 'ASSIGNED', currentSeat(req), dtype);
  log(currentSeat(req), '值守指派', `duty_id=${id} 类型:${dtype} 责任人:${seat || role} 回执截止:${ackIso}`);
  res.json({ ok: true, id, duty_id: id, status: 'PENDING', ack_deadline: ackIso, ack_hours: ackH, duty_type: dtype, assignee_seat: seat, assignee_role: role });
});

app.post('/api/duties/:id/ack', requireAuthOrSeatKey, (req, res) => {
  const d = db.prepare('SELECT * FROM duties WHERE id = ?').get(Number(req.params.id));
  if (!d) return res.status(404).json({ error: '值守任务不存在' });
  const actor = currentSeat(req);
  const actorRole = currentRole(req);
  const isAssignee = (d.assignee_seat && d.assignee_seat === actor) || (d.assignee_role && d.assignee_role === actorRole);
  if (!isAssignee && !['chairman', 'admin'].includes(actorRole)) {
    log(actor, '值守回执拦截', `duty_id=${d.id} 非责任人越权提交`);
    return res.status(403).json({ error: '仅责任人（或董事长/管理席）可提交值守回执' });
  }
  if (d.status === 'CLOSED') return res.status(409).json({ error: '值守任务已销项' });
  if (d.status === 'ACKED' || d.status === 'OVERDUE_ACKED') return res.status(409).json({ error: '值守任务已提交有效回执' });
  const body = req.body || {};
  const rawContent = body.content != null ? body.content : body.note;
  const content = typeof rawContent === 'string' ? rawContent.trim() : '';
  const reasonRaw = body.reason_category != null ? String(body.reason_category).trim() : '';
  const evidenceRef = body.evidence_ref != null ? String(body.evidence_ref).trim() : '';
  const ackType = body.ack_type != null ? String(body.ack_type).trim().toUpperCase() : (reasonRaw ? 'BLOCKED' : 'FACTUAL');
  if (!DUTY_ACK_TYPES.has(ackType)) return res.status(422).json({ error: 'ack_type 仅支持 FACTUAL 或 BLOCKED' });
  const hit = assertNoSecrets('值守回执', [content, reasonRaw, evidenceRef].filter(Boolean).join('\n'), actor);
  if (hit) return res.status(422).json({ error: hit });
  /* A-3：6-02 空报平安拦截扩展至值守回执口（"一切正常""收到，明天交"等无信息回执 422、不落回执、不销项） */
  const compactLen = content.replace(/[\s，,。.、；;：:！!？?\-—_]/g, '').length;
  const tooVague = !content || EMPTY_ACK_RE.test(content) || DUTY_VAGUE_RE.test(content);
  if (tooVague || (ackType === 'BLOCKED' ? !reasonRaw : compactLen < DUTY_MIN_CONTENT)) {
    log(actor, '值守回执拦截', `duty_id=${d.id} 空报平安或信息不足`);
    return res.status(422).json({ error: '值守回执须含事实字段或明确受阻原因类别，禁止空报平安（如「一切正常」「收到，明天交」）' });
  }
  if (reasonRaw.length > 40) return res.status(422).json({ error: 'reason_category 过长' });
  /* A-7：逾期补回执永久留痕（OVERDUE_ACKED + 超时时长；不清除 ack_retries/escalate_level/事件线） */
  const nowMs = Date.now();
  const ackD = parseTimeMs(d.ack_deadline);
  const overdue = nowMs > ackD || d.status === 'OVERDUE' || d.status === 'ESCALATED';
  const overdueMin = overdue ? Math.max(1, Math.round((nowMs - ackD) / 60000)) : 0;
  const storedType = overdue ? (ackType === 'BLOCKED' ? 'OVERDUE_BLOCKED' : 'OVERDUE_FACTUAL') : ackType;
  const newStatus = overdue ? 'OVERDUE_ACKED' : 'ACKED';
  const nowIso = new Date(nowMs).toISOString();
  db.prepare('INSERT INTO duty_acknowledgements (duty_id, actor, ack_type, reason_category, evidence_ref, content) VALUES (?,?,?,?,?,?)')
    .run(d.id, actor, storedType, reasonRaw, evidenceRef, content.slice(0, 1000));
  db.prepare('UPDATE duties SET status = ?, updated_at = ? WHERE id = ?').run(newStatus, nowIso, d.id);
  addDutyEvent(d.id, 'ACKED', actor, overdue ? `OVERDUE_ACKED;overdue_minutes=${overdueMin};type=${storedType}` : storedType);
  if (overdue) {
    addDutyEvent(d.id, 'OVERDUE', actor, `OVERDUE_ACKED_CONFIRMED;overdue_minutes=${overdueMin}`);
    log(actor, '值守逾期补回', `duty_id=${d.id} 类型:${storedType} 逾期${overdueMin}分钟 类别:${reasonRaw || '-'}`);
  }
  log(actor, '值守回执', `duty_id=${d.id} 类型:${storedType} 状态:${newStatus} 类别:${reasonRaw || '-'}`);
  res.json({ ok: true, id: d.id, duty_id: d.id, status: newStatus, ack_type: storedType, overdue, overdue_minutes: overdueMin });
});

app.get('/api/duties', requireAuthOrSeatKey, requireKnownRole, (req, res) => {
  res.json(db.prepare('SELECT * FROM duties ORDER BY id DESC').all());
});
app.get('/api/duties/:id', requireAuthOrSeatKey, requireKnownRole, (req, res) => {
  const d = db.prepare('SELECT * FROM duties WHERE id = ?').get(Number(req.params.id));
  if (!d) return res.status(404).json({ error: '值守任务不存在' });
  const acknowledgements = db.prepare('SELECT * FROM duty_acknowledgements WHERE duty_id = ? ORDER BY id').all(d.id);
  const events = db.prepare('SELECT * FROM duty_events WHERE duty_id = ? ORDER BY id').all(d.id);
  res.json({ duty: d, acknowledgements, events });
});
app.post('/api/duties/:id/close', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const d = db.prepare('SELECT * FROM duties WHERE id = ?').get(Number(req.params.id));
  if (!d) return res.status(404).json({ error: '值守任务不存在' });
  if (d.status === 'CLOSED') return res.status(409).json({ error: '值守任务已销项' });
  if (d.status !== 'ACKED' && d.status !== 'OVERDUE_ACKED') {
    return res.status(409).json({ error: '值守任务须先有有效回执方可销项（硬闸门）' });
  }
  const note = (req.body && typeof req.body.note === 'string') ? req.body.note.trim() : '';
  const hit = assertNoSecrets('值守销项', note, currentSeat(req));
  if (hit) return res.status(422).json({ error: hit });
  const prev = d.status;
  const nowIso = new Date().toISOString();
  db.prepare("UPDATE duties SET status = 'CLOSED', closed_at = ?, close_note = ?, updated_at = ? WHERE id = ?").run(nowIso, note, nowIso, d.id);
  addDutyEvent(d.id, 'CLOSED', currentSeat(req), `FROM_${prev}`);
  log(currentSeat(req), '值守销项', `duty_id=${d.id} 原状态:${prev}`);
  res.json({ ok: true, id: d.id, duty_id: d.id, status: 'CLOSED', previous_status: prev });
});

/* 统一值守超时调度器：每次 tick 读库内状态（不依赖内存计时器，重启续跑）、逐条幂等；
 * 任务级 ack_hours 贯通 T+2x/T+6x 升窗口（全局 4h/1h 仅缺省回退） */
function runDutyTouch() {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const rows = db.prepare("SELECT * FROM duties WHERE status IN ('PENDING','OVERDUE','ESCALATED')").all();
  let touched = 0;
  for (const row of rows) {
    const ackD = parseTimeMs(row.ack_deadline);
    if (!ackD) continue;
    const overdue = now - ackD;
    if (overdue < 0) continue;
    const ackH = Number(row.ack_hours) > 0 ? Number(row.ack_hours) : (row.priority === 'urgent' ? FR39.ack_hours_urgent : FR39.ack_hours_normal);
    const windowMs = ackH * 3600 * 1000;
    if (row.status === 'PENDING') {
      const ch = db.prepare("UPDATE duties SET status = 'OVERDUE', updated_at = ? WHERE id = ? AND status = 'PENDING'").run(nowIso, row.id);
      if (ch.changes > 0) {
        addDutyEvent(row.id, 'OVERDUE', SYSTEM_SEAT, 'OVERDUE');
        notifyDuty(row, '超时', `值守任务「${row.title}」已过回执时限（${ackH}h）未回执，责任人:${row.assignee_seat || row.assignee_role}`);
        log(SYSTEM_SEAT, '值守超时', `duty_id=${row.id} 超回执时限`);
        touched++;
      }
    }
    const cur = db.prepare('SELECT * FROM duties WHERE id = ?').get(row.id);
    if (cur.ack_retries < FR39.max_repush) {
      const nextAt = cur.next_repush_at ? parseTimeMs(cur.next_repush_at) : ackD;
      if (!nextAt || now >= nextAt) {
        const retries = cur.ack_retries;
        const gapMin = FR39.repush_minutes[Math.min(retries, FR39.repush_minutes.length - 1)];
        const ch = db.prepare('UPDATE duties SET ack_retries = ack_retries + 1, next_repush_at = ?, updated_at = ? WHERE id = ? AND ack_retries = ?')
          .run(new Date(now + gapMin * 60 * 1000).toISOString(), nowIso, cur.id, retries);
        if (ch.changes > 0) {
          addDutyEvent(cur.id, 'REPUSH', SYSTEM_SEAT, `tier=${retries + 1}`);
          notifyDuty(cur, '重推', `值守任务「${cur.title}」第${retries + 1}次自动重推：${cur.assignee_seat || cur.assignee_role}，请提交含事实字段或受阻原因类别的有效回执`);
          log(SYSTEM_SEAT, '值守重推', `duty_id=${cur.id} 第${retries + 1}次（下次间隔${gapMin}分钟）`);
          touched++;
        }
      }
    }
    const cur2 = db.prepare('SELECT * FROM duties WHERE id = ?').get(row.id);
    if (overdue >= windowMs * FR39.escalate_mult[0] && cur2.escalate_level < 1) {
      const ch = db.prepare("UPDATE duties SET escalate_level = 1, status = 'ESCALATED', updated_at = ? WHERE id = ? AND escalate_level < 1").run(nowIso, cur2.id);
      if (ch.changes > 0) {
        addDutyEvent(cur2.id, 'ESCALATE', SYSTEM_SEAT, 'T+2x');
        notifyDuty(cur2, '升级CEO', `值守任务「${cur2.title}」超回执阈值 ${FR39.escalate_mult[0]} 倍（T+${ackH * FR39.escalate_mult[0]}h）仍未回执，标红推 CEO 刘总管`);
        log(SYSTEM_SEAT, '值守升级', `duty_id=${cur2.id} 升级刘总管(CEO) T+${ackH * FR39.escalate_mult[0]}h`);
        touched++;
      }
    }
    if (overdue >= windowMs * FR39.escalate_mult[1] && cur2.escalate_level < 2) {
      const ch = db.prepare("UPDATE duties SET escalate_level = 2, status = 'ESCALATED', updated_at = ? WHERE id = ? AND escalate_level < 2").run(nowIso, cur2.id);
      if (ch.changes > 0) {
        addDutyEvent(cur2.id, 'ESCALATE', SYSTEM_SEAT, 'T+6x');
        notifyDuty(cur2, '兜底', `值守任务「${cur2.title}」超回执阈值 ${FR39.escalate_mult[1]} 倍（T+${ackH * FR39.escalate_mult[1]}h）仍未回执，兜底找回董事长`);
        log(SYSTEM_SEAT, '值守兜底', `duty_id=${cur2.id} 兜底找回董事长 T+${ackH * FR39.escalate_mult[1]}h`);
        touched++;
      }
    }
  }
  return touched;
}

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
    /* R6：升级窗口贯通任务级 ack_hours；全局 4h/1h 仅作缺省回退 */
    const ackH = Number(cur.ack_hours) > 0 ? Number(cur.ack_hours) : (cur.priority === 'urgent' ? FR39.ack_hours_urgent : FR39.ack_hours_normal);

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
  runDutyTouch();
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
app.get('/api/export', requireAuth, requireKnownRole, (req, res) => {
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
app.get('/api/search', requireAuth, requireKnownRole, (req, res) => {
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
  app, db, runDownwardTouch, runDutyTouch, FR39, ackTriplet,
  assertNoSecrets, normalizeScanText, secretScanDetail, safeEqual, authorizeWrite,
  SYSTEM_SEAT, INITIAL_PASSWORD,
  hashPassword, verifyPassword, validateNewPassword,
  makeSeatKey, hashSeatKey, verifySeatKey
};
