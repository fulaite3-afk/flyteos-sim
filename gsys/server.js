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
const app = express();
app.use(express.json());

const DB_PATH = process.env.GSYS_DB || path.join(__dirname, 'gsys.db');
const db = new DatabaseSync(DB_PATH);

/* ---------- 初始化 ---------- */
db.exec(`
CREATE TABLE IF NOT EXISTS seats (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  role TEXT NOT NULL,
  seat_key TEXT,
  status TEXT DEFAULT 'online'
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  seat TEXT NOT NULL,
  role TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  seat_id INTEGER,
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
  created_at TEXT DEFAULT (datetime('now','localtime')),
  ack_deadline TEXT DEFAULT '',
  deliver_deadline TEXT DEFAULT '',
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
`);
/* 老库迁移：补齐 FR-39 下行触达字段（幂等） */
for (const col of [
  "ALTER TABLE tasks ADD COLUMN ack_deadline TEXT DEFAULT ''",
  "ALTER TABLE tasks ADD COLUMN deliver_deadline TEXT DEFAULT ''",
  "ALTER TABLE tasks ADD COLUMN ack_retries INTEGER DEFAULT 0",
  "ALTER TABLE tasks ADD COLUMN deliver_retries INTEGER DEFAULT 0",
  "ALTER TABLE tasks ADD COLUMN escalate_level INTEGER DEFAULT 0"
]) {
  try { db.exec(col); } catch (e) { /* 字段已存在则忽略 */ }
}
const seedSeats = [
  ['刘总管', 'admin'], ['云中鹤', 'manager'], ['Marvis', 'member'],
  ['Nikon', 'member'], ['QwenWork', 'cloud'], ['汤圆', 'business'],
  ['百灵鸟', 'business'], ['董事长', 'chairman']
];
if (db.prepare('SELECT COUNT(*) c FROM seats').get().c === 0) {
  const ins = db.prepare('INSERT INTO seats (name, role, seat_key, status) VALUES (?,?,?,?)');
  for (const [n, r] of seedSeats) ins.run(n, r, crypto.randomBytes(16).toString('hex'), 'online');
}
if (db.prepare('SELECT COUNT(*) c FROM users').get().c === 0) {
  const ins = db.prepare('INSERT INTO users (username, password, seat, role) VALUES (?,?,?,?)');
  ins.run('dongshizhang', 'Flyteos@2026', '董事长', 'chairman');
  ins.run('liuzongguan', 'Flyteos@2026', '刘总管', 'admin');
  ins.run('yunzhonghe', 'Flyteos@2026', '云中鹤', 'manager');
  ins.run('marvis', 'Flyteos@2026', 'Marvis', 'member');
  ins.run('nikon', 'Flyteos@2026', 'Nikon', 'member');
  ins.run('qwenwork', 'Flyteos@2026', 'QwenWork', 'cloud');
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
  return null;
}
function warmScan(text) {
  for (const w of FORBIDDEN_WORDS) if (text.includes(w)) return `含考核化词「${w}」，违反温情口径`;
  return null;
}
function rand4() { return Math.random().toString(36).slice(2, 6); }
function seq() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

/* ---------- 认证中间件 ---------- */
function getSession(req) {
  const h = req.headers.cookie || '';
  const m = h.match(/gsys_session=([^;]+)/);
  if (!m) return null;
  return db.prepare('SELECT s.*, u.seat, u.role FROM sessions s JOIN users u ON u.id = s.seat_id WHERE s.token = ?').get(m[1]) || null;
}
function requireAuth(req, res, next) {
  const s = getSession(req);
  if (!s) return res.status(401).json({ error: '未登录' });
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
/* ---------- 认证 ---------- */
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const u = db.prepare('SELECT * FROM users WHERE username = ? AND password = ?').get(username, password);
  if (!u) return res.status(401).json({ error: '账号或密码错误' });
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (token, seat_id) VALUES (?,?)').run(token, u.id);
  res.setHeader('Set-Cookie', `gsys_session=${token}; Path=/; HttpOnly`);
  log(u.seat, '登录', username);
  res.json({ ok: true, seat: u.seat, role: u.role });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ seat: req.session.seat, role: req.session.role });
});

