const crypto = require('crypto');
const sessions = new Map(); // token -> user (cleared when the server restarts)

const hash = (password, salt) => crypto.scryptSync(password, salt, 64).toString('hex');

module.exports = function auth(app, db) {
  const login = (res, user) => {
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, user);
    res.json({ token, name: user.name });
  };

  app.post('/api/signup', async (req, res, next) => {
    try {
      const { name, email, password } = req.body;
      if (![name, email, password].every((v) => typeof v === 'string' && v.trim()) || password.length < 8)
        return res.status(400).json({ error: 'Name, email and an 8+ character password are required' });
      const salt = crypto.randomBytes(16).toString('hex');
      const [r] = await db.execute('INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)',
        [name.trim(), email.trim().toLowerCase(), `${salt}:${hash(password, salt)}`]);
      login(res, { id: r.insertId, name: name.trim() });
    } catch (err) {
      if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'Email already registered' });
      next(err);
    }
  });

  app.post('/api/login', async (req, res, next) => {
    try {
      const { email, password } = req.body;
      const [[user]] = await db.execute('SELECT * FROM users WHERE email = ?', [String(email).trim().toLowerCase()]);
      const [salt, saved] = user ? user.password_hash.split(':') : ['', ''];
      if (!user || !crypto.timingSafeEqual(Buffer.from(saved), Buffer.from(hash(String(password), salt))))
        return res.status(401).json({ error: 'Wrong email or password' });
      login(res, { id: user.id, name: user.name });
    } catch (err) { next(err); }
  });

  const required = (req, res, next) => {
    req.user = sessions.get((req.headers.authorization || '').replace('Bearer ', ''));
    if (!req.user) return res.status(401).json({ error: 'Please log in' });
    next();
  };
  return { required, sessions };
};
