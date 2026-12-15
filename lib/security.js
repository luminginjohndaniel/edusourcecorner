const crypto = require('node:crypto');

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_PASSWORD_BYTES = 1024;
const HASH_PATTERN = /^[a-f0-9]{32}:[a-f0-9]{128}$/i;

function validPasswordInput(password) {
  return typeof password === 'string' && password.length > 0 &&
    Buffer.byteLength(password, 'utf8') <= MAX_PASSWORD_BYTES;
}

function validPasswordHash(hash) {
  return typeof hash === 'string' && HASH_PATTERN.test(hash);
}

function hashPassword(password) {
  if (!validPasswordInput(password)) throw new Error('Invalid password input.');
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${key}`;
}

function verifyPassword(password, storedHash) {
  if (!validPasswordInput(password) || !validPasswordHash(storedHash)) return false;
  const [salt, keyHex] = storedHash.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(Buffer.from(keyHex, 'hex'), derived);
}

function isAdministrator(user, configuredIds = process.env.ADMIN_USER_IDS) {
  if (!user || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0 ||
      Number(user.is_simulated) === 1) return false;
  const ids = String(configuredIds || '').split(',').map(id => id.trim())
    .filter(id => /^\d+$/.test(id)).map(Number)
    .filter(id => Number.isSafeInteger(id) && id > 0);
  return ids.includes(Number(user.id));
}

function parseCookies(header = '') {
  const result = Object.create(null);
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    try { result[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
    catch (_) { /* Ignore malformed cookie values. */ }
  }
  return result;
}

function secureEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const aa = Buffer.from(a), bb = Buffer.from(b);
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

function createSessionTools(secret, now = Date.now) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('A secure SESSION_SECRET is required (at least 32 characters).');
  }
  const mac = (scope, value) => crypto.createHmac('sha256', secret)
    .update(scope + ':' + value).digest('hex');
  function signUserId(id) {
    id = Number(id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid account ID.');
    const payload = `v2.${id}.${now() + SESSION_TTL_MS}.${crypto.randomBytes(16).toString('hex')}`;
    return `${payload}.${mac('session', payload)}`;
  }
  function verifyUserId(token) {
    if (typeof token !== 'string' || token.length > 256) return null;
    const match = /^v2\.(\d+)\.(\d+)\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(token);
    if (!match) return null;
    const [, uid, expires, nonce, signature] = match;
    if (!secureEqual(signature, mac('session', `v2.${uid}.${expires}.${nonce}`))) return null;
    const id = Number(uid), expiry = Number(expires);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(expiry) || expiry <= now()) return null;
    return id;
  }
  function csrfToken(token) {
    return verifyUserId(token) ? mac('admin-csrf', token) : null;
  }
  return { signUserId, verifyUserId, csrfToken };
}

function requireAdmin(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (!req.currentUser) return res.redirect('/login');
  if (!isAdministrator(req.currentUser)) return res.status(403).send('Access denied. Administrators only.');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) &&
      (!req.adminCsrfToken || !secureEqual(req.body?._csrf, req.adminCsrfToken))) {
    return res.status(403).send('Invalid security token. Reload the admin page and try again.');
  }
  req.adminUser = req.currentUser;
  return next();
}

module.exports = { SESSION_TTL_MS, validPasswordInput, validPasswordHash, hashPassword,
  verifyPassword, isAdministrator, parseCookies, createSessionTools, requireAdmin };
