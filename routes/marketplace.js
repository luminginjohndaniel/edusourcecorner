const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const express = require('express');
const db = require('../config/db');

const router = express.Router();

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

async function getCurrentUser(req) {
  return req && req.currentUser ? req.currentUser : null;
}

async function safeQuery(sql, params = [], fallback = []) {
  try {
    const [rows] = await db.query(sql, params);
    return rows;
  } catch (err) {
    if (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR') {
      return fallback;
    }
    throw err;
  }
}

async function getActiveAdsAndCountImpression(limit = 2) {
  const ads = await safeQuery(
    'SELECT * FROM ads WHERE is_active = 1 ORDER BY id DESC LIMIT ?',
    [limit],
    []
  );
  if (ads.length > 0) {
    const ids = ads.map((a) => a.id);
    await safeQuery(
      `UPDATE ads SET impressions = impressions + 1 WHERE id IN (${ids.map(() => '?').join(',')})`,
      ids
    );
  }
  return ads;
}

const uploadDir = path.join(__dirname, '..', 'public', 'uploads');
fs.mkdirSync(uploadDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const safeName = `${Date.now()}-${Math.round(Math.random() * 1e6)}${path.extname(file.originalname).toLowerCase()}`;
    cb(null, safeName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }
});

// HOME
router.get('/home', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    const ads = await getActiveAdsAndCountImpression(2);

    const recentListings = await safeQuery(
      `SELECT l.*, u.username AS seller_username,
              (l.boost_type <> 'none' AND l.boost_expires_at > NOW()) AS is_featured
       FROM listings l
       LEFT JOIN users u ON u.id = l.seller_id
       ORDER BY is_featured DESC, l.created_at DESC, l.id DESC
       LIMIT 6`,
      [],
      []
    );

    res.render('home', {
      pageTitle: 'Home',
      activeTab: 'home',
      currentUser,
      prefs: { dark_mode: Boolean(currentUser && currentUser.dark_mode) },
      ads,
      recentListings
    });
  } catch (err) {
    console.error('GET /home error:', err);
    res.status(500).send(`Failed to load home page: ${err.message}`);
  }
});

// BROWSE (Subject Pinning pinned to top of category)
router.get('/browse', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    const ads = await getActiveAdsAndCountImpression(2);
    const category = (req.query.category || 'All').trim();
    const categories = ['All', 'Textbooks', 'Supplies', 'Calculators', 'Reviewers', 'Lab Kits'];

    let sql = `
      SELECT l.*, u.username AS seller_username, u.program AS seller_program,
             (l.boost_type = 'subject_pin' AND l.boost_expires_at > NOW()) AS is_subject_pinned,
             (l.boost_type <> 'none' AND l.boost_expires_at > NOW()) AS is_featured
      FROM listings l
      LEFT JOIN users u ON u.id = l.seller_id
    `;
    const params = [];

    if (category && category !== 'All') {
      sql += ' WHERE l.category = ?';
      params.push(category);
    }

    sql += ' ORDER BY is_subject_pinned DESC, is_featured DESC, l.created_at DESC, l.id DESC';

    const listings = await safeQuery(sql, params, []);

    res.render('browse', {
      pageTitle: 'Browse',
      activeTab: 'browse',
      currentUser,
      prefs: { dark_mode: Boolean(currentUser && currentUser.dark_mode) },
      ads,
      categories,
      selectedCategory: category,
      listings
    });
  } catch (err) {
    console.error('GET /browse error:', err);
    res.status(500).send(`Failed to load browse page: ${err.message}`);
  }
});