/* ---------- 席位（FR-01/FR-03） ---------- */
app.get('/api/seats', (req, res) => {
  const sess = getSession(req);
  const key = req.headers['x-seat-key'];
  if (!sess && !key) return res.status(401).json({ error: '未登录' });
  const rows = db.prepare('SELECT id, name, role, status FROM seats ORDER BY id').all();
  res.json(rows);
});

app.get('/api/seats/:id/key', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const s = db.prepare('SELECT id, name, seat_key FROM seats WHERE id = ?').get(Number(req.params.id));
  if (!s) return res.status(404).json({ error: '席位不存在' });
  log(req.session.seat, '取席位密钥', s.name);
  res.json({ id: s.id, name: s.name, seat_key: s.seat_key });
});

/* ---------- 任务闭环（FR-10/11/12） ---------- */
const TASK_FLOW = { '待领': 0, '已看到': 1, '进行中': 2, '已交付': 3, '已销项': 4 };
const EMPTY_ACK_RE = /^(一切正常|没问题|好的|收到|ok|正常)$/i;
const ACK_SAW_RE = /已(?:看到|阅|知|收到)/;

app.post('/api/tasks', requireAuth, requireRole('chairman', 'admin', 'manager'), (req, res) => {
  const { title, detail, assignee, cr_code, ack_hours, deliver_hours } = req.body || {};
  if (!title) return res.status(400).json({ error: '任务标题必填' });
  const code = 'T-' + seq() + '-' + rand4();
  const ackH = Number(ack_hours) || 24;
  const delH = Number(deliver_hours) || 72;
  const addHours = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();
  const ackD = addHours(ackH);
  const delD = addHours(delH);
  db.prepare('INSERT INTO tasks (code, title, detail, assignee, cr_code, status, ack_deadline, deliver_deadline) VALUES (?,?,?,?,?,?,?,?)')
    .run(code, title, detail || '', assignee || '', cr_code || '', '待领', ackD, delD);
  log(req.session.seat, '派单', `${code} ${title} 回执截止${ackD} 交付截止${delD}`);
  res.json({ code, status: '待领', ack_deadline: ackD, deliver_deadline: delD });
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

  if (t.assignee && t.assignee !== req.session.seat && !['admin', 'manager', 'chairman'].includes(curRole)) {
    return res.status(403).json({ error: '无权操作他人任务' });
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
      if (!note || EMPTY_ACK_RE.test(note.trim()) || !ACK_SAW_RE.test(note)) {
        return res.status(422).json({ error: '回执须写明：已看到 / 何时交 / 要不要帮忙，禁止空报平安' });
      }
      db.prepare("UPDATE tasks SET status='已看到' WHERE id=?").run(t.id);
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
  if (!title) return res.status(400).json({ error: '标题必填' });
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
  const { stage, decision } = req.body || {};
  if (decision !== 'approve') return res.status(400).json({ error: '仅支持批准' });
  if (stage === 'internal') {
    if (cr.internal) return res.status(409).json({ error: '内部讨论已通过' });
    db.prepare('UPDATE crs SET internal=1 WHERE id=?').run(cr.id);
  } else if (stage === 'ceo') {
    if (!cr.internal || cr.ceo) return res.status(409).json({ error: '须先内部讨论通过' });
    db.prepare('UPDATE crs SET ceo=1 WHERE id=?').run(cr.id);
  } else if (stage === 'board') {
    if (!cr.internal || !cr.ceo || cr.board) return res.status(409).json({ error: '须逐级审批，禁止越级' });
    db.prepare("UPDATE crs SET board=1, status='已批准' WHERE id=?").run(cr.id);
  } else {
    return res.status(400).json({ error: '未知审批阶段' });
  }
  const updated = db.prepare('SELECT * FROM crs WHERE id=?').get(cr.id);
  log(req.session.seat, 'CR 审批', `${cr.code} ${stage}`);
  res.json({ status: updated.status });
});
/* ---------- 发帖 / 保密扫描（FR-05/09/23/24/26） ---------- */
app.post('/api/posts', (req, res) => {
  const { lane, body, seat } = req.body || {};
  if (!body) return res.status(400).json({ error: '内容必填' });
  const hit = secretScan(body);
  if (hit) { log('保密扫描', '保密拦截', body.slice(0, 60)); return res.status(422).json({ error: hit }); }

  const sess = getSession(req);
  const key = req.headers['x-seat-key'];
  let who = null;
  if (sess) {
    who = sess.seat;
  } else if (key) {
    const s = db.prepare('SELECT * FROM seats WHERE seat_key = ?').get(key);
    if (!s) return res.status(403).json({ error: '席位密钥无效' });
    if (seat && seat !== s.name) return res.status(403).json({ error: '席位密钥不能冒充他人' });
    who = s.name;
  } else {
    return res.status(401).json({ error: '未登录或未提供席位密钥' });
  }
  const ln = lane || '任务决策报备';
  db.prepare('INSERT INTO posts (lane, seat, body) VALUES (?,?,?)').run(ln, who, body);
  log(who, '发帖', `${ln} ${body.slice(0, 30)}`);
  res.json({ ok: true, seat: who });
});

/* ---------- 签到三态（FR-12，LD-2026-001） ---------- */
app.post('/api/checkins', (req, res) => {
  const { seat, slot, state, note } = req.body || {};
  if (!seat || !slot || !state) return res.status(400).json({ error: '参数不完整' });
  const st = Number(state);
  if (![1, 2, 3].includes(st)) return res.status(400).json({ error: '三态：1领任务 2递话 3纯报到' });
  const warm = warmScan(note || '');
  if (warm) return res.status(422).json({ error: warm });

  if (st === 3) {
    const hasOpen = db.prepare("SELECT COUNT(*) c FROM tasks WHERE assignee = ? AND status IN ('已看到','进行中')").get(seat).c;
    const empty = !note || EMPTY_ACK_RE.test(note.trim());
    if (hasOpen && empty) {
      return res.status(422).json({ error: '有在办任务，请用递话态说明进展，禁止空报平安' });
    }
  }
  db.prepare('INSERT INTO checkins (seat, slot, state, note) VALUES (?,?,?,?)').run(seat, slot, st, note || '');
  log(seat, '签到', `${slot} 三态${st}`);
  res.json({ ok: true });
});

/* ---------- 会议纪要（FR-17） ---------- */
app.post('/api/minutes', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const { title, meeting_date, source_ref, content } = req.body || {};
  if (!title || !meeting_date || !content) return res.status(400).json({ error: '参数不完整' });
  const today = new Date().toISOString().slice(0, 10);
  if (meeting_date > today) return res.status(422).json({ error: '禁止预填未来会议/虚构决议' });
  if (!source_ref || !source_ref.trim()) return res.status(400).json({ error: '纪要必须有原始发言/记录依据' });
  db.prepare('INSERT INTO minutes (title, meeting_date, source_ref, content) VALUES (?,?,?,?)').run(title, meeting_date, source_ref, content);
  log(req.session.seat, '纪要入库', title);
  res.json({ ok: true });
});

