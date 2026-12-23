// FR-39 下行触达闭环 - 最小可运行 demo
// 师傅版（云中鹤）2026-12-18 —— 给董事会的验收演示
// 三条验收线：①数据库轮询定时器（非内存timer）②状态只进不退 ③回执三要素强制

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, 'fr39_demo.db');
const db = new DatabaseSync(DB_PATH);

// 演示模式：把小时压缩成秒，让董事会 2 分钟看完完整升级梯度
const DEMO_SCALE = parseInt(process.env.DEMO_SCALE || '1', 10); // 1=真实小时(手工演示), 3600=1秒=1小时
const H = (hours) => Math.round(hours * 3600 * 1000 / DEMO_SCALE); // 真实毫秒

// 配置表：升级阈值参数化（不硬编码，董事会定稿改配置即可）
const CONFIG = {
  channel_retry: [30, 30, 60],      // 分钟：重推间隔
  ack_timeout_normal: 4,            // 小时：普通任务回执超时
  ack_timeout_urgent: 1,            // 小时：紧急任务回执超时
  escalation: [1, 2, 6],            // T+阈值倍数：温和提醒/标红CEO/兜底找回
  max_repush: 3,
};

db.exec(`
  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    assignee TEXT NOT NULL,
    urgency TEXT DEFAULT 'normal',
    state TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    ack_due_at INTEGER NOT NULL,
    deliver_due_at INTEGER,
    promised_at TEXT,
    need_help TEXT,
    acked_at INTEGER,
    done_at INTEGER,
    version INTEGER DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    type TEXT NOT NULL,
    level TEXT NOT NULL,
    message TEXT NOT NULL,
    channel TEXT,
    actor TEXT DEFAULT 'SYSTEM'
  );
  CREATE TABLE IF NOT EXISTS touch_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    channel TEXT NOT NULL,
    result TEXT NOT NULL,
    note TEXT
  );
  CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT);
`);

// 状态机：只进不退。任何回退都记补偿事件，不静默改
const STATE_RANK = { CREATED: 0, DELIVERED: 1, ACKED: 2, IN_PROGRESS: 3, DONE: 4, OVERDUE: 5, ESCALATED: 6 };
function transition(id, from, to, reason) {
  if (STATE_RANK[to] < STATE_RANK[from]) {
    // 回退：写补偿记录，拒绝静默改状态
    log(id, 'STATE_ROLLBACK_BLOCKED', 'WARN', `拒绝回退 ${from}→${to}：${reason}`);
    return false;
  }
  db.prepare('UPDATE tasks SET state=?, version=version+1 WHERE id=?').run(to, id);
  log(id, 'STATE_TRANSITION', 'INFO', `${from} → ${to}（${reason}）`);
  return true;
}

function log(taskId, type, level, message, channel, actor) {
  db.prepare('INSERT INTO events(task_id,ts,type,level,message,channel,actor) VALUES(?,?,?,?,?,?,?)')
    .run(taskId, Date.now(), type, level, message, channel || '', actor || 'SYSTEM');
}

function touch(taskId, channel, result, note) {
  db.prepare('INSERT INTO touch_log(task_id,ts,channel,result,note) VALUES(?,?,?,?,?)')
    .run(taskId, Date.now(), channel, result, note || '');
  log(taskId, 'TOUCH', result === 'DELIVERED' ? 'INFO' : 'WARN', `触达[${channel}] ${result}${note ? ' - ' + note : ''}`, channel);
}

const CHANNELS = ['GSYS站内信', 'Issue评论', '会议通道WS'];

// 下达任务：进入 DELIVERED，多通道触达
function createTask(id, title, assignee, urgency, deliverInHours) {
  const now = Date.now();
  const timeoutH = urgency === 'urgent' ? CONFIG.ack_timeout_urgent : CONFIG.ack_timeout_normal;
  db.prepare(`INSERT INTO tasks(id,title,assignee,urgency,state,created_at,ack_due_at,deliver_due_at,version)
              VALUES(?,?,?,?,?,?,?,?,0)`)
    .run(id, title, assignee, urgency, 'CREATED', now, now + H(timeoutH),
         deliverInHours ? now + H(deliverInHours) : null);
  transition(id, 'CREATED', 'DELIVERED', '任务下达');
  for (const ch of CHANNELS) touch(id, ch, 'DELIVERED', '首次触达');
  log(id, 'DELIVERED', 'INFO', `任务已下达，强制作废"发出去就算数"：等待已阅回执（限时 ${timeoutH}h）`);
  return getTask(id);
}