// BUY & SEARCH (Quick Boost pinned to top of search)
router.get('/buy', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    const q = (req.query.q || '').trim();
    const category = (req.query.category || 'All').trim();
    const minPrice = req.query.minPrice !== undefined && req.query.minPrice !== '' ? Number(req.query.minPrice) : null;
    const maxPrice = req.query.maxPrice !== undefined && req.query.maxPrice !== '' ? Number(req.query.maxPrice) : null;
    const sort = (req.query.sort || 'newest').trim();

    const categories = ['All', 'Textbooks', 'Supplies', 'Calculators', 'Reviewers', 'Lab Kits'];

    let sql = `
      SELECT l.*, u.username AS seller_username, u.full_name AS seller_name,
             (l.boost_type = 'quick_boost' AND l.boost_expires_at > NOW()) AS is_quick_boosted,
             (l.boost_type <> 'none' AND l.boost_expires_at > NOW()) AS is_featured
      FROM listings l
      LEFT JOIN users u ON u.id = l.seller_id
      WHERE 1=1
    `;
    const params = [];

    if (q) {
      sql += ' AND (l.name LIKE ? OR l.description LIKE ?)';
      params.push(`%${q}%`, `%${q}%`);
    }

    if (category && category !== 'All') {
      sql += ' AND l.category = ?';
      params.push(category);
    }

    if (minPrice !== null && !Number.isNaN(minPrice)) {
      sql += ' AND l.price >= ?';
      params.push(minPrice);
    }

    if (maxPrice !== null && !Number.isNaN(maxPrice)) {
      sql += ' AND l.price <= ?';
      params.push(maxPrice);
    }

    if (sort === 'price_asc') {
      sql += ' ORDER BY is_quick_boosted DESC, l.price ASC, l.created_at DESC';
    } else if (sort === 'price_desc') {
      sql += ' ORDER BY is_quick_boosted DESC, l.price DESC, l.created_at DESC';
    } else {
      sql += ' ORDER BY is_quick_boosted DESC, is_featured DESC, l.created_at DESC, l.id DESC';
    }

    const results = await safeQuery(sql, params, []);

    res.render('buy', {
      pageTitle: 'Buy & Search',
      activeTab: 'buy',
      currentUser,
      prefs: { dark_mode: Boolean(currentUser && currentUser.dark_mode) },
      categories,
      filters: {
        q,
        category,
        minPrice: req.query.minPrice || '',
        maxPrice: req.query.maxPrice || '',
        sort
      },
      results
    });
  } catch (err) {
    console.error('GET /buy error:', err);
    res.status(500).send(`Failed to load buy page: ${err.message}`);
  }
});

// SELL FORM
router.get('/sell', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    if (!currentUser) {
      return res.redirect('/login');
    }

    res.render('sell', {
      pageTitle: 'Sell an Item',
      activeTab: 'sell',
      currentUser,
      prefs: { dark_mode: Boolean(currentUser.dark_mode) },
      errorMessage: null
    });
  } catch (err) {
    console.error('GET /sell error:', err);
    res.status(500).send(`Failed to load sell form: ${err.message}`);
  }
});

// CREATE LISTING (WITH OPTIONAL BOOST)
router.post('/sell', upload.single('photo'), async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    if (!currentUser) {
      return res.redirect('/login');
    }

    const name = (req.body.name || '').trim();
    const price = Number(req.body.price);
    const itemCondition = (req.body.item_condition || '').trim();
    const category = (req.body.category || '').trim();
    const description = (req.body.description || '').trim();
    const rawBoost = (req.body.boost_type || 'none').trim();

    if (!name || Number.isNaN(price) || price < 0 || !itemCondition || !category) {
      return res.status(400).render('sell', {
        pageTitle: 'Sell an Item',
        activeTab: 'sell',
        currentUser,
        prefs: { dark_mode: Boolean(currentUser.dark_mode) },
        errorMessage: 'Please fill out the item name, valid price, condition, and category.'
      });
    }

    const photoUrl = req.file ? `/uploads/${req.file.filename}` : null;

    let boostType = 'none';
    let boostFee = 0;
    let boostIntervalSql = 'NULL';

    if (rawBoost === 'quick_boost') {
      boostType = 'quick_boost';
      boostFee = 15.0;
      boostIntervalSql = 'DATE_ADD(NOW(), INTERVAL 12 HOUR)';
    } else if (rawBoost === 'subject_pin') {
      boostType = 'subject_pin';
      boostFee = 30.0;
      boostIntervalSql = 'DATE_ADD(NOW(), INTERVAL 3 DAY)';
    }

    await db.query(
      `INSERT INTO listings
        (seller_id, name, description, price, category, item_condition, status, photo_url, boost_type, boost_fee, boost_expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 'Available', ?, ?, ?, ${boostIntervalSql})`,
      [currentUser.id, name, description || null, price, category, itemCondition, photoUrl, boostType, boostFee]
    );

    res.redirect('/browse');
  } catch (err) {
    console.error('POST /sell error:', err);
    res.status(500).send(`Failed to publish listing: ${err.message}`);
  }
});

// TRACK AD CLICK & REDIRECT
router.get('/ads/:id/click', async (req, res) => {
  try {
    const adId = Number(req.params.id);
    const [[ad]] = await db.query('SELECT * FROM ads WHERE id = ? LIMIT 1', [adId]);
    if (!ad) return res.redirect('/home');

    await db.query('UPDATE ads SET clicks = clicks + 1 WHERE id = ?', [adId]);
    return res.redirect(ad.target_url || '/browse');
  } catch (err) {
    console.error('GET /ads/:id/click error:', err);
    res.redirect('/home');
  }
});