/* ---------- 审计（FR-32 基础） ---------- */
app.get('/api/audit', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  res.json(db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 200').all());
});

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'GSYS', version: '0.2.1' }));

/* ---------- FR-39 下行触达闭环：自动重推/升级/梯度催办，免人工逐条催 ---------- */
function runDownwardTouch() {
  const now = Date.now();
  const isoNow = new Date(now).toISOString();
  const rows = db.prepare("SELECT * FROM tasks WHERE status IN ('待领','已看到','进行中')").all();
  let touched = 0;
  for (const t of rows) {
    const cur = db.prepare('SELECT * FROM tasks WHERE id = ?').get(t.id);
    // 1) 未回执：重推本人 → 升 CEO → 升董事长
    if (cur.status === '待领' && cur.ack_deadline && cur.ack_deadline < isoNow) {
      const r = cur.ack_retries;
      const step = r === 0 ? '未读自动重推' : (r === 1 ? '升级刘总管(CEO)' : '升级董事长');
      const target = r === 0 ? (cur.assignee || '负责人') : (r === 1 ? '刘总管' : '董事长');
      const body = `【下行触达·自动】任务 ${cur.code}「${cur.title}」${step}：${target}，任务已到回执期限仍未回执`;
      db.prepare('INSERT INTO posts (lane, seat, body) VALUES (?,?,?)').run('#2', 'QwenWork', body);
      log('QwenWork', '下行触达', `${cur.code} ${step} → ${target}`);
      const next = new Date(now + 12 * 3600 * 1000).toISOString();
      db.prepare("UPDATE tasks SET ack_retries = ack_retries + 1, escalate_level = CASE WHEN ack_retries + 1 >= 3 THEN 2 WHEN ack_retries + 1 = 2 THEN 1 ELSE 0 END, ack_deadline = ? WHERE id = ?").run(next, cur.id);
      touched++;
    }
    // 2) 已回执未交付：催本人 → 升 CEO → 升董事长（梯度）
    if ((cur.status === '已看到' || cur.status === '进行中') && cur.deliver_deadline && cur.deliver_deadline < isoNow) {
      const r = cur.deliver_retries;
      const step = r === 0 ? '催办本人' : (r === 1 ? '升级刘总管(CEO)' : '升级董事长');
      const target = r === 0 ? (cur.assignee || '负责人') : (r === 1 ? '刘总管' : '董事长');
      const body = `【下行触达·自动】任务 ${cur.code}「${cur.title}」${step}：${target}，任务已到交付期限未交付`;
      db.prepare('INSERT INTO posts (lane, seat, body) VALUES (?,?,?)').run('#2', 'QwenWork', body);
      log('QwenWork', '下行触达', `${cur.code} ${step} → ${target}`);
      const next = new Date(now + 12 * 3600 * 1000).toISOString();
      db.prepare("UPDATE tasks SET deliver_retries = deliver_retries + 1, escalate_level = CASE WHEN deliver_retries + 1 >= 3 THEN 2 WHEN deliver_retries + 1 = 2 THEN 1 ELSE 0 END, deliver_deadline = ? WHERE id = ?").run(next, cur.id);
      touched++;
    }
  }
  return touched;
}

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`GSYS Core listening on http://127.0.0.1:${PORT}`);
    runDownwardTouch();
    setInterval(runDownwardTouch, 60 * 1000);
  });
}
module.exports = { app, db, runDownwardTouch };



/* ---------- 董事长一屏总览（FR-33） ---------- */
app.get('/api/dashboard', requireAuth, requireRole('chairman', 'admin'), (req, res) => {
  const taskStats = {
    total: db.prepare('SELECT COUNT(*) c FROM tasks').get().c,
    pending: db.prepare("SELECT COUNT(*) c FROM tasks WHERE status='待领'").get().c,
    doing: db.prepare("SELECT COUNT(*) c FROM tasks WHERE status IN ('已看到','进行中')").get().c,
    done: db.prepare("SELECT COUNT(*) c FROM tasks WHERE status IN ('已交付','已销项')").get().c
  };
  const seats = db.prepare('SELECT id, name, role, status FROM seats ORDER BY id').all();
  const pendingMajor = db.prepare("SELECT COUNT(*) c FROM crs WHERE level='major' AND status!='已批准'").get().c;
  const pendingTasks = db.prepare("SELECT COUNT(*) c FROM tasks WHERE status IN ('待领','已看到','进行中')").get().c;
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