// 回执：必须三要素齐全（已看到/何时交/要不要帮忙），缺一视为未回执
function acknowledge(id, seen, when, help) {
  const t = getTask(id);
  if (!t) return { ok: false, error: '任务不存在' };
  if (t.state !== 'DELIVERED' && t.state !== 'ACKED' && t.state !== 'OVERDUE') {
    return { ok: false, error: `当前状态 ${t.state} 不接受回执` };
  }
  const missing = [];
  if (!seen || !/已看到|已阅|看到/.test(seen)) missing.push('已看到');
  if (!when || when.trim() === '') missing.push('何时交');
  if (help === undefined || help === null || help.trim() === '') missing.push('要不要帮忙');
  if (missing.length) {
    log(id, 'ACK_REJECTED', 'WARN', `回执三要素缺失：${missing.join('/')} —— 视为未回执`);
    return { ok: false, error: `回执无效，缺：${missing.join('、')}（已看到/何时交/要不要帮忙三要素强制）` };
  }
  db.prepare('UPDATE tasks SET promised_at=?, need_help=?, acked_at=? WHERE id=?')
    .run(when, help, Date.now(), id);
  transition(id, t.state, 'ACKED', `回执齐全：${when} / 需帮助=${help}`);
  return { ok: true, task: getTask(id) };
}

function complete(id) {
  const t = getTask(id);
  if (!t) return { ok: false, error: '任务不存在' };
  transition(id, t.state, 'DONE', '任务销项');
  db.prepare('UPDATE tasks SET done_at=? WHERE id=?').run(Date.now(), id);
  return { ok: true, task: getTask(id) };
}

function getTask(id) {
  return db.prepare('SELECT * FROM tasks WHERE id=?').get(id) || null;
}
function allTasks() {
  return db.prepare('SELECT * FROM tasks ORDER BY created_at DESC').all();
}
function events(taskId) {
  return taskId
    ? db.prepare('SELECT * FROM events WHERE task_id=? ORDER BY ts,id').all(taskId)
    : db.prepare('SELECT * FROM events ORDER BY ts,id').all();
}
function touchLog(taskId) {
  return db.prepare('SELECT * FROM touch_log WHERE task_id=? ORDER BY ts,id').all(taskId);
}

// 核心：数据库轮询定时器（不是内存 timer —— 进程重启不丢状态）
// 每次 tick 扫描 due_at，驱动重推/升级/逾期兜底，全程零人工干预
function tick() {
  const now = Date.now();
  const rows = db.prepare("SELECT * FROM tasks WHERE state NOT IN ('DONE')").all();
  for (const t of rows) {
    const timeoutH = t.urgency === 'urgent' ? CONFIG.ack_timeout_urgent : CONFIG.ack_timeout_normal;
    const due = t.ack_due_at;
    // 未回执状态集合：DELIVERED / OVERDUE / ESCALATED 都算"仍未回执"，继续升级
    const unacked = ['DELIVERED', 'OVERDUE', 'ESCALATED'].includes(t.state);

    if (unacked && now >= due) {
      // 计算已过多久（按阈值倍数）
      const elapsedH = (now - (t.created_at)) / (3600 * 1000 / DEMO_SCALE);
      const ratio = elapsedH / timeoutH;
      const level = ratio >= CONFIG.escalation[2] ? 'ESCALATE_FOUND'
                  : ratio >= CONFIG.escalation[1] ? 'ESCALATE_CEO'
                  : ratio >= CONFIG.escalation[0] ? 'REMIND' : null;
      if (level) {
        const last = db.prepare("SELECT ts FROM events WHERE task_id=? AND type=? ORDER BY ts DESC LIMIT 1").get(t.id, level);
        // 每个升级档只触发一次（严格去重，防骚扰）
        if (!last) {
          const MSGS = {
            REMIND: '温和提醒：还记得这个任务吗？方便时给个回执就好（已看到/何时交/要不要帮忙）',
            ESCALATE_CEO: '已标红推 CEO 一屏：任务超时未回执，请关注',
            ESCALATE_FOUND: '兜底找回：已升董事长一屏，请协助确认任务状态',
          };
          log(t.id, level, level === 'REMIND' ? 'INFO' : 'ALERT', MSGS[level], 'GSYS站内信');
          if (level !== 'REMIND') transition(t.id, t.state, 'ESCALATED', level);
          // 通道重推（上限3次）
          const repushCount = db.prepare("SELECT COUNT(*) c FROM touch_log WHERE task_id=? AND note LIKE '重推%'").get(t.id).c;
          if (repushCount < CONFIG.max_repush) {
            const ch = CHANNELS[repushCount % CHANNELS.length];
            touch(t.id, ch, 'REPUSH', `重推第${repushCount + 1}次（未回执自动）`);
          }
        }
      }
    }

    // 逾期兜底：承诺交付时间到了还没 DONE
    if (t.deliver_due_at && now >= t.deliver_due_at && t.state !== 'DONE' && t.state !== 'OVERDUE') {
      transition(t.id, t.state, 'OVERDUE', '交付到期未销项——自动梯度催办');
      log(t.id, 'OVERDUE_AUTO', 'ALERT', '任务已逾期，系统自动催办并升 CEO 一屏（无需人工追）', 'GSYS站内信');
    }
  }
}

function reset() {
  db.exec('DELETE FROM events; DELETE FROM touch_log; DELETE FROM tasks;');
}

module.exports = { db, CONFIG, H, DEMO_SCALE, createTask, acknowledge, complete, getTask, allTasks, events, touchLog, tick, reset, transition, log, touch };
