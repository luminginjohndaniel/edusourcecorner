const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const security = require('../lib/security');
const routeFile = path.resolve(__dirname, '../routes/marketplace.js');

function loadRoutes({ duplicate = false } = {}) {
  const handlers = [], calls = [];
  const router = {};
  for (const method of ['get', 'post', 'use']) router[method] = (...args) => handlers.push([method, ...args]);
  const multer = () => ({ single: () => (_req, _res, next) => next() });
  multer.diskStorage = () => ({});
  const db = { query: async (sql, params) => {
    calls.push({ sql, params });
    if (/^SELECT id FROM users WHERE LOWER/.test(sql)) return [duplicate ? [{ id: 1 }] : []];
    if (/INSERT INTO (users|listings)/.test(sql)) return [{ insertId: 42, affectedRows: 1 }];
    if (/FROM users u/.test(sql)) return [[{ id: 42, school_name: 'Example School', school_id: '001-A' }]];
    throw new Error('Unexpected query');
  }};
  vm.runInNewContext(fs.readFileSync(routeFile, 'utf8'), {
    module: { exports: {} }, __dirname: path.dirname(routeFile), process, console: { error() {} },
    require(name) {
      if (name === 'express') return { Router: () => router };
      if (name === 'multer') return multer;
      if (name === 'fs') return { mkdirSync() {} };
      if (name === '../config/db') return db;
      if (name === '../lib/security') return security;
      return require(name);
    }
  }, { filename: routeFile });
  return { handlers, calls };
}
async function invoke(method, route, req, options) {
  const { handlers, calls } = loadRoutes(options);
  const handler = handlers.find(([m, r]) => m === method && r === route).at(-1);
  const result = {};
  const res = { status(n) { result.status = n; return this; }, render(view, data) { result.view = view; result.data = data; return this; }, setSessionUser(id) { result.sessionId = id; }, redirect(url) { result.redirect = url; }, send(body) { result.body = body; } };
  await handler(req, res);
  return { result, calls };
}
const signup = { full_name: 'Test Student', username: 'student', email: 'student@example.com', program: 'BSIT', school_name: ' Example School ', school_id: ' 001-A ', password: 'password123', confirm_password: 'password123' };
test('signup stores school name and student ID as strings, retaining leading zeroes', async () => {
  const { result, calls } = await invoke('post', '/signup', { body: signup });
  assert.equal(result.redirect, '/me'); assert.equal(result.sessionId, 42);
  const insert = calls.find(c => c.sql.includes('INSERT INTO users'));
  assert.match(insert.sql, /school_name, school_id/);
  assert.equal(insert.params[5], 'Example School'); assert.equal(insert.params[6], '001-A');
  assert.ok(security.verifyPassword('password123', insert.params[3]));
});
test('signup rejects missing, blank, oversized or non-string school fields before database access', async () => {
  for (const patch of [{ school_name: '' }, { school_id: '  ' }, { school_id: 'X'.repeat(65) }, { school_name: 'X'.repeat(161) }, { school_id: ['001'] }]) {
    const { result, calls } = await invoke('post', '/signup', { body: { ...signup, ...patch } });
    assert.equal(result.status, 400); assert.equal(calls.length, 0);
    assert.equal(result.data.formData.password, undefined);
  }
});
test('signup retains entered school fields on validation and duplicate-account errors', async () => {
  for (const [body, opts] of [[{ ...signup, confirm_password: 'wrong' }, {}], [signup, { duplicate: true }]]) {
    const { result, calls } = await invoke('post', '/signup', { body }, opts);
    assert.equal(result.status, 400); assert.equal(result.data.formData.school_id, '001-A');
    assert.equal(result.data.formData.school_name, 'Example School'); assert.ok(!calls.some(c => c.sql.includes('INSERT INTO users')));
  }
});
test('selling with omitted or blank description inserts empty string, never NULL', async () => {
  for (const description of [undefined, '', '  ', ' Barely used ']) {
    const { result, calls } = await invoke('post', '/sell', { currentUser: { id: 42 }, body: { name: 'Book', price: '100', item_condition: 'Good', category: 'Textbooks', description } });
    assert.equal(result.redirect, '/browse'); assert.equal(calls[0].params[2], description?.trim() || '');
  }
});
test('protected student directory selects school fields but not password hashes', async () => {
  const { result, calls } = await invoke('get', '/admin/students', { adminUser: { id: 42 } });
  assert.equal(result.view, 'admin-details'); assert.equal(result.data.students[0].school_id, '001-A');
  assert.match(calls[0].sql, /u.school_name/); assert.match(calls[0].sql, /u.school_id/); assert.doesNotMatch(calls[0].sql, /password_hash/);
});