// BOOST AN EXISTING LISTING FROM /me
router.post('/listings/:id/boost', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    if (!currentUser) return res.redirect('/login');

    const listingId = Number(req.params.id);
    const boostType = req.body.boost_type;

    if (boostType === 'quick_boost') {
      await db.query(
        `UPDATE listings
         SET boost_type = 'quick_boost',
             boost_fee = 15.00,
             boost_expires_at = DATE_ADD(NOW(), INTERVAL 12 HOUR)
         WHERE id = ? AND seller_id = ?`,
        [listingId, currentUser.id]
      );
    } else if (boostType === 'subject_pin') {
      await db.query(
        `UPDATE listings
         SET boost_type = 'subject_pin',
             boost_fee = 30.00,
             boost_expires_at = DATE_ADD(NOW(), INTERVAL 3 DAY)
         WHERE id = ? AND seller_id = ?`,
        [listingId, currentUser.id]
      );
    }

    res.redirect('/me');
  } catch (err) {
    console.error('POST /listings/:id/boost error:', err);
    res.status(500).send('Failed to apply listing boost.');
  }
});


// CHAT REQUEST SECURITY
router.post(
  ['/chats/start', '/chats/send'],
  (req, res, next) => {
    try {
      const source = req.get('origin') ||
                     req.get('referer');

      const origin = new URL(source).origin;
      const host = req.get('host');

      const allowedOrigins = [
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'https://edusourcecorner-1.onrender.com'
      ];

      if (
        !allowedOrigins.includes(origin) ||
        new URL(origin).host !== host
      ) {
        return res.status(403).send(
          'Unauthorized request.'
        );
      }

      next();

    } catch (err) {
      return res.status(403).send(
        'Invalid request origin.'
      );
    }
  }
);


// UPDATE PRODUCT AVAILABILITY
router.post('/items/:id/status', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);

    if (!currentUser) {
      return res.redirect('/login');
    }

    // Protect against cross-site submissions
    const source = req.get('origin') || req.get('referer');

    const allowedOrigins = [
      'http://localhost:3000',
      'http://127.0.0.1:3000',
      'https://edusourcecorner-1.onrender.com'
    ];

    let origin;

    try {
      origin = new URL(source).origin;
    } catch {
      return res.status(403).send('Invalid request origin.');
    }

    if (
      !allowedOrigins.includes(origin) ||
      new URL(origin).host !== req.get('host')
    ) {
      return res.status(403).send('Unauthorized request.');
    }

    const listingId = Number(req.params.id);
    const status = req.body?.status;

    const allowedStatuses = [
      'Available',
      'Reserved',
      'Sold'
    ];

    if (
      !Number.isSafeInteger(listingId) ||
      listingId <= 0
    ) {
      return res.status(400).send('Invalid product.');
    }

    if (!allowedStatuses.includes(status)) {
      return res.status(400).send('Invalid status.');
    }

    // Verify that the current user owns the product
    const listings = await safeQuery(
      `SELECT id FROM listings
       WHERE id = ? AND seller_id = ?
       LIMIT 1`,
      [listingId, currentUser.id],
      []
    );

    if (!listings.length) {
      return res.status(403).send(
        'You cannot modify this listing.'
      );
    }

    // Update only the owner's product
    const result = await safeQuery(
      `UPDATE listings
       SET status = ?
       WHERE id = ? AND seller_id = ?`,
      [status, listingId, currentUser.id],
      null
    );

    if (!result) {
      return res.status(500).send(
        'Unable to update listing.'
      );
    }

    return res.redirect(303, '/items/' + listingId);

  } catch (err) {
    console.error('Update listing error:', err);

    return res.status(500).send(
      'Failed to update listing status.'
    );
  }
});


 // START CONVERSATION WITH SELLER
router.post('/chats/start', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);

    if (!currentUser) {
      return res.redirect('/login');
    }

    const listingId = Number(req.body?.listing_id);

    if (!Number.isSafeInteger(listingId) || listingId <= 0) {
      return res.status(400).send('Invalid listing.');
    }

    // Find the selected listing and its seller
    const listings = await safeQuery(
      `SELECT id, seller_id, name, status
       FROM listings
       WHERE id = ?
       LIMIT 1`,
      [listingId],
      []
    );

    if (!listings.length) {
      return res.status(404).send('Product not found.');
    }

    const listing = listings[0];
    if (listing.status === 'Sold') {
  return res.status(409).send(
    'This product has already been sold.'
  );
}
    const buyerId = Number(currentUser.id);
    const sellerId = Number(listing.seller_id);

    // Prevent users from messaging themselves
    if (buyerId === sellerId) {
      return res.status(400).send(
        'You cannot message your own listing.'
      );
    }

    // Find an existing conversation
    const findConversation = async () => {
      return await safeQuery(
        `SELECT id FROM conversations
         WHERE listing_id = ?
         AND is_simulated = 0
         AND (
           (user_one_id = ? AND user_two_id = ?)
           OR
           (user_one_id = ? AND user_two_id = ?)
         )
         ORDER BY id ASC
         LIMIT 1`,
        [
          listingId,
          buyerId,
          sellerId,
          sellerId,
          buyerId
        ],
        []
      );
    };

    let conversations = await findConversation();

    // Create a conversation if none exists
    if (!conversations.length) {
      await safeQuery(
        `INSERT INTO conversations
         (
           user_one_id,
           user_two_id,
           listing_id,
           is_simulated
         )
         VALUES (?, ?, ?, 0)`,
        [buyerId, sellerId, listingId],
        null
      );

      conversations = await findConversation();
    }

    if (!conversations.length) {
      return res.status(500).send(
        'Unable to create conversation.'
      );
    }

    // Open the correct private conversation
    return res.redirect(
      303,
      '/chats?chat=' + conversations[0].id
    );

  } catch (err) {
    console.error('Start conversation error:', err);

    return res.status(500).send(
      'Failed to start conversation.'
    );
  }
});

