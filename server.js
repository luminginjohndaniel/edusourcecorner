const path = require('path');
const express = require('express');
require('dotenv').config();

const db = require('./config/db');
const marketplaceRoutes = require('./routes/marketplace');
const { SESSION_TTL_MS, parseCookies, createSessionTools, validPasswordHash, isAdministrator } = require('./lib/security');

const app = express();
const PORT = process.env.PORT || 3000;
const { signUserId, verifyUserId, csrfToken } = createSessionTools(process.env.SESSION_SECRET);
const cookieOptions = {
  httpOnly: true,
  sameSite: 'lax',
  secure: process.env.NODE_ENV === 'production' || process.env.RENDER === 'true',
  path: '/'
};

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.use(async (req, res, next) => {
  res.setSessionUser = (userId) => {
    const signed = signUserId(userId);
    res.cookie('edusource_uid', signed, { ...cookieOptions, maxAge: SESSION_TTL_MS });
  };

  res.clearSessionUser = () => {
    res.clearCookie('edusource_uid', cookieOptions);
  };

  try {
    const cookies = parseCookies(req.headers.cookie || '');
    const uid = verifyUserId(cookies.edusource_uid);
    let user = null;

    if (uid) {
      const [[found]] = await db.query('SELECT * FROM users WHERE id = ? LIMIT 1', [uid]);
      // Accounts without a valid password hash cannot use an old session either.
      if (found && validPasswordHash(found.password_hash)) {
        const { password_hash, ...profile } = found;
        user = profile;
      }
    }

    req.currentUser = user;
    res.locals.currentUser = user;
    res.locals.isAdmin = isAdministrator(user);
    req.adminCsrfToken = res.locals.isAdmin ? csrfToken(cookies.edusource_uid) : null;
    res.locals.adminCsrfToken = req.adminCsrfToken;
    if (user || req.path === '/login' || req.path === '/signup') {
      res.set('Cache-Control', 'no-store');
    }
    if (cookies.edusource_uid && !user) res.clearSessionUser();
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
