'use strict';
/* FR-39 下行触达闭环验证（独立库，不干扰主库/验收测试） */
const path = require('path');
const fs = require('fs');
process.env.GSYS_DB = path.join(__dirname, 'gsys-fr39-test.db');
const testDb = process.env.GSYS_DB;
if (fs.existsSync(testDb)) fs.unlinkSync(testDb);

const { db, runDownwardTouch } = require('../server.js');

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name); }
}

const isoPast = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const isoFuture = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

// 任务A：未回执超限
db.prepare("INSERT INTO tasks (code,title,detail,assignee,cr_code,status,ack_deadline,deliver_deadline,ack_retries,deliver_retries,escalate_level) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
  .run('T-FR39-A','未回执测试任务','','Marvis','','待领', isoPast(1), isoFuture(72), 0, 0, 0);

// 第一次触发：未读自动重推
runDownwardTouch();
let t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A1 未读自动重推(ack_retries=1)', t.ack_retries === 1);
ok('A1 未升级(escalate=0)', t.escalate_level === 0);
let p = db.prepare("SELECT * FROM posts WHERE body LIKE '%未读自动重推%' ORDER BY id DESC LIMIT 1").get();
ok('A1 递话入#2通道', p && p.lane === '#2');
ok('A1 审计留痕', db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='下行触达'").get().c >= 1);

// 第二次触发：升 CEO（先把 deadline 拨回过去）
db.prepare("UPDATE tasks SET ack_deadline=? WHERE code=?").run(isoPast(1), 'T-FR39-A');
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A2 升级刘总管(escalate=1)', t.escalate_level === 1 && t.ack_retries === 2);

// 第三次触发：升董事长
db.prepare("UPDATE tasks SET ack_deadline=? WHERE code=?").run(isoPast(1), 'T-FR39-A');
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-A'").get();
ok('A3 升级董事长(escalate=2)', t.escalate_level === 2 && t.ack_retries === 3);

// 任务B：已回执未交付 → 梯度催办
db.prepare("INSERT INTO tasks (code,title,detail,assignee,cr_code,status,ack_deadline,deliver_deadline,ack_retries,deliver_retries,escalate_level) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
  .run('T-FR39-B','到期未交付任务','','Nikon','','已看到', isoFuture(24), isoPast(1), 0, 0, 0);
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-B'").get();
ok('B1 催办本人(deliver_retries=1)', t.deliver_retries === 1 && t.escalate_level === 0);
db.prepare("UPDATE tasks SET deliver_deadline=? WHERE code=?").run(isoPast(1), 'T-FR39-B');
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-B'").get();
ok('B2 升级刘总管', t.escalate_level === 1 && t.deliver_retries === 2);
db.prepare("UPDATE tasks SET deliver_deadline=? WHERE code=?").run(isoPast(1), 'T-FR39-B');
runDownwardTouch();
t = db.prepare("SELECT * FROM tasks WHERE code='T-FR39-B'").get();
ok('B3 升级董事长', t.escalate_level === 2 && t.deliver_retries === 3);

// 已销项任务不应再被催
db.prepare("INSERT INTO tasks (code,title,detail,assignee,cr_code,status,ack_deadline,deliver_deadline,ack_retries,deliver_retries,escalate_level) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
  .run('T-FR39-C','已销项任务','','汤圆','','已销项', isoPast(1), isoPast(1), 0, 0, 0);
const before = db.prepare('SELECT COUNT(*) c FROM posts').get().c;
runDownwardTouch();
const after = db.prepare('SELECT COUNT(*) c FROM posts').get().c;
ok('C 已销项不再催办', after === before);

console.log('结果: ' + pass + ' 通过, ' + fail + ' 失败');
process.exit(fail > 0 ? 1 : 0);