// CHATS
router.get('/chats', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    if (!currentUser) {
      return res.redirect('/login');
    }

    const conversations = await safeQuery(
      `SELECT c.*,
              u1.username AS user_one_username, u1.full_name AS user_one_name,
              u2.username AS user_two_username, u2.full_name AS user_two_name,
              l.name AS item_name
       FROM conversations c
       LEFT JOIN users u1 ON u1.id = c.user_one_id
       LEFT JOIN users u2 ON u2.id = c.user_two_id
       LEFT JOIN listings l ON l.id = c.listing_id
       WHERE c.user_one_id = ? OR c.user_two_id = ?
       ORDER BY c.id DESC`,
      [currentUser.id, currentUser.id],
      []
    );

    const activeChatId = req.query.chat ? Number(req.query.chat) : (conversations[0] ? conversations[0].id : null);
if (
  req.query.chat !== undefined &&
  (!Number.isSafeInteger(activeChatId) || activeChatId <= 0)
) {
  return res.status(404).send('Conversation not found.');
}

if (
  activeChatId &&
  !conversations.some(
    c => Number(c.id) === Number(activeChatId)
  )
) {
  return res.status(404).send('Conversation not found.');
}
    let activeMessages = [];

    
if (activeChatId) {
  activeMessages = await safeQuery(
    `SELECT m.*,
            m.sent_at AS created_at,
            u.username AS sender_username,
            u.full_name AS sender_full_name
     FROM messages m
     INNER JOIN conversations c
       ON c.id = m.conversation_id
     LEFT JOIN users u
       ON u.id = m.sender_id
     WHERE m.conversation_id = ?
       AND (c.user_one_id = ? OR c.user_two_id = ?)
     ORDER BY m.sent_at ASC, m.id ASC`,
    [activeChatId, currentUser.id, currentUser.id],
    []
  );
}


    res.render('chats', {
      pageTitle: 'Chats',
      activeTab: 'chats',
      currentUser,
      prefs: { dark_mode: Boolean(currentUser.dark_mode) },
      conversations,
      activeChatId,
      activeMessages
    });
  } catch (err) {
    console.error('GET /chats error:', err);
    res.status(500).send(`Failed to load chats: ${err.message}`);
  }
});


