'use strict';
/* 条件 A 补充 A-6/AS-6：进程重启后值守调度器续跑验证子进程
 * 仅加载库并执行一次 runDownwardTouch（内部调用 runDutyTouch；不启 HTTP / 不依赖内存 timer），
 * 用于证明待回执值守任务、时限、重推与升级计数从库内恢复续跑。
 */
const { db, runDownwardTouch, SYSTEM_SEAT } = require('../server.js');
const touched = runDownwardTouch();
const duties = db.prepare('SELECT id, duty_type, status, ack_retries, escalate_level FROM duties ORDER BY id').all();
const events = db.prepare('SELECT duty_id, event_type, detail_category FROM duty_events ORDER BY id').all();
console.log(JSON.stringify({ touched, systemSeat: SYSTEM_SEAT, duties, events }));
db.close();
