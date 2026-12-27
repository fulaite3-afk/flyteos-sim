'use strict';
/* GSYS 安全整改专项测试（12-27 真整改令）
 * 覆盖：S1 CR批复凭据 / S2 口令哈希+首登改密 / S3 席位密钥哈希+轮换换发
 *       M1 回执默认阈值 / M2 全通道保密扫描+鉴权 / M3 /api/seats 认证 / M4 系统席位 / L2 Cookie+CSRF
 *       FR-39 三条补充：①事件去重 ②ESCALATED 继续升兜底 ③进程重启 tick 仍生效
 * 自包含：临时库 + 随机端口 + 子进程重启验证
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const testDb = path.join(os.tmpdir(), `gsys-security-test-${process.pid}.db`);
if (fs.existsSync(testDb)) fs.unlinkSync(testDb);
process.env.GSYS_DB = testDb;
const { app, db, runDownwardTouch } = require('../server.js');

let BASE = '';
let cookie = '';
let csrf = '';
let pass = 0, fail = 0;

async function req(method, p, body, { headers = {}, useCookie = cookie, useCsrf = csrf } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (useCookie) h.cookie = useCookie;
  if (useCsrf && !('X-Seat-Key' in headers)) h['X-CSRF-Token'] = useCsrf;
  const res = await fetch(BASE + p, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
}
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' | ' + JSON.stringify(extra).slice(0, 200) : '')); }
}
function absorb(r) {
  if (r.setCookie) {
    const c = r.setCookie.split(';')[0];
    if (c && !c.endsWith('=')) cookie = c;
  }
}
async function loginFresh(username, oldPw, newPw) {
  let res = await req('POST', '/api/login', { username, password: oldPw }, { useCookie: '', useCsrf: '' });
  let c = res.setCookie.split(';')[0];
  let t = res.data && res.data.csrfToken;
  res = await req('POST', '/api/change-password', { old_password: oldPw, new_password: newPw }, { useCookie: c, useCsrf: t });
  c = res.setCookie.split(';')[0];
  t = res.data && res.data.csrfToken;
  return { cookie: c, csrf: t };
}
const isoPast = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const isoFuture = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

(async () => {
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  BASE = `http://127.0.0.1:${server.address().port}`;

  /* ================= S2 口令安全 ================= */
  const pwRows = db.prepare('SELECT username, password FROM users').all();
  check('S2-1 口令全部加盐哈希落盘(scrypt$salt$hash)', pwRows.length >= 6 && pwRows.every(u => /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{64}$/.test(u.password)), pwRows.map(u => u.username));

  let r = await req('POST', '/api/login', { username: 'dongshizhang', password: 'Flyteos@2026' }, { useCookie: '', useCsrf: '' });
  csrf = r.data && r.data.csrfToken; absorb(r);
  check('S2-2 初始口令登录返回强制改密标记', r.status === 200 && r.data.must_change_password === true, r.data);
  check('L2-1 会话Cookie带HttpOnly+SameSite=Strict', /HttpOnly/.test(r.setCookie) && /SameSite=Strict/.test(r.setCookie), r.setCookie);
  r = await req('GET', '/api/tasks');
  check('S2-3 未改密访问业务接口被拦403', r.status === 403 && r.data.code === 'MUST_CHANGE_PASSWORD', r);
  r = await req('POST', '/api/tasks', { title: '未改密不得派单' });
  check('S2-4 未改密写请求同样被拦403', r.status === 403, r);
  r = await req('POST', '/api/change-password', { old_password: 'Flyteos@2026', new_password: 'Flyteos@2026' });
  check('S2-5 初始口令/弱口令改密被拒422', r.status === 422, r);
  r = await req('POST', '/api/change-password', { old_password: 'Flyteos@2026', new_password: 'short1!A' });
  check('S2-6 不足10位改密被拒422', r.status === 422, r);
  const oldCookie = cookie;
  r = await req('POST', '/api/change-password', { old_password: 'Flyteos@2026', new_password: 'Gsys@2026#Test1' });
  csrf = r.data && r.data.csrfToken; absorb(r);
  check('S2-7 强口令首登改密成功并换发会话与CSRF', r.status === 200 && !!csrf, r);
  r = await req('GET', '/api/tasks', null, { useCookie: oldCookie });
  check('S2-8 改密后旧会话立即失效401', r.status === 401, r);
  r = await req('POST', '/api/login', { username: 'dongshizhang', password: 'Flyteos@2026' }, { useCookie: '', useCsrf: '' });
  check('S2-9 初始口令登录已失效401', r.status === 401, r);
  r = await req('POST', '/api/login', { username: 'dongshizhang', password: 'Gsys@2026#Test1' }, { useCookie: '', useCsrf: '' });
  csrf = r.data && r.data.csrfToken; absorb(r);
  check('S2-10 新口令登录成功且不再强制改密', r.status === 200 && r.data.must_change_password === false, r.data);
  const newPw = db.prepare("SELECT password FROM users WHERE username='dongshizhang'").get().password;
  check('S2-11 改密后库内哈希已更新且非明文', /^scrypt\$/.test(newPw) && !newPw.includes('Gsys@2026#Test1'), newPw.slice(0, 20));
  const failCodes = [];
  for (let i = 0; i < 6; i++) {
    r = await req('POST', '/api/login', { username: 'lockout_probe', password: 'wrong-pass' }, { useCookie: '', useCsrf: '' });
    failCodes.push(r.status);
  }
  check('S2-12 连续登录失败5次后锁定429', failCodes.slice(0, 5).every(s => s === 401) && failCodes[5] === 429, failCodes);

  /* ================= L2 CSRF / Cookie Secure ================= */
  r = await req('POST', '/api/crs', { title: '无CSRF报备', level: 'minor' }, { useCsrf: '' });
  check('L2-2 Cookie会话写请求缺CSRF被拒403', r.status === 403 && r.data.code === 'CSRF_FAILED', r);
  r = await req('POST', '/api/crs', { title: '错CSRF报备', level: 'minor' }, { useCsrf: '0'.repeat(48) });
  check('L2-3 错误CSRF被拒403', r.status === 403 && r.data.code === 'CSRF_FAILED', r);
  r = await req('POST', '/api/crs', { title: '带CSRF报备', level: 'minor' });
  check('L2-4 正确CSRF放行', r.status === 200, r);
  process.env.GSYS_COOKIE_SECURE = '1';
  r = await req('POST', '/api/login', { username: 'nikon', password: 'Flyteos@2026' }, { useCookie: '', useCsrf: '' });
  delete process.env.GSYS_COOKIE_SECURE;
  check('L2-5 HTTPS/强制模式Cookie带Secure', /;\s*Secure/.test(r.setCookie), r.setCookie);

  /* ================= S1 CR 批复凭据 ================= */
  r = await req('POST', '/api/crs', { title: 'S1重大变更凭据测试', level: 'major', source: '安全测试', impact: '测试', discussion: '测试', rollback: '回滚分支' });
  const cr = db.prepare('SELECT * FROM crs WHERE code=?').get(r.data.code);
  await req('POST', `/api/crs/${cr.id}/approve`, { stage: 'internal', decision: 'approve' });
  await req('POST', `/api/crs/${cr.id}/approve`, { stage: 'ceo', decision: 'approve' });
  r = await req('POST', `/api/crs/${cr.id}/approve`, { stage: 'board', decision: 'approve' });
  check('S1-1 board缺board_ref被拒422', r.status === 422, r);
  let crNow = db.prepare('SELECT * FROM crs WHERE id=?').get(cr.id);
  check('S1-2 空凭据不落库(未批准/board=0)', crNow.board === 0 && crNow.status !== '已批准' && !crNow.board_ref, { board: crNow.board, status: crNow.status });
  r = await req('POST', `/api/crs/${cr.id}/approve`, { stage: 'board', decision: 'approve', board_ref: '   ' });
  check('S1-3 空白凭据被拒422', r.status === 422, r);
  check('S1-4 空凭据拦截留审计', db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='CR 审批拦截'").get().c >= 2);
  r = await req('POST', `/api/crs/${cr.id}/approve`, { stage: 'board', decision: 'approve', board_ref: '董批-2026-S1-001' });
  crNow = db.prepare('SELECT * FROM crs WHERE id=?').get(cr.id);
  check('S1-5 有效凭据批准并写入board_ref', r.status === 200 && crNow.board === 1 && crNow.status === '已批准' && crNow.board_ref === '董批-2026-S1-001', { status: r.status, board: crNow.board, st: crNow.status, ref: crNow.board_ref });
  const auditApprove = db.prepare("SELECT * FROM audit_log WHERE action='CR 审批' ORDER BY id DESC LIMIT 1").get();
  check('S1-6 批准审计含凭据', !!auditApprove && auditApprove.detail.includes('董批-2026-S1-001'), auditApprove && auditApprove.detail);
  const adminSess = await loginFresh('liuzongguan', 'Flyteos@2026', 'Liuzg@2026#Test1');
  r = await req('POST', '/api/crs', { title: 'S1越权拦截测试', level: 'major' });
  const cr2 = db.prepare('SELECT * FROM crs WHERE code=?').get(r.data.code);
  await req('POST', `/api/crs/${cr2.id}/approve`, { stage: 'internal', decision: 'approve' });
  await req('POST', `/api/crs/${cr2.id}/approve`, { stage: 'ceo', decision: 'approve' });
  r = await req('POST', `/api/crs/${cr2.id}/approve`, { stage: 'board', decision: 'approve', board_ref: '越权凭据' }, { useCookie: adminSess.cookie, useCsrf: adminSess.csrf });
  check('S1-7 非董事长board审批越权403', r.status === 403, r);
  check('S1-8 越权拦截留审计', db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='CR 审批越权拦截'").get().c >= 1);

  /* ================= M3 / S3 席位密钥 ================= */
  r = await req('GET', '/api/seats');
  const nikonSeat = r.data.find(s => s.name === 'Nikon');
  r = await req('GET', '/api/seats', null, { useCookie: '', useCsrf: '' });
  check('M3-1 未认证访问/api/seats被拒401', r.status === 401, r);
  r = await req('GET', '/api/seats', null, { useCookie: '', useCsrf: '', headers: { 'X-Seat-Key': 'forged-key-123456' } });
  check('M3-2 伪造X-Seat-Key被拒403', r.status === 403, r);
  r = await req('GET', `/api/seats/${nikonSeat.id}/key`);
  check('S3-1 明文密钥不可取回410', r.status === 410, r);
  r = await req('POST', `/api/seats/${nikonSeat.id}/key/rotate`, {});
  const nikonKey1 = r.data && r.data.seat_key;
  check('S3-2 轮换一次性返回新密钥', r.status === 200 && !!nikonKey1 && r.data.one_time_display === true, { status: r.status });
  const seatRow = db.prepare('SELECT seat_key, seat_key_hash FROM seats WHERE id=?').get(nikonSeat.id);
  check('S3-3 库中仅存哈希且明文列为空', seatRow.seat_key === '' && /^[0-9a-f]{64}$/.test(seatRow.seat_key_hash) && !seatRow.seat_key_hash.includes(nikonKey1), { k: seatRow.seat_key, hlen: seatRow.seat_key_hash.length });
  r = await req('GET', '/api/seats', null, { useCookie: '', useCsrf: '', headers: { 'X-Seat-Key': nikonKey1 } });
  check('S3-4 新密钥访问成功', r.status === 200, r.status);
  r = await req('POST', `/api/seats/${nikonSeat.id}/key/rotate`, {});
  const nikonKey2 = r.data && r.data.seat_key;
  r = await req('GET', '/api/seats', null, { useCookie: '', useCsrf: '', headers: { 'X-Seat-Key': nikonKey1 } });
  check('S3-5 轮换后旧密钥立即失效403', r.status === 403, r);
  r = await req('POST', '/api/posts', { lane: '签到递话', body: '席位密钥轮换后可发帖' }, { useCookie: '', useCsrf: '', headers: { 'X-Seat-Key': nikonKey2 } });
  check('S3-6 新密钥免CSRF发帖成功且席位为本席', r.status === 200 && r.data.seat === 'Nikon', r);
  r = await req('POST', '/api/posts', { lane: '签到递话', seat: '刘总管', body: '冒充' }, { useCookie: '', useCsrf: '', headers: { 'X-Seat-Key': nikonKey2 } });
  check('S3-7 席位密钥冒充他人发帖被拦403', r.status === 403, r);
  r = await req('POST', '/api/checkins', { seat: '刘总管', slot: '10:00', state: 3, note: 'x' }, { useCookie: '', useCsrf: '', headers: { 'X-Seat-Key': nikonKey2 } });
  check('S3-8 席位密钥冒充他人签到被拦403', r.status === 403, r);
  r = await req('DELETE', `/api/seats/${nikonSeat.id}/key`);
  const seatAfter = db.prepare('SELECT seat_key_hash, status FROM seats WHERE id=?').get(nikonSeat.id);
  check('S3-9 吊销密钥清哈希且席位停用', r.status === 200 && seatAfter.seat_key_hash === '' && seatAfter.status === 'offline', seatAfter);
  r = await req('GET', '/api/seats', null, { useCookie: '', useCsrf: '', headers: { 'X-Seat-Key': nikonKey2 } });
  check('S3-10 吊销后密钥不可用403', r.status === 403, r);

  /* ================= M1 派单默认阈值 ================= */
  const t0 = Date.now();
  r = await req('POST', '/api/tasks', { title: 'M1普通任务', assignee: 'QwenWork' });
  const ackDeltaH = r.data && r.data.ack_deadline ? (new Date(r.data.ack_deadline).getTime() - t0) / 3600000 : -1;
  check('M1-1 普通任务默认回执4h(对齐FR-39)', r.status === 200 && r.data.ack_hours === 4 && ackDeltaH > 3.9 && ackDeltaH < 4.1, { ack: r.data && r.data.ack_hours, ackDeltaH });
  r = await req('POST', '/api/tasks', { title: 'M1紧急任务', assignee: 'QwenWork', priority: 'urgent' });
  check('M1-2 紧急任务默认回执1h', r.status === 200 && r.data.priority === 'urgent' && r.data.ack_hours === 1, r.data);
  r = await req('POST', '/api/tasks', { title: 'M1交付默认72h', assignee: 'QwenWork' });
  const td0 = db.prepare('SELECT deliver_hours FROM tasks WHERE code=?').get(r.data.code);
  check('M1-3 交付窗口默认72h落库', r.data.deliver_hours === 72 && Number(td0.deliver_hours) === 72, { dh: r.data.deliver_hours, db: td0.deliver_hours });
  r = await req('POST', '/api/tasks', { title: 'M1交付覆盖48h', assignee: 'QwenWork', deliver_hours: 48 });
  check('M1-4 任务级deliver_hours可覆盖', r.status === 200 && r.data.deliver_hours === 48, r.data);

  /* ================= M2 全通道保密扫描 + 鉴权 ================= */
  r = await req('POST', '/api/tasks', { title: '地址 10.0.0.8 的部署任务', assignee: 'QwenWork' });
  check('M2-1 派单含IP被拦422', r.status === 422, r);
  r = await req('POST', '/api/crs', { title: 'CR凭据泄露', level: 'minor', source: 'ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ123456' });
  check('M2-2 CR报备含令牌被拦422', r.status === 422, r);
  r = await req('POST', '/api/minutes', { title: '纪要含IP', meeting_date: '2026-12-20', source_ref: '现场', content: '服务器 192.168.9.9 迁移' });
  check('M2-3 纪要含IP被拦422', r.status === 422, r);
  r = await req('POST', '/api/tasks', { title: 'M2动作扫描任务', assignee: 'QwenWork' });
  const m2task = db.prepare('SELECT * FROM tasks WHERE code=?').get(r.data.code);
  r = await req('POST', `/api/tasks/${m2task.id}/action`, { action: 'ack', note: '已看到，今天内交，无需帮忙，服务器 10.1.2.3' });
  check('M2-4 任务动作含IP被拦422', r.status === 422, r);
  r = await req('POST', '/api/tasks', { title: '统计出勤率', assignee: 'QwenWork' });
  check('M2-5 派单含考核化词被拦422(温情口径)', r.status === 422, r);
  const qwSess = await loginFresh('qwenwork', 'Flyteos@2026', 'Qwenwk@2026#Test1');
  r = await req('POST', '/api/checkins', { seat: 'QwenWork', slot: '09:00', state: 3, note: '节点 172.16.0.5' }, { useCookie: qwSess.cookie, useCsrf: qwSess.csrf });
  check('M2-6 签到含IP被拦422', r.status === 422, r);
  r = await req('POST', '/api/checkins', { seat: 'QwenWork', slot: '09:00', state: 3, note: 'x' }, { useCookie: '', useCsrf: '' });
  check('M2-7 未认证签到被拒401', r.status === 401, r);
  r = await req('POST', '/api/minutes', { title: 't', meeting_date: '2026-12-20', source_ref: 's', content: 'c' }, { useCookie: '', useCsrf: '' });
  check('M2-8 未认证纪要入库被拒401', r.status === 401, r);
  r = await req('POST', '/api/tasks', { title: '未认证派单' }, { useCookie: '', useCsrf: '' });
  check('M2-9 未认证派单被拒401', r.status === 401, r);
  check('M2-10 保密拦截全通道留审计', db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='保密拦截'").get().c >= 4);

  /* ================= M4 系统席位 + FR-39 三条补充 ================= */
  const insT = db.prepare("INSERT INTO tasks (code,title,detail,assignee,cr_code,status,priority,ack_deadline,deliver_deadline,ack_retries,deliver_retries,escalate_level,next_repush_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
  insT.run('T-SEC-FR39', '安全测试FR39任务', '', 'Marvis', '', '待领', 'normal', isoPast(1), isoFuture(72), 0, 0, 0, '');
  runDownwardTouch();
  const t1 = db.prepare("SELECT * FROM tasks WHERE code='T-SEC-FR39'").get();
  const ev1 = db.prepare('SELECT COUNT(*) c FROM fr39_events WHERE task_id=?').get(t1.id).c;
  const postRow = db.prepare("SELECT * FROM posts WHERE body LIKE '%T-SEC-FR39%' ORDER BY id DESC LIMIT 1").get();
  check('M4-1 自动触达以系统席位发帖(非写死QwenWork)', !!postRow && postRow.seat === 'GSYS系统', postRow && postRow.seat);
  const autoAudit = db.prepare("SELECT * FROM audit_log WHERE action='下行触达' AND detail LIKE '%T-SEC-FR39%' ORDER BY id DESC LIMIT 1").get();
  check('M4-2 自动触达审计记系统席位', !!autoAudit && autoAudit.who === 'GSYS系统', autoAudit && autoAudit.who);
  check('FR39-1 事件去重表登记触达档位', ev1 >= 1, ev1);

  /* 补充①：事件去重 —— 人工回拨计数器与时间重放同一档，事件表命中则不再重复发帖 */
  db.prepare("UPDATE tasks SET ack_retries=0, next_repush_at=? WHERE id=?").run(isoPast(2), t1.id);
  const postsBefore = db.prepare('SELECT COUNT(*) c FROM posts').get().c;
  runDownwardTouch();
  const postsAfter = db.prepare('SELECT COUNT(*) c FROM posts').get().c;
  check('FR39-2 事件去重：同档重放不重复发帖/不重复记档', postsAfter === postsBefore, { before: postsBefore, after: postsAfter });

  /* 补充②：ESCALATED 仍属未回执，T+2x 升级后必须继续被 tick 扫到并升 T+6x 兜底 */
  db.prepare("UPDATE tasks SET ack_retries=1, escalate_level=0, next_repush_at=? WHERE id=?").run(isoFuture(1), t1.id);
  db.prepare("UPDATE tasks SET ack_deadline=? WHERE id=?").run(isoPast(2 * 4 + 0.5), t1.id);
  runDownwardTouch();
  const t2 = db.prepare("SELECT * FROM tasks WHERE code='T-SEC-FR39'").get();
  check('FR39-3 T+2x升级后状态置ESCALATED(仍属未回执)', t2.escalate_level === 1 && t2.status === 'ESCALATED', { e: t2.escalate_level, s: t2.status });
  db.prepare("UPDATE tasks SET ack_deadline=? WHERE id=?").run(isoPast(6 * 4 + 0.5), t1.id);
  runDownwardTouch();
  const t3 = db.prepare("SELECT * FROM tasks WHERE code='T-SEC-FR39'").get();
  const boardPost = db.prepare("SELECT * FROM posts WHERE body LIKE '%T-SEC-FR39%' AND body LIKE '%兜底%' ORDER BY id DESC LIMIT 1").get();
  check('FR39-4 ESCALATED继续升兜底档(escalate=2)', t3.escalate_level === 2 && t3.status === 'ESCALATED' && !!boardPost, { e: t3.escalate_level, s: t3.status });

  /* 补充③：进程重启后 tick 仍扫到未回执任务并升级（子进程独立加载库执行 tick） */
  insT.run('T-SEC-RESTART', '重启tick验证任务', '', '汤圆', '', 'ESCALATED', 'normal', isoPast(26), isoFuture(72), 3, 0, 1, '');
  let childErr = null;
  let childOut = '';
  try {
    childOut = execFileSync(process.execPath, [path.join(__dirname, 'fr39-restart-child.js')], { env: { ...process.env, GSYS_DB: testDb }, encoding: 'utf8', timeout: 30000 });
  } catch (e) { childErr = e.message; }
  const t4 = db.prepare("SELECT * FROM tasks WHERE code='T-SEC-RESTART'").get();
  const restartPost = db.prepare("SELECT * FROM posts WHERE body LIKE '%T-SEC-RESTART%' AND body LIKE '%兜底%' ORDER BY id DESC LIMIT 1").get();
  check('FR39-5 进程重启后子进程tick仍扫到ESCALATED并升兜底', !childErr && t4.escalate_level === 2 && t4.status === 'ESCALATED' && !!restartPost && /GSYS系统/.test(childOut), { err: childErr && childErr.slice(0, 120), e: t4.escalate_level, s: t4.status });

  /* 交付升级窗口取任务 deliver_hours（非写死 72h） */
  insT.run('T-SEC-DELH', '交付窗口1h任务', '', 'Marvis', '', '已看到', 'normal', isoFuture(4), isoPast(3), 0, 0, 0, '');
  db.prepare("UPDATE tasks SET deliver_hours=1 WHERE code='T-SEC-DELH'").run();
  runDownwardTouch();
  const td2 = db.prepare("SELECT * FROM tasks WHERE code='T-SEC-DELH'").get();
  check('FR39-6 交付升级按任务deliver_hours(1h)，T+3h即升CEO', td2.escalate_level === 1 && td2.deliver_retries === 1, { e: td2.escalate_level, r: td2.deliver_retries });

  console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
  try { server.close(); } catch (e) {}
  try { db.close(); } catch (e) {}
  try { fs.unlinkSync(testDb); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常', e); process.exit(2); });