// SECURE MESSAGE SENDING
router.post('/chats/send', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);

    if (!currentUser) {
      return res.redirect('/login');
    }

    const conversationId = Number(
      req.body?.conversation_id
    );

    const body = String(req.body?.body || '').trim();

    if (
      !Number.isSafeInteger(conversationId) ||
      conversationId <= 0
    ) {
      return res.status(400).send(
        'Invalid conversation.'
      );
    }

    if (!body || body.length > 2000) {
      return res.status(400).send(
        'Message must contain 1 to 2000 characters.'
      );
    }

    // Save only if the sender belongs to the conversation
    const result = await safeQuery(
      `INSERT INTO messages
         (conversation_id, sender_id, body)
       SELECT c.id, ?, ?
       FROM conversations c
       WHERE c.id = ?
       AND (
         c.user_one_id = ?
         OR c.user_two_id = ?
       )`,
      [
        currentUser.id,
        body,
        conversationId,
        currentUser.id,
        currentUser.id
      ],
      null
    );

    if (!result) {
      return res.status(500).send(
        'Unable to save message.'
      );
    }

    if (result.affectedRows !== 1) {
      return res.status(403).send(
        'You cannot send messages to this conversation.'
      );
    }

    // Update conversation activity
    await safeQuery(
      `UPDATE conversations
       SET updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [conversationId],
      null
    );

    return res.redirect(
      303,
      '/chats?chat=' + conversationId
    );

  } catch (err) {
    console.error('Send message error:', err);

    return res.status(500).send(
      'Failed to send message.'
    );
  }
});


// ME / PROFILE HUB
router.get('/me', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    if (!currentUser) {
      return res.redirect('/login');
    }

    const myListings = await safeQuery(
      `SELECT *,
              (boost_type <> 'none' AND boost_expires_at > NOW()) AS is_boosted
       FROM listings
       WHERE seller_id = ?
       ORDER BY created_at DESC, id DESC`,
      [currentUser.id],
      []
    );

    const initials = (currentUser.full_name || 'U')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0].toUpperCase())
      .join('');

    res.render('me', {
      pageTitle: 'Me',
      activeTab: 'me',
      currentUser,
      initials: initials || 'U',
      prefs: { dark_mode: Boolean(currentUser.dark_mode) },
      myListings
    });
  } catch (err) {
    console.error('GET /me error:', err);
    res.status(500).send(`Failed to load profile: ${err.message}`);
  }
});

// UPDATE LISTING STATUS
router.post('/listings/:id/status', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    if (!currentUser) {
      return res.redirect('/login');
    }

    const listingId = Number(req.params.id);
    const allowed = ['Available', 'Reserved', 'Sold'];
    const nextStatus = allowed.includes(req.body.status) ? req.body.status : 'Available';

    await db.query(
      'UPDATE listings SET status = ? WHERE id = ? AND seller_id = ?',
      [nextStatus, listingId, currentUser.id]
    );

    res.redirect('/me');
  } catch (err) {
    console.error('POST /listings/:id/status error:', err);
    res.status(500).send(`Failed to update status: ${err.message}`);
  }
});

// SETTINGS
router.get('/settings', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    if (!currentUser) {
      return res.redirect('/login');
    }

    res.render('settings', {
      pageTitle: 'Settings',
      activeTab: 'settings',
      currentUser,
      prefs: { dark_mode: Boolean(currentUser.dark_mode) },
      savedNotice: req.query.saved === '1',
      errorMessage: null
    });
  } catch (err) {
    console.error('GET /settings error:', err);
    res.status(500).send(`Failed to load settings: ${err.message}`);
  }
});

// SAVE SETTINGS
router.post('/settings', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    if (!currentUser) {
      return res.redirect('/login');
    }

    const fullName = (req.body.full_name || currentUser.full_name || '').trim();
    const username = (req.body.username || currentUser.username || '').trim().toLowerCase();
    const age = req.body.age !== undefined && req.body.age !== '' ? Number(req.body.age) : (currentUser.age || null);
    const program = (req.body.program || currentUser.program || '').trim();
    const address = (req.body.address || '').trim() || null;
    const contactNumber = (req.body.contact_number || '').trim() || null;
    const darkMode = req.body.dark_mode ? 1 : 0;

    await db.query(
      `UPDATE users
       SET full_name = ?,
           username = ?,
           age = ?,
           program = ?,
           address = ?,
           contact_number = ?,
           dark_mode = ?
       WHERE id = ?`,
      [fullName, username, age, program, address, contactNumber, darkMode, currentUser.id]
    );

    res.redirect('/settings?saved=1');
  } catch (err) {
    console.error('POST /settings error:', err);
    const currentUser = await getCurrentUser(req);
    res.status(500).render('settings', {
      pageTitle: 'Settings',
      activeTab: 'settings',
      currentUser,
      prefs: { dark_mode: Boolean(currentUser && currentUser.dark_mode) },
      savedNotice: false,
      errorMessage: `Could not save settings: ${err.message}`
    });
  }
});

// ITEM DETAIL
router.get('/items/:id', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);
    const listingId = Number(req.params.id);

    const [[item]] = await db.query(
      `SELECT l.*, u.username AS seller_username, u.full_name AS seller_name, u.program AS seller_program
       FROM listings l
       LEFT JOIN users u ON u.id = l.seller_id
       WHERE l.id = ?`,
      [listingId]
    );

    if (!item) {
      return res.status(404).send('Listing not found.');
    }

    const comments = await safeQuery(
      `SELECT c.*, u.username, u.full_name
       FROM comments c
       LEFT JOIN users u ON u.id = c.user_id
       WHERE c.listing_id = ?
       ORDER BY c.created_at ASC, c.id ASC`,
      [listingId],
      []
    );

    res.render('item-detail', {
      pageTitle: item.name,
      activeTab: 'browse',
      currentUser,
      prefs: { dark_mode: Boolean(currentUser && currentUser.dark_mode) },
      item,
      comments
    });
  } catch (err) {
    console.error('GET /items/:id error:', err);
    res.status(500).send(`Failed to load item details: ${err.message}`);
  }
});



// ADMIN ACCESS PROTECTION
router.use('/admin', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');

    // Use the authenticated user verified by server.js
    const currentUser = await getCurrentUser(req);

    if (!currentUser) {
      return res.redirect('/login');
    }

    const userId = Number(currentUser.id);

    const adminIds = (process.env.ADMIN_USER_IDS || '')
      .split(',')
      .map(id => Number(id.trim()))
      .filter(id => Number.isSafeInteger(id) && id > 0);

    // Verify administrator privileges
    if (
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      !adminIds.includes(userId)
    ) {
      return res.status(403).send(
        'Access denied. Administrators only.'
      );
    }

    req.adminUser = currentUser;

    next();

  } catch (err) {
    console.error('Admin access error:', err);

    return res.status(500).send(
      'Unable to verify administrator access.'
    );
  }
});



// REGISTERED STUDENT MANAGEMENT
router.get('/admin/students', async (req, res) => {
  try {
    const currentUser = req.adminUser;

    const students = await safeQuery(
      `SELECT
        u.id,
        u.full_name,
        u.username,
        u.program,
        u.created_at,
        u.is_simulated,

        (SELECT COUNT(*)
         FROM listings l
         WHERE l.seller_id = u.id) AS total_listings,

        (SELECT COUNT(*)
         FROM listings l
         WHERE l.seller_id = u.id
         AND l.status = 'Sold') AS sold_listings

       FROM users u
       ORDER BY u.id DESC`,
      [],
      null
    );

    if (!Array.isArray(students)) {
      return res.status(500).send(
        'Unable to retrieve students.'
      );
    }

    res.render('admin-details', {
      pageTitle: 'Registered Students',
      activeTab: 'admin',
      currentUser,
      prefs: {
        dark_mode: Boolean(currentUser.dark_mode)
      },
      students,
      listing: null
    });

  } catch (err) {
    console.error('Student management error:', err);
    res.status(500).send('Failed to load students.');
  }
});


// MARKETPLACE LISTING DETAILS
router.get('/admin/listings/:id', async (req, res) => {
  try {
    const currentUser = req.adminUser;
    const listingId = Number(req.params.id);

    if (!Number.isSafeInteger(listingId) ||
        listingId <= 0) {
      return res.status(400).send('Invalid listing.');
    }

    const listings = await safeQuery(
      `SELECT
        l.id,
        l.name,
        l.category,
        l.price,
        l.description,
        l.item_condition,
        l.status,
        l.likes_count,
        l.created_at,
        l.boost_type,
        l.boost_fee,
        l.boost_expires_at,
        u.username AS seller_username,
        u.full_name AS seller_full_name

       FROM listings l
       LEFT JOIN users u
         ON u.id = l.seller_id
       WHERE l.id = ?
       LIMIT 1`,
      [listingId],
      null
    );

    if (!Array.isArray(listings)) {
      return res.status(500).send(
        'Unable to retrieve listing.'
      );
    }

    if (!listings.length) {
      return res.status(404).send('Listing not found.');
    }

    res.render('admin-details', {
      pageTitle: 'Marketplace Listing Details',
      activeTab: 'admin',
      currentUser,
      prefs: {
        dark_mode: Boolean(currentUser.dark_mode)
      },
      students: [],
      listing: listings[0]
    });

  } catch (err) {
    console.error('Listing details error:', err);
    res.status(500).send('Failed to load listing.');
  }
});

// ADMIN MODERATION & REVENUE METRICS PANEL
router.get('/admin', async (req, res) => {
  try {
    const currentUser = await getCurrentUser(req);

    const [statsRow] = await safeQuery(
      `SELECT
         (SELECT COUNT(*) FROM users) AS totalUsers,
         (SELECT COUNT(*) FROM listings) AS totalListings,
         (SELECT COUNT(*) FROM listings WHERE status = 'Available') AS availableListings,
         (SELECT COUNT(*) FROM listings WHERE status = 'Sold') AS soldListings,
         (SELECT COALESCE(SUM(boost_fee), 0) FROM listings) AS boostRevenue,
         (SELECT COUNT(*) FROM listings WHERE boost_type <> 'none' AND boost_expires_at > NOW()) AS activeBoosts`,
      [],
      [{ totalUsers: 0, totalListings: 0, availableListings: 0, soldListings: 0, boostRevenue: 0, activeBoosts: 0 }]
    );

    const ads = await safeQuery('SELECT * FROM ads ORDER BY id DESC', [], []);
    const adMetrics = ads.reduce(
      (acc, ad) => {
        acc.totalImpressions += Number(ad.impressions || 0);
        acc.totalClicks += Number(ad.clicks || 0);
        acc.estimatedAdRevenue += Number(ad.clicks || 0) * Number(ad.rate_per_click || 0);
        return acc;
      },
      { totalImpressions: 0, totalClicks: 0, estimatedAdRevenue: 0 }
    );

    const listings = await safeQuery(
      `SELECT l.*, u.username AS seller_username, u.full_name AS seller_name
       FROM listings l
       LEFT JOIN users u ON u.id = l.seller_id
       ORDER BY l.created_at DESC, l.id DESC
       LIMIT 30`,
      [],
      []
    );

    const users = await safeQuery(
      `SELECT *
       FROM users
       ORDER BY id DESC
       LIMIT 25`,
      [],
      []
    );

    const reports = await safeQuery(
      `SELECT r.*, l.name AS item_name, u.username AS reporter_username
       FROM reports r
       LEFT JOIN listings l ON l.id = r.listing_id
       LEFT JOIN users u ON u.id = r.reporter_id
       ORDER BY r.id DESC
       LIMIT 20`,
      [],
      []
    );

    res.render('admin', {
      pageTitle: 'Admin Panel',
      activeTab: 'admin',
      currentUser,
      prefs: { dark_mode: Boolean(currentUser && currentUser.dark_mode) },
      stats: statsRow || { totalUsers: 0, totalListings: 0, availableListings: 0, soldListings: 0, boostRevenue: 0, activeBoosts: 0 },
      ads,
      adMetrics,
      listings,
      users,
      reports,
      notice: req.query.notice || null
    });
  } catch (err) {
    console.error('GET /admin error:', err);
    res.status(500).send(`Failed to load admin panel: ${err.message}`);
  }
});

// ADMIN: CREATE NEW SPONSOR AD
router.post('/admin/ads', async (req, res) => {
  try {
    const sponsorName = (req.body.sponsor_name || '').trim();
    const adType = req.body.ad_type === 'sponsored' ? 'sponsored' : 'banner';
    const headline = (req.body.headline || '').trim();
    const subtext = (req.body.subtext || '').trim() || null;
    const targetUrl = (req.body.target_url || '/browse').trim();
    const ratePerClick = Number(req.body.rate_per_click) || 2.0;

    if (sponsorName && headline) {
      await db.query(
        `INSERT INTO ads (sponsor_name, ad_type, headline, subtext, target_url, rate_per_click, is_active)
         VALUES (?, ?, ?, ?, ?, ?, 1)`,
        [sponsorName, adType, headline, subtext, targetUrl, ratePerClick]
      );
    }

    res.redirect('/admin?notice=' + encodeURIComponent('Sponsor ad published.'));
  } catch (err) {
    console.error('POST /admin/ads error:', err);
    res.status(500).send(`Failed to create ad: ${err.message}`);
  }
});

// ADMIN: TOGGLE AD ACTIVE STATUS
router.post('/admin/ads/:id/toggle', async (req, res) => {
  try {
    const adId = Number(req.params.id);
    await db.query('UPDATE ads SET is_active = IF(is_active = 1, 0, 1) WHERE id = ?', [adId]);
    res.redirect('/admin?notice=' + encodeURIComponent(`Ad #${adId} status toggled.`));
  } catch (err) {
    console.error('POST /admin/ads/:id/toggle error:', err);
    res.status(500).send(`Failed to toggle ad: ${err.message}`);
  }
});

