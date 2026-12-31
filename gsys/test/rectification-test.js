'use strict';
/* 12-30 CEO 整改候选分支专项测试（R1–R7 + 条件 A / AS-1～AS-8）
 * 覆盖：
 *   R1 统一 assertNoSecrets（NFKC＋去零宽/格式控制符＋空白折叠、raw/norm/compact 三路匹配）8 通道×变体全 422、不落库、审计脱敏；正对照八通道 200
 *   R2 authorizeWrite 合并双守卫（Cookie 会话强制 X-CSRF-Token；x-seat-key 不得免检；无效 Cookie 不回落密钥通道；同名 Cookie 歧义）
 *   R3 role=none 默认拒绝（除 /api/me 外 6+2 个 GET 全 403）
 *   R4 登录与会话鉴权校验席位状态（offline 席位）
 *   R5 board_ref 接董事会台账（有效/过期/撤销/重复/过渡期人工核验留痕）
 *   R6 tick 升级窗口贯通任务级 ack_hours（短时限触发 T+2x/T+6x、幂等）
 *   R7 fr39_events/duty_events append-only 触发器
 *   条件 A 值守闭环（duties 三表、五个接口、调度器、空报平安、逾期补回 OVERDUE_ACKED 永久留痕、重启续跑）
 * 自包含：临时库 + 随机端口 + 子进程重启验证；地名黑名单用合成词条
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const testDb = path.join(os.tmpdir(), `gsys-rectify-test-${process.pid}.db`);
if (fs.existsSync(testDb)) fs.unlinkSync(testDb);
process.env.GSYS_DB = testDb;
process.env.GSYS_GEO_BLACKLIST = '青云塔';
const { app, db, runDownwardTouch, runDutyTouch, assertNoSecrets, normalizeScanText, hashPassword } = require('../server.js');

let BASE = '';
let pass = 0, fail = 0;
async function send(method, p, body, { cookie = '', csrf = '', key = '', headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (cookie) h.cookie = cookie;
  if (csrf) h['X-CSRF-Token'] = csrf;
  if (key) h['X-Seat-Key'] = key;
  const res = await fetch(BASE + p, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') || '' };
}
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' | ' + JSON.stringify(extra).slice(0, 240) : '')); }
}
let main = { cookie: '', csrf: '' };
async function req(method, p, body, opt = {}) {
  return send(method, p, body, { cookie: main.cookie, csrf: main.csrf, ...opt });
}
async function loginFresh(username, oldPw, newPw) {
  let r = await send('POST', '/api/login', { username, password: oldPw });
  let ck = r.setCookie.split(';')[0]; let tk = r.data && r.data.csrfToken;
  if (r.status === 200 && r.data && r.data.must_change_password) {
    r = await send('POST', '/api/change-password', { old_password: oldPw, new_password: newPw }, { cookie: ck, csrf: tk });
    ck = r.setCookie.split(';')[0]; tk = r.data && r.data.csrfToken;
  }
  return { cookie: ck, csrf: tk };
}
async function loginAs(username, pw) {
  const r = await send('POST', '/api/login', { username, password: pw });
  return { status: r.status, cookie: r.setCookie.split(';')[0], csrf: r.data && r.data.csrfToken, data: r.data };
}
const isoPastMin = (m) => new Date(Date.now() - m * 60 * 1000).toISOString();
const isoPastH = (h) => new Date(Date.now() - h * 3600 * 1000).toISOString();
const isoFutureH = (h) => new Date(Date.now() + h * 3600 * 1000).toISOString();

(async () => {
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  BASE = `http://127.0.0.1:${server.address().port}`;

  main = await loginFresh('dongshizhang', 'Flyteos@2026', 'Gsys@2026#Test1');
  const marvis = await loginFresh('marvis', 'Flyteos@2026', 'Marvis@2026#Test1');
  const yzh = await loginFresh('yunzhonghe', 'Flyteos@2026', 'Yunzh@2026#Test1');
  const qwA = await loginFresh('qwenwork', 'Flyteos@2026', 'Qwenwk@2026#Test1');
  const qwB = await loginAs('qwenwork', 'Qwenwk@2026#Test1');

  /* ================= R1 统一保密扫描（8 通道 × 变体） ================= */
  const u1 = normalizeScanText('１０\u200B.２０\n.３０.４０');
  check('R1 规范化单元：NFKC+去零宽+空白折叠生成 norm/compact', u1.norm === '10.20 .30.40' && u1.compact === '10.20.30.40', u1);
  check('R1 assertNoSecrets 正常文本不误伤', assertNoSecrets('单元正对照', '代号制合规：第1台运行平稳', '测试') === null);

  const S = {
    ipZero: '10\u200B.20\u200C.30.\uFEFF40',
    ipNl: '10.20.\n30.40',
    ipFw: '１０.２０.３０.４０',
    ipSpaced: '10 . 20 . 30 . 40',
    ipTab: '10.20.\t30.40',
    tokZero: 'ghp_ABCD\u200BEFGHIJKLMNOPQRSTUVWXYZ123456',
    tokNl: 'ghp_ABCDEFGH\nIJKLMNOPQRSTUVWXYZ123456',
    geoZero: '青\u200B云塔',
    geoSpaced: '青 云 塔',
    mixed: '１\u200B０.２０\n.30.40',
    ipv6: 'fe80::1'
  };
  const variantKeys = Object.keys(S);
  const baseCounts = {
    posts: db.prepare('SELECT COUNT(*) c FROM posts').get().c,
    checkins: db.prepare('SELECT COUNT(*) c FROM checkins').get().c,
    minutes: db.prepare('SELECT COUNT(*) c FROM minutes').get().c,
    tasks: db.prepare('SELECT COUNT(*) c FROM tasks').get().c,
    crs: db.prepare('SELECT COUNT(*) c FROM crs').get().c
  };
  let r = await req('POST', '/api/tasks', { title: 'R1通道任务', assignee: 'Marvis' });
  const r1TaskId = db.prepare('SELECT id FROM tasks WHERE code=?').get(r.data.code).id;
  r = await req('POST', '/api/crs', { title: 'R1通道CR', level: 'major', source: '测试', impact: '测', discussion: '测', rollback: '无' });
  const r1CrId = db.prepare('SELECT id FROM crs WHERE code=?').get(r.data.code).id;
  r = await req('POST', '/api/crs', { title: 'R1批复通道CR', level: 'major', source: '测试', impact: '测', discussion: '测', rollback: '无' });
  const r1BoardCrId = db.prepare('SELECT id FROM crs WHERE code=?').get(r.data.code).id;
  await req('POST', `/api/crs/${r1BoardCrId}/approve`, { stage: 'internal', decision: 'approve', note: '内部讨论一致通过' });
  await req('POST', `/api/crs/${r1BoardCrId}/approve`, { stage: 'ceo', decision: 'approve', note: 'CEO 列席同意' });
  const posCounts = { posts: db.prepare('SELECT COUNT(*) c FROM posts').get().c, checkins: db.prepare('SELECT COUNT(*) c FROM checkins').get().c, minutes: db.prepare('SELECT COUNT(*) c FROM minutes').get().c, tasks: db.prepare('SELECT COUNT(*) c FROM tasks').get().c, crs: db.prepare('SELECT COUNT(*) c FROM crs').get().c };

  const hooks = {
    '发帖': (s) => req('POST', '/api/posts', { lane: '签到递话', body: '普通说明 ' + s }),
    '签到': (s) => req('POST', '/api/checkins', { slot: '09:00', state: 2, note: '递话内容 ' + s }),
    '会议纪要': (s) => req('POST', '/api/minutes', { title: 'R1纪要', meeting_date: '2026-12-15', source_ref: '现场', content: '正文 ' + s }),
    '派单': (s) => req('POST', '/api/tasks', { title: '派单 ' + s, assignee: 'Marvis' }),
    'CR报备': (s) => req('POST', '/api/crs', { title: '报备 ' + s, level: 'minor' }),
    'CR审批说明': (s) => req('POST', `/api/crs/${r1CrId}/approve`, { stage: 'internal', decision: 'approve', note: '说明 ' + s }),
    'CR批复凭据': (s) => req('POST', `/api/crs/${r1BoardCrId}/approve`, { stage: 'board', decision: 'approve', board_ref: '董批-' + s }),
    '任务动作': (s) => req('POST', `/api/tasks/${r1TaskId}/action`, { action: 'ack', note: '已看到，今天内完成，无需帮忙 ' + s })
  };
  for (const ch of Object.keys(hooks)) {
    let bad = 0; const codes = [];
    for (const k of variantKeys) {
      const res = await hooks[ch](S[k]);
      if (res.status !== 422) { bad++; codes.push(k + ':' + res.status); }
    }
    check(`R1 通道[${ch}] ${variantKeys.length}类变体全422`, bad === 0, codes);
  }
  const afterCounts = { posts: db.prepare('SELECT COUNT(*) c FROM posts').get().c, checkins: db.prepare('SELECT COUNT(*) c FROM checkins').get().c, minutes: db.prepare('SELECT COUNT(*) c FROM minutes').get().c, tasks: db.prepare('SELECT COUNT(*) c FROM tasks').get().c, crs: db.prepare('SELECT COUNT(*) c FROM crs').get().c };
  check('R1 拦截样本全部不落库', JSON.stringify(afterCounts) === JSON.stringify(posCounts), { posCounts, afterCounts });
  check('R1 样本未污染业务表(基线对照)', baseCounts.tasks < afterCounts.tasks && afterCounts.crs === posCounts.crs && afterCounts.posts === posCounts.posts);
  const blockAudits = db.prepare("SELECT who, action, detail FROM audit_log WHERE action='保密拦截' ORDER BY id DESC LIMIT 400").all();
  const catsOk = blockAudits.length >= 80 && blockAudits.every(a => /^\S+ (SECRET_IP|SECRET_TOKEN|GEO_BLACKLIST)$/.test(a.detail));
  const rawLeak = db.prepare("SELECT COUNT(*) c FROM audit_log WHERE detail LIKE '%ghp_%' OR detail LIKE '%\u200B%' OR detail LIKE '%10.20.30.40%' OR detail LIKE '%fe80::1%' OR detail LIKE '%青云塔%' OR detail LIKE '%青 云 塔%'").get().c;
  check('R1 审计只记 channel+reason_category 不记原文', catsOk && rawLeak === 0, { n: blockAudits.length, sample: blockAudits[0] && blockAudits[0].detail, rawLeak });
  r = await req('POST', '/api/posts', { lane: '签到递话', body: '出\u200B勤率很好' });
  check('R1 温情口径同样走规范化(零宽出勤率422)', r.status === 422, r);

  const pos = [];
  let p = await req('POST', '/api/posts', { lane: '签到递话', body: '代号制合规：第1台运行平稳，按计划推进' }); pos.push(['发帖', p.status]);
  p = await req('POST', '/api/checkins', { slot: '10:00', state: 2, note: '递话态：代号制事项按计划推进中' }); pos.push(['签到', p.status]);
  p = await req('POST', '/api/minutes', { title: '合规纪要', meeting_date: '2026-12-15', source_ref: '现场记录', content: '据实记录：整改自测按计划推进。' }); pos.push(['会议纪要', p.status]);
  p = await req('POST', '/api/tasks', { title: '正对照派单任务', assignee: 'Marvis' }); pos.push(['派单', p.status]);
  p = await req('POST', '/api/crs', { title: '正对照小改动', level: 'minor' }); pos.push(['CR报备', p.status]);
  const crPos = await req('POST', '/api/crs', { title: '正对照审批CR', level: 'major', source: '测试', impact: '测', discussion: '测', rollback: '无' });
  const crPosId = db.prepare('SELECT id FROM crs WHERE code=?').get(crPos.data.code).id;
  p = await req('POST', `/api/crs/${crPosId}/approve`, { stage: 'internal', decision: 'approve', note: '内部讨论一致同意，按计划推进' }); pos.push(['CR审批说明', p.status]);
  await req('POST', `/api/crs/${crPosId}/approve`, { stage: 'ceo', decision: 'approve', note: 'CEO 列席同意' });
  p = await req('POST', `/api/crs/${crPosId}/approve`, { stage: 'board', decision: 'approve', board_ref: '董批-2026-正对照001' }); pos.push(['CR批复凭据', p.status]);
  const tPos = await req('POST', '/api/tasks', { title: '正对照动作任务', assignee: 'Marvis' });
  const tPosId = db.prepare('SELECT id FROM tasks WHERE code=?').get(tPos.data.code).id;
  p = await req('POST', `/api/tasks/${tPosId}/action`, { action: 'ack', note: '已看到，今天内完成，无需帮忙' }); pos.push(['任务动作', p.status]);
  check('R1 正对照八通道全200', pos.every(x => x[1] === 200), pos);

  /* ================= R2 写请求守卫（authorizeWrite） ================= */
  let postCnt = db.prepare('SELECT COUNT(*) c FROM posts').get().c;
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2混用样本A' }, { cookie: qwA.cookie, key: 'random-non-empty-key-0001' });
  check('R2 E3-01-R1 有效Cookie+随机key无Token 403不落库', r.status === 403 && r.data && r.data.code === 'AMBIGUOUS_AUTH' && db.prepare('SELECT COUNT(*) c FROM posts').get().c === postCnt, r);
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2混用样本B' }, { cookie: qwB.cookie, key: 'random-non-empty-key-0002' });
  check('R2 E3-01-R2 独立会话同拦403不落库', r.status === 403 && r.data.code === 'AMBIGUOUS_AUTH' && db.prepare('SELECT COUNT(*) c FROM posts').get().c === postCnt, r);
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2无Token' }, { cookie: qwA.cookie });
  check('R2 7-02 有效Cookie无Token无key 403 CSRF_FAILED', r.status === 403 && r.data.code === 'CSRF_FAILED', r);
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2错Token' }, { cookie: qwA.cookie, csrf: '0'.repeat(48) });
  check('R2 7-03 同长错误Token 403', r.status === 403 && r.data.code === 'CSRF_FAILED', r);
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2正对照' }, { cookie: qwA.cookie, csrf: qwA.csrf });
  check('R2 7-04 正确Token 200落库', r.status === 200, r);
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2随机key' }, { key: 'forged-key-123456' });
  check('R2 E3-02 无Cookie随机key 403', r.status === 403, r);
  const seats = (await req('GET', '/api/seats')).data;
  const qwSeat = seats.find(s => s.name === 'QwenWork');
  r = await req('POST', `/api/seats/${qwSeat.id}/key/rotate`, {});
  const qwKey = r.data && r.data.seat_key;
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2有效席位密钥免Token' }, { key: qwKey });
  check('R2 3-05 无Cookie有效key 200', r.status === 200, r);
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2失效Cookie+有效key' }, { cookie: 'gsys_session=deadbeefdeadbeef', csrf: 'x', key: qwKey });
  check('R2 无效Cookie不回落密钥通道 401', r.status === 401, r);
  r = await send('GET', '/api/me', undefined, { cookie: 'gsys_session=deadbeef', key: qwKey });
  check('R2 无效Cookie读请求不回落 401', r.status === 401, r);
  r = await send('GET', '/api/me', undefined, { cookie: qwA.cookie + '; gsys_session=abcdef0123456789' });
  check('R2 同名Cookie解析歧义按无效会话 401', r.status === 401, r);
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2空白key' }, { cookie: qwA.cookie, key: '   ' });
  check('R2 空白x-seat-key视为不存在（CSRF_FAILED非AMBIGUOUS）', r.status === 403 && r.data.code === 'CSRF_FAILED', r);
  const m2 = await loginAs('marvis', 'Marvis@2026#Test1');
  r = await send('POST', '/api/logout', {}, { cookie: m2.cookie, csrf: m2.csrf });
  check('R2 登出成功', r.status === 200, r);
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2登出后旧Cookie' }, { cookie: m2.cookie, csrf: m2.csrf });
  check('R2 7-06 登出后旧Cookie写请求401', r.status === 401, r);
  r = await send('POST', '/api/posts', { lane: '签到递话', body: 'R2跨会话Token' }, { cookie: qwA.cookie, csrf: main.csrf });
  check('R2 7-07 跨会话Token 403 CSRF_FAILED', r.status === 403 && r.data.code === 'CSRF_FAILED', r);

  /* ================= R3 读面角色白名单（role=none 默认拒绝） ================= */
  if (!db.prepare("SELECT id FROM seats WHERE name='探针席'").get()) db.prepare("INSERT INTO seats (name, role, status) VALUES ('探针席','none','online')").run();
  if (!db.prepare("SELECT id FROM users WHERE username='probe_none'").get()) {
    db.prepare("INSERT INTO users (username, password, seat, role, must_change_pw) VALUES (?,?,?,?,0)").run('probe_none', hashPassword('Probe@2026#None1'), '探针席', 'none');
  }
  const noneSess = await loginAs('probe_none', 'Probe@2026#None1');
  check('R3 role=none 账号可登录（首登已免改密）', noneSess.status === 200 && noneSess.data.role === 'none', noneSess.data);
  const noneReads = [
    ['/api/me', 200], ['/api/seats', 403], ['/api/tasks', 403], ['/api/crs', 403],
    ['/api/export?format=json', 403], ['/api/search?q=代号', 403], ['/api/duties', 403], ['/api/duties/1', 403]
  ];
  const noneRes = [];
  for (const [pth, exp] of noneReads) {
    const x = await send('GET', pth, undefined, { cookie: noneSess.cookie, csrf: noneSess.csrf });
    noneRes.push([pth, x.status, exp, x.data && x.data.data ? 'LEAK' : '']);
  }
  check('R3 role=none 默认拒绝（除/api/me外全部403且不返数据）', noneRes.every(x => x[1] === x[2] && x[3] !== 'LEAK'), noneRes);
  const okReads = [];
  for (const pth of ['/api/seats', '/api/tasks', '/api/crs', '/api/export?format=json', '/api/search?q=代号', '/api/duties']) {
    const x = await req('GET', pth);
    okReads.push([pth, x.status]);
  }
  check('R3 授权角色读接口全部200', okReads.every(x => x[1] === 200), okReads);

  /* ================= R4 登录与会话校验席位状态 ================= */
  r = await send('POST', '/api/login', { username: 'nikon', password: 'Flyteos@2026' });
  const nikonCookie = r.setCookie.split(';')[0];
  check('R4 在线席位可登录', r.status === 200, r.status);
  r = await send('GET', '/api/me', undefined, { cookie: nikonCookie });
  check('R4 在线席位会话可读/api/me', r.status === 200, r.status);
  const nikonSeat = seats.find(s => s.name === 'Nikon');
  await req('DELETE', `/api/seats/${nikonSeat.id}/key`);
  r = await send('GET', '/api/me', undefined, { cookie: nikonCookie });
  check('R4 席位转offline后既有会话立即失效401', r.status === 401, r);
  r = await send('POST', '/api/login', { username: 'nikon', password: 'Flyteos@2026' });
  check('R4 offline席位禁止登录403', r.status === 403, r);

  /* ================= R5 board_ref 接董事会台账 ================= */
  r = await req('POST', '/api/board-ledger', { ref: '董批-2026-R5-OK', status: 'ACTIVE', valid_until: isoFutureH(24), note: '合成台账条目' });
  check('R5 台账登记成功(董事长)', r.status === 200 && r.data.status === 'ACTIVE', r);
  r = await req('GET', '/api/board-ledger');
  check('R5 台账可查', r.status === 200 && r.data.some(x => x.ref === '董批-2026-R5-OK'), r.status);
  await req('POST', '/api/board-ledger', { ref: '董批-2026-R5-EXP', status: 'ACTIVE', valid_until: isoPastH(24) });
  await req('POST', '/api/board-ledger', { ref: '董批-2026-R5-REV', status: 'REVOKED' });
  async function mkMajor(title) {
    const c = await req('POST', '/api/crs', { title, level: 'major', source: 'R5测试', impact: '测', discussion: '测', rollback: '无' });
    const id = db.prepare('SELECT id FROM crs WHERE code=?').get(c.data.code).id;
    await req('POST', `/api/crs/${id}/approve`, { stage: 'internal', decision: 'approve', note: '内部讨论通过' });
    await req('POST', `/api/crs/${id}/approve`, { stage: 'ceo', decision: 'approve', note: 'CEO 列席同意' });
    return id;
  }
  let crid = await mkMajor('R5台账一致CR');
  r = await req('POST', `/api/crs/${crid}/approve`, { stage: 'board', decision: 'approve', board_ref: '董批-2026-R5-OK' });
  check('R5 台账有效条目批准200并标注台账核验', r.status === 200 && r.data.status === '已批准' && r.data.board_ref_verified === true, r);
  check('R5 台账核验留审计', db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='CR 凭据台账核验' AND detail LIKE '%董批-2026-R5-OK%'").get().c >= 1);
  crid = await mkMajor('R5台账过期CR');
  r = await req('POST', `/api/crs/${crid}/approve`, { stage: 'board', decision: 'approve', board_ref: '董批-2026-R5-EXP' });
  check('R5 台账过期条目拒绝422且不落库', r.status === 422 && db.prepare('SELECT board FROM crs WHERE id=?').get(crid).board === 0, r);
  crid = await mkMajor('R5台账撤销CR');
  r = await req('POST', `/api/crs/${crid}/approve`, { stage: 'board', decision: 'approve', board_ref: '董批-2026-R5-REV' });
  check('R5 台账REVOKED条目拒绝422', r.status === 422, r);
  crid = await mkMajor('R5台账未收录CR');
  r = await req('POST', `/api/crs/${crid}/approve`, { stage: 'board', decision: 'approve', board_ref: '董批-2026-R5-MANUAL' });
  check('R5 过渡期台账未收录→人工核验留痕放行200', r.status === 200 && r.data.board_ref_verified === false && db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='CR 凭据人工核验留痕' AND detail LIKE '%董批-2026-R5-MANUAL%'").get().c >= 1, r);
  crid = await mkMajor('R5凭据复用CR');
  r = await req('POST', `/api/crs/${crid}/approve`, { stage: 'board', decision: 'approve', board_ref: '董批-2026-R5-OK' });
  check('R5 board_ref已被其他CR使用→拒绝422', r.status === 422, r);
  const adminSess = await loginFresh('liuzongguan', 'Flyteos@2026', 'Liuzg@2026#Test1');
  r = await send('POST', '/api/board-ledger', { ref: '董批-越权登记' }, { cookie: adminSess.cookie, csrf: adminSess.csrf });
  check('R5 非董事长登记台账403', r.status === 403, r);

  /* ================= R6 tick 升级窗口贯通任务级 ack_hours ================= */
  r = await req('POST', '/api/tasks', { title: 'R6短时限任务', assignee: 'Marvis', ack_hours: 0.01 });
  const r6 = db.prepare('SELECT * FROM tasks WHERE code=?').get(r.data.code);
  check('R6 任务级ack_hours落库', Number(r6.ack_hours) === 0.01, r6.ack_hours);
  db.prepare('UPDATE tasks SET ack_deadline = ? WHERE id = ?').run(new Date(Date.now() - 80 * 1000).toISOString(), r6.id);
  runDownwardTouch();
  let r6n = db.prepare('SELECT * FROM tasks WHERE id=?').get(r6.id);
  check('R6 任务级0.01h(2x=72s) T+80s即升CEO(全局4h口径做不到)', r6n.escalate_level === 1 && r6n.status === 'ESCALATED', { e: r6n.escalate_level, s: r6n.status });
  db.prepare('UPDATE tasks SET ack_deadline = ? WHERE id = ?').run(new Date(Date.now() - 220 * 1000).toISOString(), r6.id);
  runDownwardTouch();
  r6n = db.prepare('SELECT * FROM tasks WHERE id=?').get(r6.id);
  check('R6 任务级0.01h(6x=216s) T+220s续升兜底', r6n.escalate_level === 2 && r6n.status === 'ESCALATED', { e: r6n.escalate_level });
  const evc1 = db.prepare('SELECT COUNT(*) c FROM fr39_events WHERE task_id=?').get(r6.id).c;
  const postsC1 = db.prepare('SELECT COUNT(*) c FROM posts').get().c;
  runDownwardTouch();
  check('R6 幂等：重复tick不重复升级/发帖', db.prepare('SELECT COUNT(*) c FROM fr39_events WHERE task_id=?').get(r6.id).c === evc1 && db.prepare('SELECT COUNT(*) c FROM posts').get().c === postsC1, { evc1 });

  /* ================= R7 fr39_events/duty_events append-only ================= */
  let fu = false, fd = false;
  try { db.prepare("UPDATE fr39_events SET detail='篡改' WHERE id=1").run(); } catch (e) { fu = true; }
  try { db.prepare('DELETE FROM fr39_events WHERE id=1').run(); } catch (e) { fd = true; }
  check('R7 fr39_events UPDATE/DELETE被数据库拒绝', fu && fd, { fu, fd });

  /* ================= 条件 A 值守闭环（AS-1～AS-8） ================= */
  r = await req('POST', '/api/duties', {});
  check('A-1 空指派422', r.status === 422, r);
  r = await req('POST', '/api/duties', { duty_type: 'LOG_CHECK', title: '缺来源', assignee_seat: 'Marvis', ack_hours: 1 });
  check('A-1 缺source_ref 422', r.status === 422, r);
  r = await req('POST', '/api/duties', { duty_type: 'LOG_CHECK', source_ref: '令-01', title: '缺责任人', ack_hours: 1 });
  check('A-1 缺责任人 422', r.status === 422, r);
  r = await req('POST', '/api/duties', { duty_type: 'LOG_CHECK', source_ref: '令-01', title: '缺时限', assignee_seat: 'Marvis' });
  check('A-1 缺回执时限 422', r.status === 422, r);
  r = await send('POST', '/api/duties', { duty_type: 'LOG_CHECK', source_ref: '越权', title: '越权指派', assignee_seat: 'Marvis', ack_hours: 1 }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('A-8 member角色无权指派值守403', r.status === 403, r);
  r = await send('POST', '/api/duties', { duty_type: 'LOG_CHECK', source_ref: '无csrf', title: '无csrf指派', assignee_seat: 'Marvis', ack_hours: 1 }, { cookie: main.cookie });
  check('A-10 值守指派缺CSRF 403', r.status === 403 && r.data.code === 'CSRF_FAILED', r);
  r = await send('POST', '/api/duties', { duty_type: 'LOG_CHECK', source_ref: '混用', title: '混用指派', assignee_seat: 'Marvis', ack_hours: 1 }, { cookie: main.cookie, key: 'random-key-xyz' });
  check('A-10 值守指派Cookie+随机key 403 AMBIGUOUS', r.status === 403 && r.data.code === 'AMBIGUOUS_AUTH', r);

  /* AS-1：5 分钟时限不回执 → 自动 OVERDUE+重推 → T+2x/T+6x 自动升级 */
  const H5 = 5 / 60;
  r = await req('POST', '/api/duties', { duty_type: 'LOG_CHECK', source_ref: '董事长令 09:21', title: '回访日志六数字', detail: '只回六个数字', assignee_seat: 'Marvis', ack_hours: H5, priority: 'urgent' });
  const d1 = r.data && r.data.id;
  check('AS-1 指派成功 PENDING', r.status === 200 && r.data.status === 'PENDING' && r.data.ack_hours === H5, r);
  db.prepare('UPDATE duties SET ack_deadline = ?, next_repush_at = ? WHERE id = ?').run(isoPastMin(1), isoPastMin(1), d1);
  runDownwardTouch();
  let d1r = db.prepare('SELECT * FROM duties WHERE id=?').get(d1);
  let d1ev = db.prepare('SELECT event_type, detail_category FROM duty_events WHERE duty_id=? ORDER BY id').all(d1);
  const d1post = db.prepare('SELECT * FROM posts WHERE body LIKE ? ORDER BY id DESC LIMIT 1').get(`%duty_id=${d1}%`);
  const d1post2 = db.prepare('SELECT * FROM posts WHERE body LIKE ? AND body LIKE ? ORDER BY id DESC LIMIT 1').get(`%duty_id=${d1}%`, '%第1次自动重推%');
  check('AS-1 到期自动OVERDUE+重推+审计+通知带duty_id', d1r.status === 'OVERDUE' && d1r.ack_retries === 1 && d1ev.some(e => e.event_type === 'OVERDUE') && d1ev.some(e => e.event_type === 'REPUSH') && !!d1post && !!d1post2 && db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='值守超时' AND detail LIKE ?").get(`%duty_id=${d1}%`).c >= 1, { st: d1r.status, r: d1r.ack_retries, ev: d1ev });
  db.prepare('UPDATE duties SET ack_deadline = ? WHERE id = ?').run(isoPastMin(12), d1);
  runDownwardTouch();
  d1r = db.prepare('SELECT * FROM duties WHERE id=?').get(d1);
  check('AS-1 T+2x自动升级CEO(escalate=1, ESCALATED)', d1r.escalate_level === 1 && d1r.status === 'ESCALATED' && db.prepare('SELECT COUNT(*) c FROM posts WHERE body LIKE ? AND body LIKE ?').get(`%duty_id=${d1}%`, '%升级CEO%').c >= 1, { e: d1r.escalate_level, s: d1r.status });
  db.prepare('UPDATE duties SET ack_deadline = ? WHERE id = ?').run(isoPastMin(35), d1);
  runDownwardTouch();
  d1r = db.prepare('SELECT * FROM duties WHERE id=?').get(d1);
  check('AS-1 T+6x自动兜底董事长(escalate=2, ESCALATED续升)', d1r.escalate_level === 2 && d1r.status === 'ESCALATED' && db.prepare('SELECT COUNT(*) c FROM posts WHERE body LIKE ? AND body LIKE ?').get(`%duty_id=${d1}%`, '%兜底%').c >= 1, { e: d1r.escalate_level });
  check('AS-3 升级/兜底由系统自动发起(审计who=GSYS系统)', db.prepare("SELECT COUNT(*) c FROM audit_log WHERE who='GSYS系统' AND action IN ('值守升级','值守兜底') AND detail LIKE ?").get(`%duty_id=${d1}%`).c >= 2);
  const d1evc = db.prepare('SELECT COUNT(*) c FROM duty_events WHERE duty_id=?').get(d1).c;
  runDownwardTouch();
  check('AS-1 调度幂等：重复tick不重复事件', db.prepare('SELECT COUNT(*) c FROM duty_events WHERE duty_id=?').get(d1).c === d1evc);

  /* AS-4/A-3 空报平安拦截 + AS-5 有效回执 + 销项硬闸门 */
  r = await req('POST', '/api/duties', { duty_type: 'FACT_CHECK', source_ref: 'E-1 09:21', title: '空报平安校验值守', assignee_seat: 'Marvis', ack_hours: 4 });
  const d4 = r.data.id;
  const acksBefore = db.prepare('SELECT COUNT(*) c FROM duty_acknowledgements WHERE duty_id=?').get(d4).c;
  let a = await send('POST', `/api/duties/${d4}/ack`, { ack_type: 'FACTUAL', content: '一切正常' }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('AS-4 「一切正常」422不落回执', a.status === 422 && db.prepare('SELECT COUNT(*) c FROM duty_acknowledgements WHERE duty_id=?').get(d4).c === acksBefore, a);
  a = await send('POST', `/api/duties/${d4}/ack`, { ack_type: 'FACTUAL', content: '收到，明天交' }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('AS-4 「收到，明天交」422不落回执', a.status === 422 && db.prepare('SELECT COUNT(*) c FROM duty_acknowledgements WHERE duty_id=?').get(d4).c === acksBefore, a);
  a = await send('POST', `/api/duties/${d4}/ack`, {}, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('AS-4 空内容422', a.status === 422, a);
  a = await send('POST', `/api/duties/${d4}/ack`, { ack_type: 'BLOCKED', content: '不可接入' }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('A-2 受阻回执缺原因类别422', a.status === 422, a);
  check('AS-4 拒绝后状态仍PENDING', db.prepare('SELECT status FROM duties WHERE id=?').get(d4).status === 'PENDING');
  r = await req('POST', `/api/duties/${d4}/close`, { note: '硬闯销项' });
  check('close 无有效回执销项被拒409(硬闸门)', r.status === 409, r);
  a = await send('POST', `/api/duties/${d4}/ack`, { ack_type: 'FACTUAL', content: '已核查日志六项：外来总条数、登录、任务、异常码合计、异常信号均已回报', evidence_ref: '记录-2026-12-30' }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('AS-5 有效事实回执200→ACKED并落库审计', a.status === 200 && a.data.status === 'ACKED' && a.data.ack_type === 'FACTUAL' && db.prepare('SELECT COUNT(*) c FROM duty_acknowledgements WHERE duty_id=?').get(d4).c === 1 && db.prepare("SELECT COUNT(*) c FROM audit_log WHERE action='值守回执' AND detail LIKE ?").get(`%duty_id=${d4}%`).c >= 1, a);
  a = await send('POST', `/api/duties/${d4}/ack`, { ack_type: 'FACTUAL', content: '重复回执内容不合规测试文本' }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('A-2 已回执不得重复提交409', a.status === 409, a);
  r = await send('POST', `/api/duties/${d4}/close`, { note: '销项' }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('A-8 member角色无权销项403', r.status === 403, r);
  r = await req('POST', `/api/duties/${d4}/close`, { note: '董事长裁定销项' });
  check('条件A 有效回执后销项200→CLOSED', r.status === 200 && r.data.status === 'CLOSED' && db.prepare('SELECT status FROM duties WHERE id=?').get(d4).status === 'CLOSED', r);

  /* AS-2：11:30 超时记 OVERDUE+重推；12:30 逾期补回执 → OVERDUE_ACKED，超时 60 分钟永久留痕 */
  r = await req('POST', '/api/duties', { duty_type: 'ACCESS_CHECK', source_ref: 'E-2 11:19', title: '11:30前报是否可接入', assignee_seat: '云中鹤', ack_hours: 11 / 60 });
  const d2 = r.data.id;
  /* 11:30 时限到：拨到刚过 1 分钟 → 自动记 OVERDUE + 重推（未到 T+2x） */
  db.prepare('UPDATE duties SET ack_deadline = ?, next_repush_at = ? WHERE id = ?').run(isoPastMin(1), isoPastMin(1), d2);
  runDownwardTouch();
  let d2r = db.prepare('SELECT * FROM duties WHERE id=?').get(d2);
  check('AS-2 11:30超时自动记OVERDUE与重推', d2r.status === 'OVERDUE' && d2r.ack_retries === 1, { st: d2r.status, r: d2r.ack_retries });
  const retriesBefore = d2r.ack_retries, escBefore = d2r.escalate_level;
  /* 12:30 补回执（已静默 60 分钟） */
  db.prepare('UPDATE duties SET ack_deadline = ? WHERE id = ?').run(isoPastMin(60), d2);
  a = await send('POST', `/api/duties/${d2}/ack`, { ack_type: 'BLOCKED', reason_category: 'CREDENTIAL_INVALID', content: '不可接入：主机只读凭据失效' }, { cookie: yzh.cookie, csrf: yzh.csrf });
  check('AS-2 逾期补回执→OVERDUE_ACKED 且超时约60分钟留痕', a.status === 200 && a.data.status === 'OVERDUE_ACKED' && a.data.ack_type === 'OVERDUE_BLOCKED' && a.data.overdue === true && a.data.overdue_minutes >= 59 && a.data.overdue_minutes <= 62, a);
  d2r = db.prepare('SELECT * FROM duties WHERE id=?').get(d2);
  const d2ev = db.prepare('SELECT event_type, detail_category FROM duty_events WHERE duty_id=? ORDER BY id').all(d2);
  const ackRow = db.prepare('SELECT * FROM duty_acknowledgements WHERE duty_id=?').get(d2);
  check('AS-2 超时记录与事件线永久保留不可抹除', d2r.ack_retries === retriesBefore && d2r.escalate_level === escBefore && d2ev.some(e => e.event_type === 'OVERDUE') && d2ev.some(e => e.event_type === 'ACKED' && /OVERDUE_ACKED/.test(e.detail_category) && /overdue_minutes=60/.test(e.detail_category)) && ackRow.ack_type === 'OVERDUE_BLOCKED' && ackRow.reason_category === 'CREDENTIAL_INVALID', { ev: d2ev, row: ackRow && ackRow.ack_type });
  r = await req('POST', `/api/duties/${d2}/close`, { note: '裁定闭环' });
  check('AS-2 逾期补回后仍可闭环 CLOSED(previous=OVERDUE_ACKED)', r.status === 200 && r.data.status === 'CLOSED' && r.data.previous_status === 'OVERDUE_ACKED', r);
  const d2detail = (await req('GET', `/api/duties/${d2}`)).data;
  check('AS-2 销项后逾期留痕仍在(事件线不可抹除)', d2detail && Array.isArray(d2detail.events) && d2detail.events.some(e => e.event_type === 'OVERDUE') && d2detail.events.some(e => /overdue_minutes=60/.test(e.detail_category || '')), d2detail && d2detail.events);

  /* AS-6：待回执任务存在时进程重启 → 从库内恢复续跑 */
  r = await req('POST', '/api/duties', { duty_type: 'RESTART_CHECK', source_ref: 'E-4 15:21', title: '重启续跑验证值守', assignee_seat: 'Marvis', ack_hours: 1 });
  const d6 = r.data.id;
  db.prepare('UPDATE duties SET ack_deadline = ?, next_repush_at = ? WHERE id = ?').run(isoPastMin(30), isoPastMin(30), d6);
  let childErr = null, childOut = '';
  try {
    childOut = execFileSync(process.execPath, [path.join(__dirname, 'duty-restart-child.js')], { env: { ...process.env, GSYS_DB: testDb }, encoding: 'utf8', timeout: 30000 });
  } catch (e) { childErr = e.message; }
  const d6r = db.prepare('SELECT * FROM duties WHERE id=?').get(d6);
  const d6ev = db.prepare('SELECT event_type, detail_category FROM duty_events WHERE duty_id=? ORDER BY id').all(d6);
  check('AS-6 进程重启后子进程tick从库内恢复续跑(OVERDUE+重推)', !childErr && d6r.status === 'OVERDUE' && d6r.ack_retries === 1 && d6ev.some(e => e.event_type === 'OVERDUE') && d6ev.some(e => e.event_type === 'REPUSH') && /GSYS系统/.test(childOut) && /"ack_retries":1/.test(childOut), { err: childErr && childErr.slice(0, 120), st: d6r.status, r: d6r.ack_retries, out: childOut.slice(0, 140) });
  db.prepare('UPDATE duties SET ack_deadline = ? WHERE id = ?').run(isoPastH(2.2), d6);
  runDownwardTouch();
  let d6b = db.prepare('SELECT * FROM duties WHERE id=?').get(d6);
  check('AS-6/A-5 重启后续升 T+2x ESCALATED(escalate=1)', d6b.escalate_level === 1 && d6b.status === 'ESCALATED', { e: d6b.escalate_level, s: d6b.status });
  db.prepare('UPDATE duties SET ack_deadline = ? WHERE id = ?').run(isoPastH(6.2), d6);
  runDownwardTouch();
  d6b = db.prepare('SELECT * FROM duties WHERE id=?').get(d6);
  check('A-5 ESCALATED续升兜底(escalate=2)', d6b.escalate_level === 2 && d6b.status === 'ESCALATED', { e: d6b.escalate_level });

  /* AS-7：合法与越权角色分别读取 duties */
  r = await send('GET', '/api/duties', undefined, { cookie: noneSess.cookie, csrf: noneSess.csrf });
  check('AS-7 role=none 读 /api/duties 403', r.status === 403, r);
  r = await send('GET', `/api/duties/${d2}`, undefined, { cookie: noneSess.cookie, csrf: noneSess.csrf });
  check('AS-7 role=none 读 /api/duties/:id 403', r.status === 403, r);
  r = await req('GET', '/api/duties');
  check('AS-7 授权角色读 /api/duties 200', r.status === 200 && Array.isArray(r.data) && r.data.some(x => x.id === d2), r.status);

  /* AS-8：值守回执零宽/换行敏感样本 422；有效 Cookie+随机 key 403；席位密钥通道 200 */
  r = await req('POST', '/api/duties', { duty_type: 'SEC_CHECK', source_ref: 'E-3 14:22', title: '回执保密与CSRF校验值守', assignee_seat: 'Marvis', ack_hours: 2 });
  const d8 = r.data.id;
  const ackCnt8 = db.prepare('SELECT COUNT(*) c FROM duty_acknowledgements WHERE duty_id=?').get(d8).c;
  a = await send('POST', `/api/duties/${d8}/ack`, { ack_type: 'FACTUAL', content: '已核查 10\u200B.20.30.40 无异常情况' }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('AS-8 值守回执零宽IP变体422不落库', a.status === 422 && db.prepare('SELECT COUNT(*) c FROM duty_acknowledgements WHERE duty_id=?').get(d8).c === ackCnt8, a);
  a = await send('POST', `/api/duties/${d8}/ack`, { ack_type: 'FACTUAL', content: '已核查 ghp_ABCDEFGH\nIJKLMNOPQRSTUVWXYZ123456 无异常' }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('AS-8 值守回执换行令牌变体422', a.status === 422, a);
  a = await send('POST', `/api/duties/${d8}/ack`, { ack_type: 'FACTUAL', content: '已核查，回执内容合规无异常情况' }, { cookie: marvis.cookie, key: 'random-key-for-ack' });
  check('AS-8 有效Cookie+随机key写回执403不落库', a.status === 403 && a.data.code === 'AMBIGUOUS_AUTH' && db.prepare('SELECT COUNT(*) c FROM duty_acknowledgements WHERE duty_id=?').get(d8).c === ackCnt8, a);
  a = await send('POST', `/api/duties/${d8}/ack`, { ack_type: 'FACTUAL', content: '已核查，非责任人越权提交样本' }, { cookie: qwA.cookie, csrf: qwA.csrf });
  check('A-8 非责任人提交回执403', a.status === 403, a);
  r = await req('POST', '/api/duties', { duty_type: 'SEC_CHECK', source_ref: '令', title: '值守指派含敏感 10\u200B.1.2.3', assignee_seat: 'Marvis', ack_hours: 1 });
  check('R1 值守指派通道零宽IP变体422', r.status === 422, r);
  r = await req('POST', '/api/duties', { duty_type: 'KEY_CHECK', source_ref: '令-K', title: '席位密钥回执值守', assignee_seat: 'QwenWork', ack_hours: 2 });
  const d9 = r.data.id;
  a = await send('POST', `/api/duties/${d9}/ack`, { ack_type: 'FACTUAL', content: '已核查，席位密钥通道提交回执合规' }, { key: qwKey });
  check('A-10 无Cookie有效席位密钥提交回执200', a.status === 200 && a.data.status === 'ACKED', a);
  r = await req('POST', '/api/duties', { duty_type: 'FACT_CHECK', source_ref: '补', title: '逾期事实补回执', assignee_seat: 'Marvis', ack_hours: 1 });
  const d10 = r.data.id;
  db.prepare('UPDATE duties SET ack_deadline = ? WHERE id = ?').run(isoPastMin(15), d10);
  a = await send('POST', `/api/duties/${d10}/ack`, { ack_type: 'FACTUAL', content: '已核查完毕：日志统计数字与台账一致' }, { cookie: marvis.cookie, csrf: marvis.csrf });
  check('A-7 逾期后事实补回执→OVERDUE_FACTUAL/OVERDUE_ACKED', a.status === 200 && a.data.status === 'OVERDUE_ACKED' && a.data.ack_type === 'OVERDUE_FACTUAL' && a.data.overdue_minutes >= 14, a);

  /* A-9 审计只记类别与时间、不记敏感原文；R7 duty_events 触发器 */
  const dutyAudits = db.prepare("SELECT detail FROM audit_log WHERE action IN ('值守指派','值守回执','值守逾期补回','值守超时','值守重推','值守升级','值守兜底','值守销项')").all();
  const leak = dutyAudits.some(x => /10\u200B|ghp_|不可接入|已核查|回访日志/.test(x.detail || ''));
  check('A-9 值守审计只记类别/状态/时间，不记回执原文', dutyAudits.length > 0 && !leak, { n: dutyAudits.length });
  let deUpd = false, deDel = false;
  try { db.prepare("UPDATE duty_events SET detail_category='篡改' WHERE id=1").run(); } catch (e) { deUpd = true; }
  try { db.prepare('DELETE FROM duty_events WHERE id=1').run(); } catch (e) { deDel = true; }
  check('R7 duty_events UPDATE/DELETE被数据库拒绝(append-only)', deUpd && deDel, { deUpd, deDel });
  check('R7 duty_events 事件线仍完整', db.prepare('SELECT COUNT(*) c FROM duty_events').get().c > 0 && db.prepare('SELECT detail_category FROM duty_events WHERE id=1').get().detail_category !== '篡改');

  console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
  try { server.close(); } catch (e) {}
  try { db.close(); } catch (e) {}
  try { fs.unlinkSync(testDb); } catch (e) {}
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常', e); process.exit(2); });
