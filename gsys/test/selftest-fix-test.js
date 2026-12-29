'use strict';
/* 自测修复草案专项验证：统一异常出口 + 入参类型校验 + 请求体上限 + 安全响应头 + 构建标识
 * 仅候选分支使用，不改冻结基线 f137c9be
 */
const path = require('path');
const fs = require('fs');
const os = require('os');
const testDb = path.join(os.tmpdir(), `gsys-selftest-fix-${process.pid}.db`);
if (fs.existsSync(testDb)) fs.unlinkSync(testDb);
process.env.GSYS_DB = testDb;
process.env.GSYS_BUILD_SHA = 'selftest-fix-draft';
const { app, db } = require('../server.js');

let BASE = '';
let pass = 0, fail = 0;
async function raw(method, p, rawBody, headers = {}) {
  const res = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: rawBody });
  let data = null; try { data = await res.json(); } catch {}
  return { status: res.status, data, headers: res.headers };
}
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' | ' + JSON.stringify(extra).slice(0, 220) : '')); }
}

(async () => {
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  BASE = `http://127.0.0.1:${server.address().port}`;

  let r = await raw('POST', '/api/login', '{bad json');
  check('X1 非法JSON返回400且不回显内部错误', r.status === 400 && r.data && r.data.error === '请求体不是合法 JSON', r);
  check('X1b 响应不含内部异常文本', r.data && !/invalid JSON|SyntaxError|Unexpected/i.test(JSON.stringify(r.data)), r.data);

  r = await raw('POST', '/api/login', JSON.stringify({ username: { $ne: null }, password: { $ne: null } }));
  check('X2 username对象返回400且无sqlite内部报错', r.status === 400 && r.data && !/named parameter|sqlite/i.test(JSON.stringify(r.data)), r);

  r = await raw('POST', '/api/login', JSON.stringify({ username: ['dongshizhang'], password: 'x' }));
  check('X3 username数组返回400', r.status === 400 && r.data && !/named parameter/i.test(JSON.stringify(r.data)), r);

  r = await raw('POST', '/api/login', JSON.stringify({ username: 'a'.repeat(65), password: 'x' }));
  check('X4 username超过64位返回400', r.status === 400, r);

  r = await raw('POST', '/api/login', JSON.stringify({ username: 'dongshizhang', password: 'y'.repeat(300 * 1024) }));
  check('X5 超过256kb请求体返回413且无内部错误', r.status === 413 && r.data && r.data.error === '请求体过大', r);

  r = await raw('GET', '/api/nonexistent-route-probe', null);
  check('X6 未知接口返回404 JSON统一出口', r.status === 404 && r.data && r.data.error === '接口不存在', r);

  r = await raw('GET', '/api/health', null);
  check('X7 /api/health 带构建标识', r.status === 200 && r.data && r.data.build === 'selftest-fix-draft', r.data);

  r = await raw('POST', '/api/login', JSON.stringify({ username: 'dongshizhang', password: 'Flyteos@2026' }));
  check('X8 正常登录不被入参校验误伤', r.status === 200 && r.data && r.data.must_change_password === true, r.data);

  r = await raw('POST', '/api/login', JSON.stringify({ username: 'x', password: 'y' }));
  check('X9 安全响应头齐全', r.headers.get('x-content-type-options') === 'nosniff' &&
    r.headers.get('x-frame-options') === 'SAMEORIGIN' &&
    r.headers.get('referrer-policy') === 'no-referrer' &&
    !!r.headers.get('permissions-policy') &&
    r.headers.get('cache-control') === 'no-store',
  { ct: r.headers.get('x-content-type-options'), xf: r.headers.get('x-frame-options'), rp: r.headers.get('referrer-policy'), pp: r.headers.get('permissions-policy'), cc: r.headers.get('cache-control') });

  r = await raw('POST', '/api/login', JSON.stringify({ username: 'x', password: 'y' }));
  check('X10 响应不泄露X-Powered-By', !r.headers.get('x-powered-by'), r.headers.get('x-powered-by'));

  console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
  await new Promise((resolve) => server.close(resolve));
  try { db.close(); } catch (e) { /* ignore */ }
  try { if (fs.existsSync(testDb)) fs.unlinkSync(testDb); } catch (e) { /* ignore */ }
  process.exitCode = fail ? 1 : 0;
})();