// ADMIN: UPDATE LISTING STATUS
router.post('/admin/listings/:id/status', async (req, res) => {
  try {
    const listingId = Number(req.params.id);
    const allowed = ['Available', 'Reserved', 'Sold'];
    const nextStatus = allowed.includes(req.body.status) ? req.body.status : 'Available';

    await db.query('UPDATE listings SET status = ? WHERE id = ?', [nextStatus, listingId]);
    res.redirect('/admin?notice=' + encodeURIComponent(`Listing #${listingId} marked as ${nextStatus}.`));
  } catch (err) {
    console.error('POST /admin/listings/:id/status error:', err);
    res.status(500).send(`Failed to update listing status: ${err.message}`);
  }
});

// ADMIN: DELETE LISTING
router.post('/admin/listings/:id/delete', async (req, res) => {
  try {
    const listingId = Number(req.params.id);
    await db.query('DELETE FROM listings WHERE id = ?', [listingId]);
    res.redirect('/admin?notice=' + encodeURIComponent(`Listing #${listingId} removed.`));
  } catch (err) {
    console.error('POST /admin/listings/:id/delete error:', err);
    res.status(500).send(`Failed to delete listing: ${err.message}`);
  }
});

// SIGN UP PAGE
router.get('/signup', async (req, res) => {
  const currentUser = await getCurrentUser(req);
  res.render('signup', {
    pageTitle: 'Sign Up',
    activeTab: 'signup',
    currentUser,
    prefs: { dark_mode: Boolean(currentUser && currentUser.dark_mode) },
    errorMessage: null,
    formData: {}
  });
});

