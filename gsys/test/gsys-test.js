'use strict';
/* GSYS MVP 验收测试（对应 SRS 第八节）
 * 自包含：临时库 + 随机端口；已适配 S2 首登强制改密、S3 密钥轮换换发、L2 CSRF、签到鉴权
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const testDb = path.join(os.tmpdir(), `gsys-accept-test-${process.pid}.db`);
if (fs.existsSync(testDb)) fs.unlinkSync(testDb);
process.env.GSYS_DB = testDb;
const { app, db } = require('../server.js');

let BASE = '';
let cookie = '';
let csrf = '';
let pass = 0, fail = 0;
async function req(method, p, body, headers = {}) {
  const h = { 'Content-Type': 'application/json', cookie, ...headers };
  if (csrf && !('X-Seat-Key' in headers)) h['X-CSRF-Token'] = csrf;
  const res = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie');
  if (sc) {
    const c = sc.split(';')[0];
    if (c && !c.endsWith('=')) cookie = c;
  }
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data };
}
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS', name); }
  else { fail++; console.log('FAIL', name, extra ? JSON.stringify(extra).slice(0, 200) : ''); }
}
(async () => {
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  BASE = `http://127.0.0.1:${server.address().port}`;

  // 登录（董事长）：初始口令登录后必须改密（S2）
  let r = await req('POST', '/api/login', { username: 'dongshizhang', password: 'Flyteos@2026' });
  csrf = r.data && r.data.csrfToken;
  check('董事长登录', r.status === 200 && r.data.must_change_password === true, r.data);
  // 首登改密（原口令 → 强口令；改密后旧会话失效并换发新 csrfToken）
  r = await req('POST', '/api/change-password', { old_password: 'Flyteos@2026', new_password: 'Gsys@2026#Test1' });
  if (r.data && r.data.csrfToken) csrf = r.data.csrfToken;
  r = await req('GET', '/api/me');
  check('身份=chairman', r.data.role === 'chairman' && r.data.must_change_password === false, r.data);

  // 验收1：席位建档
  r = await req('GET', '/api/seats');
  check('验收1: 7+1席位建档', r.data.length >= 8, r.data.length);
  const qw = r.data.find(s => s.name === 'QwenWork');
  // S3：席位密钥仅通过轮换换发一次性明文（不再可取回）
  const rotateRes = await req('POST', `/api/seats/${qw.id}/key/rotate`, {});
  const key = rotateRes.data && rotateRes.data.seat_key;

  // 验收2：四步闭环 + 跳步拦截 + 空报平安拦截
  r = await req('POST', '/api/tasks', { title: '验收测试任务', detail: '测试四步闭环', assignee: 'QwenWork' });
  const taskCode = r.data.code; const tid = (await req('GET', '/api/tasks')).data.find(t => t.code === taskCode).id;
  check('派单成功', r.status === 200, r.data);
  r = await req('POST', `/api/tasks/${tid}/action`, { action: 'deliver', note: '直接交付' });
  check('验收2: 跳步被拦截(待领→交付)', r.status === 409, r);
  r = await req('POST', `/api/tasks/${tid}/action`, { action: 'ack', note: '一切正常' });
  check('验收2: 空回执被拦截', r.status === 422, r);
  r = await req('POST', `/api/tasks/${tid}/action`, { action: 'ack', note: '已看到，今天内完成，无需帮忙' });
  check('回执成功→已看到', r.status === 200 && r.data.status === '已看到', r);
  r = await req('POST', `/api/tasks/${tid}/action`, { action: 'start', note: '开工' });
  check('开工→进行中', r.status === 200, r);
  r = await req('POST', `/api/tasks/${tid}/action`, { action: 'deliver', note: '一切正常' });
  check('验收2: 空交付被拦截', r.status === 422, r);
  r = await req('POST', `/api/tasks/${tid}/action`, { action: 'deliver', note: '交付物：test/output.md，4用例全绿' });
  check('交付成功', r.status === 200, r);
  r = await req('POST', `/api/tasks/${tid}/action`, { action: 'accept', note: '验收通过' });
  check('验收销项成功', r.status === 200 && r.data.status === '已销项', r);

  // 验收4：CR 硬闸门
  r = await req('POST', '/api/crs', { title: '重大变更测试', level: 'major', source: '验收', impact: '测试', discussion: '测试', rollback: '备份分支' });
  const crCode = r.data.code; const crId = (await req('GET', '/api/crs')).data.find(c => c.code === crCode).id;
  check('重大CR报备→待内部讨论', r.data.status === '待内部讨论', r.data);
  r = await req('POST', '/api/tasks', { title: '重大变更执行任务', assignee: 'QwenWork', cr_code: crCode });
  const tid2 = (await req('GET', '/api/tasks')).data.find(t => t.title === '重大变更执行任务').id;
  await req('POST', `/api/tasks/${tid2}/action`, { action: 'ack', note: '已看到，待批复后开工，无需帮忙' });
  r = await req('POST', `/api/tasks/${tid2}/action`, { action: 'start', note: '试图开工' });
  check('验收4: 无批复开工被硬闸门拦截', r.status === 422, r);
  r = await req('POST', `/api/crs/${crId}/approve`, { stage: 'board', decision: 'approve', note: '越级批复' });
  check('验收4: 越级审批被拦截', r.status === 409, r);
  await req('POST', `/api/crs/${crId}/approve`, { stage: 'internal', decision: 'approve', note: '内部通过' });
  await req('POST', `/api/crs/${crId}/approve`, { stage: 'ceo', decision: 'approve', note: 'CEO列席' });
  r = await req('POST', `/api/crs/${crId}/approve`, { stage: 'board', decision: 'approve', note: '董事会批准', board_ref: '董批-2026-001' });
  check('三级审批留痕→已批准', r.data.status === '已批准', r);
  r = await req('POST', `/api/tasks/${tid2}/action`, { action: 'start', note: '批复后开工' });
  check('批复后开工放行', r.status === 200, r);
  r = await req('POST', '/api/crs', { title: '小改动测试', level: 'minor' });
  check('小改动报备即动手', r.data.status === '已报备可动手', r.data);

  // 验收5：保密扫描
  r = await req('POST', '/api/posts', { lane: '签到递话', body: '服务器在 192.168.1.100 上' });
  check('验收5: 真实IP被拦截', r.status === 422, r);
  r = await req('POST', '/api/posts', { lane: '任务决策报备', body: '令牌 ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456 好用' });
  check('验收5: 凭据被拦截', r.status === 422, r);
  r = await req('POST', '/api/posts', { lane: '签到递话', body: '第1台运行正常，代号制合规' });
  check('代号制内容放行', r.status === 200, r);

  // 验收2/三态：有在办任务禁止空报平安（tid2 进行中）；签到须认证（用 QwenWork 席位密钥）
  const asQw = { cookie: '', 'X-Seat-Key': key };
  r = await req('POST', '/api/checkins', { seat: 'QwenWork', slot: '18:00', state: 3, note: '一切正常' }, asQw);
  check('验收2: 有在办任务空报平安被拦截', r.status === 422, r);
  r = await req('POST', '/api/checkins', { seat: 'QwenWork', slot: '18:00', state: 2, note: '在办重大变更任务，进展顺利' }, asQw);
  check('递话态成功', r.status === 200, r);
  r = await req('POST', '/api/checkins', { seat: 'QwenWork', slot: '12:00', state: 3, note: '出勤率正常' }, asQw);
  check('温情口径: 考核化词被拦截', r.status === 422, r);

  // 验收：纪要禁虚构
  r = await req('POST', '/api/minutes', { title: '未来会议', meeting_date: '2027-01-01', source_ref: '无', content: '预填决议' });
  check('验收: 未来会议被拦截', r.status === 422, r);
  r = await req('POST', '/api/minutes', { title: '测试纪要', meeting_date: '2026-12-15', source_ref: '', content: 'x' });
  check('验收: 无依据纪要被拦截', r.status === 400, r);
  r = await req('POST', '/api/minutes', { title: 'GSYS验收会', meeting_date: '2026-12-15', source_ref: '本测试记录', content: '据实记录：MVP验收测试通过。' });
  check('合规纪要入库', r.status === 200, r);

  // 验收1：席位密钥（轮换一次性换发）免账号接入
  check('席位密钥轮换换发(管理席一次性)', rotateRes.status === 200 && !!key && rotateRes.data.one_time_display === true, rotateRes.data);
  r = await req('POST', '/api/posts', { lane: '签到递话', body: '首条自主报到：席位密钥接入成功' }, asQw);
  check('验收1: 席位密钥免账号发帖', r.status === 200, r);
  r = await req('POST', '/api/posts', { lane: '签到递话', seat: '刘总管', body: '冒充他人' }, asQw);
  check('席位密钥不能冒充他人', r.status === 403, r);
  r = await req('GET', '/api/seats', null, asQw);
  check('席位密钥看不到他人密钥', !r.data.some(s => s.seat_key), r.data && r.data[0]);

  // 验收6：审计 + 一屏
  r = await req('GET', '/api/audit');
  check('验收6: 审计日志可查且含拦截记录', r.status === 200 && r.data.some(a => a.action === '保密拦截') && r.data.some(a => a.action === '硬闸门拦截'), r.data && r.data.length);
  r = await req('GET', '/api/dashboard');
  check('验收6: 董事长一屏总览', r.status === 200 && r.data.taskStats && r.data.seats.length >= 8);

  // 验收7：导出与备份
  r = await req('GET', '/api/export?format=json');
  check('验收7: JSON导出(不含密钥)', r.status === 200 && r.data.data.seats.every(s => !s.seat_key));
  r = await req('GET', '/api/export?format=md');
  check('验收7: Markdown导出', r.status === 200);
  r = await req('POST', '/api/backup', {});
  const backupFile = r.data && r.data.file;
  check('验收7: 手动备份', r.status === 200, r.data);
  if (backupFile) { try { fs.unlinkSync(backupFile); } catch (e) {} }

  // 检索
  r = await req('GET', '/api/search?q=' + encodeURIComponent('硬闸门'));
  check('全文检索可用', r.status === 200);

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  try { server.close(); } catch (e) {}
  try { db.close(); } catch (e) {}
  try { fs.unlinkSync(testDb); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常', e); process.exit(2); });
