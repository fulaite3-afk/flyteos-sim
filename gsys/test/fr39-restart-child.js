'use strict';
/* FR-39 补充③：进程重启后 tick 独立验证子进程
 * 仅加载库并执行一次 runDownwardTouch（不启动 HTTP / 不依赖内存 timer / setInterval），
 * 用于证明升级扫描只依赖数据库状态，进程重启后仍能扫到未回执任务并升兜底档。
 */
const { db, runDownwardTouch, SYSTEM_SEAT } = require('../server.js');
const touched = runDownwardTouch();
const rows = db.prepare('SELECT code, status, escalate_level FROM tasks ORDER BY id').all();
console.log(JSON.stringify({ touched, systemSeat: SYSTEM_SEAT, rows }));
db.close();