// SIGN UP SUBMIT
router.post('/signup', async (req, res) => {
  try {
    const fullName = (req.body.full_name || '').trim();
    const username = (req.body.username || '').trim().toLowerCase();
    const email = (req.body.email || '').trim().toLowerCase();
    const program = (req.body.program || 'BS Information Technology').trim();
    const password = req.body.password || '';
    const confirmPassword = req.body.confirm_password || '';

    const formData = { full_name: fullName, username, email, program };

    if (!fullName || !username || !email || !password) {
      return res.status(400).render('signup', {
        pageTitle: 'Sign Up',
        activeTab: 'signup',
        currentUser: null,
        prefs: { dark_mode: false },
        errorMessage: 'Please complete all required fields.',
        formData
      });
    }

    if (password.length < 6) {
      return res.status(400).render('signup', {
        pageTitle: 'Sign Up',
        activeTab: 'signup',
        currentUser: null,
        prefs: { dark_mode: false },
        errorMessage: 'Password must be at least 6 characters long.',
        formData
      });
    }

    if (password !== confirmPassword) {
      return res.status(400).render('signup', {
        pageTitle: 'Sign Up',
        activeTab: 'signup',
        currentUser: null,
        prefs: { dark_mode: false },
        errorMessage: 'Passwords do not match.',
        formData
      });
    }

    const [[existing]] = await db.query(
      'SELECT id FROM users WHERE LOWER(username) = ? OR LOWER(email) = ? LIMIT 1',
      [username, email]
    );

    if (existing) {
      return res.status(400).render('signup', {
        pageTitle: 'Sign Up',
        activeTab: 'signup',
        currentUser: null,
        prefs: { dark_mode: false },
        errorMessage: 'That username or email is already registered.',
        formData
      });
    }

    const passwordHash = hashPassword(password);
    const [result] = await db.query(
      `INSERT INTO users (full_name, username, email, password_hash, program, total_spent, total_sold, dark_mode)
       VALUES (?, ?, ?, ?, ?, 0, 0, 0)`,
      [fullName, username, email, passwordHash, program]
    );

    res.setSessionUser(result.insertId);
    res.redirect('/me');
  } catch (err) {
    console.error('POST /signup error:', err);
    res.status(500).render('signup', {
      pageTitle: 'Sign Up',
      activeTab: 'signup',
      currentUser: null,
      prefs: { dark_mode: false },
      errorMessage: `Sign up failed: ${err.message}`,
      formData: {
        full_name: req.body.full_name || '',
        username: req.body.username || '',
        email: req.body.email || '',
        program: req.body.program || 'BS Information Technology'
      }
    });
  }
});

