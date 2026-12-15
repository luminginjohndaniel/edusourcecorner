const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword, verifyPassword, validPasswordHash, isAdministrator,
  createSessionTools, parseCookies, requireAdmin, SESSION_TTL_MS } = require('../lib/security');

const hash = hashPassword('test-only-password');

test('existing scrypt hashes verify; incorrect passwords fail', () => {
  assert.equal(validPasswordHash(hash), true);
  assert.equal(verifyPassword('test-only-password', hash), true);
  assert.equal(verifyPassword('wrong', hash), false);
});
test('missing or malformed hashes and invalid password types fail closed', () => {
  for (const value of [null, undefined, '', 'plaintext', 'a:b', 42, hash + ':junk']) {
    assert.equal(verifyPassword('anything', value), false);
  }
  for (const value of [null, {}, [], 123, '', 'a'.repeat(1025)]) {
    assert.equal(verifyPassword(value, hash), false);
  }
});
test('administrator allowlist denies ordinary, anonymous and simulated accounts', () => {
  assert.equal(isAdministrator({ id: 42001 }, '42001, 8'), true);
  assert.equal(isAdministrator({ id: '8' }, '42001, 8'), true);
  assert.equal(isAdministrator({ id: 7 }, '42001, 8'), false);
  assert.equal(isAdministrator(null, '42001'), false);
  assert.equal(isAdministrator({ id: 42001, is_simulated: 1 }, '42001'), false);
  assert.equal(isAdministrator({ id: 42001 }, ''), false);
  assert.equal(isAdministrator({ id: 42001 }, '42001x'), false);
});
test('signed sessions reject tampering, old format, wrong secret and expiry', () => {
  let time = 100000;
  const tools = createSessionTools('a'.repeat(64), () => time);
  const cookie = tools.signUserId(7);
  assert.equal(tools.verifyUserId(cookie), 7);
  assert.equal(tools.verifyUserId(cookie.replace('v2.7.', 'v2.8.')), null);
  assert.equal(tools.verifyUserId('7.oldsignature'), null);
  assert.equal(createSessionTools('b'.repeat(64), () => time).verifyUserId(cookie), null);
  assert.notEqual(tools.signUserId(7), cookie);
  assert.ok(tools.csrfToken(cookie));
  time += SESSION_TTL_MS;
  assert.equal(tools.verifyUserId(cookie), null);
  assert.equal(tools.csrfToken(cookie), null);
  assert.throws(() => createSessionTools('short'));
});
test('malformed cookie values do not crash parsing', () => {
  const cookies = parseCookies('bad=%E0%A4%A; edusource_uid=valid; __proto__=safe');
  assert.equal(cookies.edusource_uid, 'valid');
  assert.equal(cookies.bad, undefined);
  assert.equal(Object.getPrototypeOf(cookies), null);
});
function callAdmin(req) {
  let result = {};
  const res = {
    set(k,v) { result[k]=v; return this; },
    status(n) { result.status=n; return this; },
    send(body) { result.body=body; return this; },
    redirect(url) { result.redirect=url; return this; }
  };
  requireAdmin(req, res, () => {result.next=true;});
  return result;
}
test('admin middleware checks authorization and blocks missing/wrong CSRF token on POST', () => {
  const previous = process.env.ADMIN_USER_IDS;
  process.env.ADMIN_USER_IDS='42001';
  try {
    assert.equal(callAdmin({ method:'GET' }).redirect, '/login');
    assert.equal(callAdmin({ method:'GET', currentUser:{id:7} }).status,403);
    const user = { id:42001 };
    const allowed = {method:'GET',currentUser:user};
    assert.equal(callAdmin(allowed).next,true);
    assert.equal(allowed.adminUser,user);
    assert.equal(callAdmin({method:'POST',currentUser:user}).status,403);
    assert.equal(callAdmin({method:'POST',currentUser:user,adminCsrfToken:'correct',body:{_csrf:'wrong'}}).status,403);
    assert.equal(callAdmin({method:'POST',currentUser:user,adminCsrfToken:'correct',body:{_csrf:'correct'}}).next,true);
    assert.equal(callAdmin({method:'POST',currentUser:{id:7},adminCsrfToken:'correct',body:{_csrf:'correct'}}).status,403);
  } finally {
    if(previous===undefined) delete process.env.ADMIN_USER_IDS; else process.env.ADMIN_USER_IDS=previous;
  }
});
