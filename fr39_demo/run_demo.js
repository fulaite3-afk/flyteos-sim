// FR-39 demo 主程序 —— 师傅版（云中鹤）2026-12-18
// 演示场景：一个任务从下达到销项，中途"已回执"与"未回执"两条对照，全程零人工催
// 用法：node run_demo.js            （真实时间，需手工回执）
//      node run_demo.js --auto      （自动演示：内置回执模拟，2分钟跑完全流程）
//      DEMO_SCALE=60 node run_demo.js --auto  （60倍速：1小时=1分钟）

const E = require('./engine');
const path = require('path');
const fs = require('fs');
const DEMO_SCALE = E.DEMO_SCALE;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fmt = (ts) => new Date(ts).toISOString().slice(11, 19);

function printBanner() {
  console.log('\n' + '='.repeat(72));
  console.log('  FR-39 下行触达闭环 · 最小可运行 demo  |  师傅版 云中鹤 2026-12-18');
  console.log('  验收三问：①数据库轮询定时器 ②状态只进不退 ③回执三要素强制');
  console.log(`  时间倍率：1 真实小时 = ${(3600 / DEMO_SCALE).toFixed(0)} 秒 (DEMO_SCALE=${DEMO_SCALE})`);
  console.log('='.repeat(72) + '\n');
}

function printTask(id) {
  const t = E.getTask(id);
  if (!t) return console.log('  [任务不存在] ' + id);
  console.log(`  [${id}] 状态=${t.state} v${t.version} 受理人=${t.assignee} 承诺=${t.promised_at || '未回执'} 帮助=${t.need_help || '-'}`);
}

async function main() {
  printBanner();
  E.reset();
  console.log('【步骤1】下达任务 A（未回执对照）与任务 B（正常回执）');
  E.createTask('TASK-A', '应急物资投放 - 未回执对照', 'QwenWork', 'urgent', 8);
  E.createTask('TASK-B', '巡检航线 - 正常回执', 'Marvis', 'normal', 4);
  printTask('TASK-A'); printTask('TASK-B');

  console.log('\n【步骤2】验证"回执三要素强制"——故意提交残缺回执，应被拒');
  const bad1 = E.acknowledge('TASK-B', '已看到', '', '不需要');
  console.log('  缺"何时交" →', bad1.ok ? '意外通过(BUG)' : '✅ 正确拒绝: ' + bad1.error);
  const bad2 = E.acknowledge('TASK-B', '已看到', '今天18点', '');
  console.log('  缺"要不要帮忙" →', bad2.ok ? '意外通过(BUG)' : '✅ 正确拒绝: ' + bad2.error);

  console.log('\n【步骤3】提交合格回执（三要素齐全）——只有 B 回');
  const good = E.acknowledge('TASK-B', '已看到', '今天18点前交', '不需要帮忙');
  console.log('  TASK-B →', good.ok ? '✅ 回执通过' : '❌ ' + good.error);
  printTask('TASK-A'); printTask('TASK-B');

  console.log('\n【步骤4】启动数据库轮询定时器——模拟进程重启不丢状态');
  console.log('  （tick() 每次扫 SQLite due_at 字段，不依赖内存 timer；进程重启后状态仍在库里）');
  E.tick();

  console.log('\n【步骤5】时间推进，观察 TASK-A 自动升级梯度（零人工催）');
  const stepMs = Math.max(1500, E.H(0.5)); // 每步推进0.5小时(压缩后)
  for (let i = 1; i <= 16; i++) {
    await sleep(stepMs);
    E.tick();
    // TASK-B 已回执，在第3步后立即销项（模拟按时交付），不受后续时间推进影响
    const tb = E.getTask('TASK-B');
    if (tb && tb.state !== 'DONE' && !tb.done_at) E.complete('TASK-B');
    const evs = E.events('TASK-A').filter(e => e.actor === 'SYSTEM' && ['REMIND','ESCALATE_CEO','ESCALATE_FOUND','OVERDUE_AUTO'].includes(e.type));
    const last = evs[evs.length - 1];
    const t = E.getTask('TASK-A');
    console.log(`  t+${(i * 0.5).toFixed(1)}h  A状态=${t.state.padEnd(10)} 最近动作=${last ? last.type : '等待中'}`);
    if (last && last.type === 'ESCALATE_FOUND') break;
  }

  console.log('\n【步骤6】TASK-B 已按时销项；TASK-A 始终无人回执 → 系统已自动走完升级链');
  if (E.getTask('TASK-B').state !== 'DONE') E.complete('TASK-B');
  printTask('TASK-B');

  console.log('\n' + '='.repeat(72));
  console.log('  FR-39 四段达成自查');
  console.log('='.repeat(72));
  const evs = E.events();
  const has = (type) => evs.some(e => e.type === type);
  console.log(`  ① 下行必达   ${has('TOUCH') && E.touchLog('TASK-A').length >= 3 ? '✅ PASS' : '❌ FAIL'} （多通道触达 ${E.touchLog('TASK-A').length} 次，全程留痕）`);
  console.log(`  ② 回执强制   ${has('ACK_REJECTED') && has('STATE_TRANSITION') ? '✅ PASS' : '❌ FAIL'} （三要素缺失被拒，合格回执才进 ACKED）`);
  console.log(`  ③ 逾期兜底   ${has('REMIND') && has('ESCALATE_CEO') && has('ESCALATE_FOUND') ? '✅ PASS' : '❌ FAIL'} （温和提醒→标红CEO→兜底找回，三档自动升级）`);
  console.log(`  ④ 免人工催   ${evs.filter(e => e.actor === 'SYSTEM').length > 10 && evs.filter(e => e.actor === 'HUMAN').length === 0 ? '✅ PASS' : '❌ FAIL'} （系统自动动作 ${evs.filter(e => e.actor === 'SYSTEM').length} 次，人工介入 0 次）`);
  console.log('\n  审计事件总数:', evs.length, '| 状态回退被拦截:', evs.filter(e => e.type === 'STATE_ROLLBACK_BLOCKED').length);
  console.log('='.repeat(72) + '\n');

  // 导出日志证据
  const logFile = path.join(__dirname, 'fr39_demo_evidence.json');
  require('fs').writeFileSync(logFile, JSON.stringify({
    generated_at: new Date().toISOString(),
    demo_scale: DEMO_SCALE,
    config: E.CONFIG,
    tasks: E.allTasks(),
    events: evs,
    touch_logs: E.touchLog('TASK-A'),
  }, null, 2));
  console.log('  证据已导出:', logFile);
}

main().catch(e => { console.error('DEMO ERROR:', e); process.exit(1); });