// LOGIN PAGE
router.get('/login', async (req, res) => {
  const currentUser = await getCurrentUser(req);
  res.render('login', {
    pageTitle: 'Log In',
    activeTab: 'login',
    currentUser,
    prefs: { dark_mode: Boolean(currentUser && currentUser.dark_mode) },
    errorMessage: null,
    identifier: ''
  });
});

// LOGIN SUBMIT
router.post('/login', async (req, res) => {
  const identifier = (req.body.identifier || '').trim();
  const password = req.body.password || '';

  try {
    if (!identifier || !password) {
      return res.status(400).render('login', {
        pageTitle: 'Log In',
        activeTab: 'login',
        currentUser: null,
        prefs: { dark_mode: false },
        errorMessage: 'Enter your username or email and password.',
        identifier
      });
    }

    const [[user]] = await db.query(
      'SELECT * FROM users WHERE LOWER(username) = ? OR LOWER(email) = ? LIMIT 1',
      [identifier.toLowerCase(), identifier.toLowerCase()]
    );

    if (!user) {
      return res.status(401).render('login', {
        pageTitle: 'Log In',
        activeTab: 'login',
        currentUser: null,
        prefs: { dark_mode: false },
        errorMessage: 'No account found with that username or email.',
        identifier
      });
    }

    let passwordOk = false;
    if (user.password_hash) {
      passwordOk = verifyPassword(password, user.password_hash);
    } else {
      const upgradedHash = hashPassword(password);
      await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [upgradedHash, user.id]);
      passwordOk = true;
    }

    if (!passwordOk) {
      return res.status(401).render('login', {
        pageTitle: 'Log In',
        activeTab: 'login',
        currentUser: null,
        prefs: { dark_mode: false },
        errorMessage: 'Incorrect password. Please try again.',
        identifier
      });
    }

    res.setSessionUser(user.id);
    return res.redirect('/me');
  } catch (err) {
    console.error('POST /login error:', err);
    return res.status(500).render('login', {
      pageTitle: 'Log In',
      activeTab: 'login',
      currentUser: null,
      prefs: { dark_mode: false },
      errorMessage: `Login failed: ${err.message}`,
      identifier
    });
  }
});

// LOGOUT
router.post('/logout', (req, res) => {
  res.clearSessionUser();
  res.redirect('/login');
});

module.exports = router;