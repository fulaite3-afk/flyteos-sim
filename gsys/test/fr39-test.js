'use strict';
/* FR-39 下行触达闭环专项测试 — 按师傅 12-18 拍板口径
 * 覆盖：重推 30/30/60 上限 3 次、升级 2×/6×、回执三要素、审计 only-append 触发器、已销项不催
 */
const path = require('path');
const fs = require('fs');
process.env.GSYS_DB = path.join(__dirname, 'gsys-fr39-test.db');
const testDb = process.env.GSYS_DB;
if (fs.existsSync(testDb)) fs.unlinkSync(testDb);

const { db, runDownwardTouch, FR39, ackTriplet } = require('../server.js');

let pass = 0, fail = 0;
function ok(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' | ' + JSON.stringify(extra).slice(0, 160) : '')); }
}
const isoPast = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const isoFuture = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();
const isoPastMin = (m) => new Date(Date.now() - m * 60 * 1000).toISOString();

/* ---------- 0. 参数定死（师傅 12-18 拍板） ---------- */
ok('P1 回执阈值 普通4h/紧急1h', FR39.ack_hours_normal === 4 && FR39.ack_hours_urgent === 1, FR39);
ok('P2 重推间隔 30/30/60 上限3次', JSON.stringify(FR39.repush_minutes) === '[30,30,60]' && FR39.max_repush === 3, FR39.repush_minutes);
ok('P3 升级梯度 2x/6x', JSON.stringify(FR39.escalate_mult) === '[2,6]', FR39.escalate_mult);

/* ---------- D. 回执三要素 ---------- */
ok('D1 三要素齐全通过', ackTriplet('已看到，今天内完成，无需帮忙').length === 0, ackTriplet('已看到，今天内完成，无需帮忙'));
ok('D2 空报平安全缺', ackTriplet('一切正常').length === 3, ackTriplet('一切正常'));
ok('D3 缺要不要帮忙被识别', ackTriplet('已看到，今天内完成').includes('要不要帮忙'), ackTriplet('已看到，今天内完成'));
ok('D4 缺何时交被识别', ackTriplet('已看到，无需帮忙').includes('何时交'), ackTriplet('已看到，无需帮忙'));
ok('D5 待批复后+无需帮忙通过', ackTriplet('已看到，待批复后开工，无需帮忙').length === 0, ackTriplet('已看到，待批复后开工，无需帮忙'));

/* ---------- A. 未回执：重推 30/30/60 → 2x 推 CEO → 6x 兜底 ---------- */
const ins = db.prepare("INSERT INTO tasks (code,title,detail,assignee,cr_code,status,priority,ack_deadline,deliver_deadline,ack_retries,deliver_retries,escalate_level,next_repush_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
ins.run('T-FR39-A', '未回执重推测试', '', 'Marvis', '', '待领', 'normal', isoPast(1), isoFuture(72), 0, 0, 0, '');

runDownwardTouch();
let t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A1 首次到期自动重推本人(ack_retries=1)', t.ack_retries === 1, t.ack_retries);
ok('A1 首次不升级(escalate=0)', t.escalate_level === 0, t.escalate_level);
let p = db.prepare("SELECT * FROM posts WHERE body LIKE '%未读自动重推%' ORDER BY id DESC LIMIT 1").get();
ok('A1 递话入#2通道', !!p && p.lane === '#2', p && p.lane);
ok('A1 审计留痕', db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='下行触达'").get().c >= 1);
const gap1 = t.next_repush_at ? (new Date(t.next_repush_at).getTime() - Date.now()) / 60000 : -1;
ok('A1 下次重推间隔约30分钟', gap1 > 28 && gap1 < 32, gap1.toFixed(1));

runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A2 30分钟内不重复重推(去重)', t.ack_retries === 1, t.ack_retries);

db.prepare("UPDATE tasks SET next_repush_at=? WHERE code='T-FR39-A'").run(isoPastMin(1));
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A3 第2次重推(ack_retries=2)', t.ack_retries === 2, t.ack_retries);

db.prepare("UPDATE tasks SET next_repush_at=? WHERE code='T-FR39-A'").run(isoPastMin(1));
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A4 第3次重推(ack_retries=3)', t.ack_retries === 3, t.ack_retries);

db.prepare("UPDATE tasks SET next_repush_at=? WHERE code='T-FR39-A'").run(isoPastMin(1));
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A5 上限3次不再重推', t.ack_retries === 3, t.ack_retries);

db.prepare("UPDATE tasks SET ack_deadline=? WHERE code='T-FR39-A'").run(isoPast(2 * 4 + 0.2));
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A6 T+2x阈值 升级刘总管CEO(escalate=1)', t.escalate_level === 1, t.escalate_level);

db.prepare("UPDATE tasks SET ack_deadline=? WHERE code='T-FR39-A'").run(isoPast(6 * 4 + 0.2));
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A7 T+6x阈值 兜底找回董事长(escalate=2)', t.escalate_level === 2, t.escalate_level);

/* ---------- B. 已回执未交付：催办 30/30/60 → 2x CEO → 6x 兜底 ---------- */
ins.run('T-FR39-B', '交付梯度催办测试', '', 'Nikon', '', '已看到', 'normal', isoFuture(4), isoPast(1), 0, 0, 0, '');
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-B'").get();
ok('B1 交付到期催办本人(deliver_retries=1)', t.deliver_retries === 1 && t.escalate_level === 0, { d: t.deliver_retries, e: t.escalate_level });

db.prepare("UPDATE tasks SET next_repush_at=? WHERE code='T-FR39-B'").run(isoPastMin(1));
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-B'").get();
ok('B2 第2次催办(deliver_retries=2)', t.deliver_retries === 2, t.deliver_retries);

db.prepare("UPDATE tasks SET next_repush_at=? WHERE code='T-FR39-B'").run(isoPastMin(1));
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-B'").get();
ok('B3 第3次催办(deliver_retries=3)', t.deliver_retries === 3, t.deliver_retries);

db.prepare("UPDATE tasks SET deliver_deadline=? WHERE code='T-FR39-B'").run(isoPast(2 * 72 + 0.5));
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-B'").get();
ok('B4 交付T+2x 升级CEO(escalate=1)', t.escalate_level === 1, t.escalate_level);

db.prepare("UPDATE tasks SET deliver_deadline=? WHERE code='T-FR39-B'").run(isoPast(6 * 72 + 0.5));
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-B'").get();
ok('B5 交付T+6x 兜底董事长(escalate=2)', t.escalate_level === 2, t.escalate_level);

/* ---------- C. 已销项不再催 ---------- */
ins.run('T-FR39-C', '已销项不催测试', '', '汤圆', '', '已销项', 'normal', isoPast(1), isoPast(1), 0, 0, 0, '');
const before = db.prepare('SELECT COUNT(*) c FROM posts').get().c;
runDownwardTouch();
const after = db.prepare('SELECT COUNT(*) c FROM posts').get().c;
ok('C 已销项不再催办', after === before, { before, after });

/* ---------- E. 审计 only-append（数据库层） ---------- */
let updBlocked = false;
try { db.exec("UPDATE audit_log SET action='篡改' WHERE id=1"); } catch (e) { updBlocked = true; }
ok('E1 审计UPDATE被数据库拦截', updBlocked);
let delBlocked = false;
try { db.exec('DELETE FROM audit_log WHERE id=1'); } catch (e) { delBlocked = true; }
ok('E2 审计DELETE被数据库拦截', delBlocked);

console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail > 0 ? 1 : 0);
