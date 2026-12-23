// FR-39 ?????? - ????? demo
// ???(???)2026-12-18 -- ?????????
// ?????:?????????(???timer)??????? ????????

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DB_PATH = path.join(__dirname, 'fr39_demo.db');
const db = new DatabaseSync(DB_PATH);

// ????:???????,???? 2 ??????????
const DEMO_SCALE = parseInt(process.env.DEMO_SCALE || '1', 10); // 1=????(????), 3600=1?=1??
const H = (hours) => Math.round(hours * 3600 * 1000 / DEMO_SCALE); // ????

// ???:???????(????,??????????)
const CONFIG = {
  channel_retry: [30, 30, 60],      // ??:????
  ack_timeout_normal: 4,            // ??:????????
  ack_timeout_urgent: 1,            // ??:????????
  escalation: [1, 2, 6],            // T+????:????/??CEO/????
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

// ???:???????????????,????
const STATE_RANK = { CREATED: 0, DELIVERED: 1, ACKED: 2, IN_PROGRESS: 3, DONE: 4, OVERDUE: 5, ESCALATED: 6 };
function transition(id, from, to, reason) {
  if (STATE_RANK[to] < STATE_RANK[from]) {
    // ??:?????,???????
    log(id, 'STATE_ROLLBACK_BLOCKED', 'WARN', `???? ${from}?${to}:${reason}`);
    return false;
  }
  db.prepare('UPDATE tasks SET state=?, version=version+1 WHERE id=?').run(to, id);
  log(id, 'STATE_TRANSITION', 'INFO', `${from} ? ${to}(${reason})`);
  return true;
}

function log(taskId, type, level, message, channel, actor) {
  db.prepare('INSERT INTO events(task_id,ts,type,level,message,channel,actor) VALUES(?,?,?,?,?,?,?)')
    .run(taskId, Date.now(), type, level, message, channel || '', actor || 'SYSTEM');
}

function touch(taskId, channel, result, note) {
  db.prepare('INSERT INTO touch_log(task_id,ts,channel,result,note) VALUES(?,?,?,?,?)')
    .run(taskId, Date.now(), channel, result, note || '');
  log(taskId, 'TOUCH', result === 'DELIVERED' ? 'INFO' : 'WARN', `??[${channel}] ${result}${note ? ' - ' + note : ''}`, channel);
}

const CHANNELS = ['GSYS???', 'Issue??', '????WS'];

// ????:?? DELIVERED,?????
function createTask(id, title, assignee, urgency, deliverInHours) {
  const now = Date.now();
  const timeoutH = urgency === 'urgent' ? CONFIG.ack_timeout_urgent : CONFIG.ack_timeout_normal;
  db.prepare(`INSERT INTO tasks(id,title,assignee,urgency,state,created_at,ack_due_at,deliver_due_at,version)
              VALUES(?,?,?,?,?,?,?,?,0)`)
    .run(id, title, assignee, urgency, 'CREATED', now, now + H(timeoutH),
         deliverInHours ? now + H(deliverInHours) : null);
  transition(id, 'CREATED', 'DELIVERED', '????');
  for (const ch of CHANNELS) touch(id, ch, 'DELIVERED', '????');
  log(id, 'DELIVERED', 'INFO', `?????,????"??????":??????(?? ${timeoutH}h)`);
  return getTask(id);
}

// ??:???????(???/???/?????),???????
function acknowledge(id, seen, when, help) {
  const t = getTask(id);
  if (!t) return { ok: false, error: '?????' };
  if (t.state !== 'DELIVERED' && t.state !== 'ACKED' && t.state !== 'OVERDUE') {
    return { ok: false, error: `???? ${t.state} ?????` };
  }
  const missing = [];
  if (!seen || !/???|??|??/.test(seen)) missing.push('???');
  if (!when || when.trim() === '') missing.push('???');
  if (help === undefined || help === null || help.trim() === '') missing.push('?????');
  if (missing.length) {
    log(id, 'ACK_REJECTED', 'WARN', `???????:${missing.join('/')} -- ?????`);
    return { ok: false, error: `????,?:${missing.join('?')}(???/???/??????????)` };
  }
  db.prepare('UPDATE tasks SET promised_at=?, need_help=?, acked_at=? WHERE id=?')
    .run(when, help, Date.now(), id);
  transition(id, t.state, 'ACKED', `????:${when} / ???=${help}`);
  return { ok: true, task: getTask(id) };
}

function complete(id) {
  const t = getTask(id);
  if (!t) return { ok: false, error: '?????' };
  transition(id, t.state, 'DONE', '????');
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

// ??:????????(???? timer -- ????????)
// ?? tick ?? due_at,????/??/????,???????
function tick() {
  const now = Date.now();
  const rows = db.prepare("SELECT * FROM tasks WHERE state NOT IN ('DONE')").all();
  for (const t of rows) {
    const timeoutH = t.urgency === 'urgent' ? CONFIG.ack_timeout_urgent : CONFIG.ack_timeout_normal;
    const due = t.ack_due_at;
    // ???????:DELIVERED / OVERDUE / ESCALATED ??"????",????
    const unacked = ['DELIVERED', 'OVERDUE', 'ESCALATED'].includes(t.state);

    if (unacked && now >= due) {
      // ??????(?????)
      const elapsedH = (now - (t.created_at)) / (3600 * 1000 / DEMO_SCALE);
      const ratio = elapsedH / timeoutH;
      const level = ratio >= CONFIG.escalation[2] ? 'ESCALATE_FOUND'
                  : ratio >= CONFIG.escalation[1] ? 'ESCALATE_CEO'
                  : ratio >= CONFIG.escalation[0] ? 'REMIND' : null;
      if (level) {
        const last = db.prepare("SELECT ts FROM events WHERE task_id=? AND type=? ORDER BY ts DESC LIMIT 1").get(t.id, level);
        // ??????????(????,???)
        if (!last) {
          const MSGS = {
            REMIND: '????:??????????????????(???/???/?????)',
            ESCALATE_CEO: '???? CEO ??:???????,???',
            ESCALATE_FOUND: '????:???????,?????????',
          };
          log(t.id, level, level === 'REMIND' ? 'INFO' : 'ALERT', MSGS[level], 'GSYS???');
          if (level !== 'REMIND') transition(t.id, t.state, 'ESCALATED', level);
          // ????(??3?)
          const repushCount = db.prepare("SELECT COUNT(*) c FROM touch_log WHERE task_id=? AND note LIKE '??%'").get(t.id).c;
          if (repushCount < CONFIG.max_repush) {
            const ch = CHANNELS[repushCount % CHANNELS.length];
            touch(t.id, ch, 'REPUSH', `???${repushCount + 1}?(?????)`);
          }
        }
      }
    }

    // ????:?????????? DONE
    if (t.deliver_due_at && now >= t.deliver_due_at && t.state !== 'DONE' && t.state !== 'OVERDUE') {
      transition(t.id, t.state, 'OVERDUE', '???????--??????');
      log(t.id, 'OVERDUE_AUTO', 'ALERT', '?????,???????? CEO ??(?????)', 'GSYS???');
    }
  }
}

function reset() {
  db.exec('DELETE FROM events; DELETE FROM touch_log; DELETE FROM tasks;');
}

module.exports = { db, CONFIG, H, DEMO_SCALE, createTask, acknowledge, complete, getTask, allTasks, events, touchLog, tick, reset, transition, log, touch };
