const path = require('path');
const crypto = require('crypto');
const express = require('express');
require('dotenv').config();

const db = require('./config/db');
const marketplaceRoutes = require('./routes/marketplace');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!SESSION_SECRET || SESSION_SECRET.length < 32) {
  throw new Error('A secure SESSION_SECRET is required.');
}

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const map = {};
  header.split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx > -1) {
      const k = part.slice(0, idx).trim();
      const v = decodeURIComponent(part.slice(idx + 1).trim());
      map[k] = v;
    }
  });
  return map;
}

function signUserId(userId) {
  const payload = String(userId);
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function verifyUserId(token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('hex');
  const sigBuf = Buffer.from(sig || '', 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return null;
  if (!crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  const id = Number(payload);
  return Number.isInteger(id) && id > 0 ? id : null;
}

app.use(async (req, res, next) => {
  res.setSessionUser = (userId) => {
    const signed = signUserId(userId);
    res.cookie('edusource_uid', signed, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/'
    });
  };

  res.clearSessionUser = () => {
    res.clearCookie('edusource_uid', { path: '/' });
  };

  try {
    const cookies = parseCookies(req);
    const uid = verifyUserId(cookies.edusource_uid);
    let user = null;

    if (uid) {
      const [[found]] = await db.query('SELECT * FROM users WHERE id = ? LIMIT 1', [uid]);
      user = found || null;
    }

    req.currentUser = user;
    res.locals.currentUser = user;
    next();
  } catch (err) {
    next(err);
  }
});

app.get('/', (req, res) => {
  res.redirect('/home');
});

app.use('/', marketplaceRoutes);

app.use((req, res) => {
  res.status(404).send('Page not found.');
});

app.listen(PORT, () => {
  console.log(`EduSource Corner running at http://localhost:${PORT}`);
});