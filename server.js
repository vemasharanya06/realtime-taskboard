require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const connect = require('./db');
const auth = require('./auth');

const USERS = `CREATE TABLE IF NOT EXISTS users (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(100) NOT NULL,
  email VARCHAR(150) NOT NULL UNIQUE, password_hash VARCHAR(255) NOT NULL)`;
const BOARDS = `CREATE TABLE IF NOT EXISTS boards (id INT AUTO_INCREMENT PRIMARY KEY, title VARCHAR(150) NOT NULL,
  owner_id INT NOT NULL, FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE)`;
const MEMBERS = `CREATE TABLE IF NOT EXISTS members (board_id INT, user_id INT, PRIMARY KEY (board_id, user_id),
  FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE)`;
const TASKS = `CREATE TABLE IF NOT EXISTS tasks (id INT AUTO_INCREMENT PRIMARY KEY, board_id INT NOT NULL,
  title VARCHAR(200) NOT NULL, status ENUM('todo','doing','done') NOT NULL DEFAULT 'todo',
  FOREIGN KEY (board_id) REFERENCES boards(id) ON DELETE CASCADE)`;

(async () => {
  const db = await connect('taskboard_app', [USERS, BOARDS, MEMBERS, TASKS]);
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);
  app.use(express.json());
  app.use(express.static('public'));
  const { required, sessions } = auth(app, db);

  const wrap = (fn) => (req, res, next) => fn(req, res).catch(next);
  const isMember = async (boardId, userId) => {
    const [rows] = await db.execute('SELECT 1 FROM members WHERE board_id = ? AND user_id = ?', [boardId, userId]);
    return rows.length > 0;
  };
  const guard = (req, res, next) => isMember(req.params.board, req.user.id)
    .then((ok) => (ok ? next() : res.status(403).json({ error: 'Not your board' })))
    .catch(next);
  const changed = (req, message) => io.to(`board:${req.params.board}`).emit('changed', `${req.user.name} ${message}`);

  app.get('/api/boards', required, wrap(async (req, res) => {
    const [rows] = await db.execute(`SELECT b.id, b.title, b.owner_id = ? AS owner FROM boards b
      JOIN members m ON m.board_id = b.id WHERE m.user_id = ?`, [req.user.id, req.user.id]);
    res.json(rows);
  }));
  app.post('/api/boards', required, wrap(async (req, res) => {
    const title = String(req.body.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Title required' });
    const [r] = await db.execute('INSERT INTO boards (title, owner_id) VALUES (?, ?)', [title, req.user.id]);
    await db.execute('INSERT INTO members VALUES (?, ?)', [r.insertId, req.user.id]);
    res.json({ id: r.insertId });
  }));
  app.post('/api/boards/:board/members', required, guard, wrap(async (req, res) => {
    const [[board]] = await db.execute('SELECT owner_id FROM boards WHERE id = ?', [req.params.board]);
    if (board.owner_id !== req.user.id) return res.status(403).json({ error: 'Only the owner can add members' });
    const [[user]] = await db.execute('SELECT id FROM users WHERE email = ?', [String(req.body.email).trim().toLowerCase()]);
    if (!user) return res.status(404).json({ error: 'No user with that email' });
    await db.execute('INSERT IGNORE INTO members VALUES (?, ?)', [req.params.board, user.id]);
    res.json({ ok: true });
  }));
  app.get('/api/boards/:board/tasks', required, guard, wrap(async (req, res) => {
    const [rows] = await db.execute('SELECT * FROM tasks WHERE board_id = ? ORDER BY id', [req.params.board]);
    res.json(rows);
  }));
  app.post('/api/boards/:board/tasks', required, guard, wrap(async (req, res) => {
    const title = String(req.body.title || '').trim();
    if (!title) return res.status(400).json({ error: 'Title required' });
    await db.execute('INSERT INTO tasks (board_id, title) VALUES (?, ?)', [req.params.board, title]);
    changed(req, `added "${title}"`);
    res.json({ ok: true });
  }));
  app.patch('/api/boards/:board/tasks/:id', required, guard, wrap(async (req, res) => {
    const { status, title } = req.body;
    if (status !== undefined && !['todo', 'doing', 'done'].includes(status)) return res.status(400).json({ error: 'Bad status' });
    await db.execute('UPDATE tasks SET status = COALESCE(?, status), title = COALESCE(?, title) WHERE id = ? AND board_id = ?',
      [status ?? null, title?.trim() || null, req.params.id, req.params.board]);
    changed(req, 'updated a task');
    res.json({ ok: true });
  }));
  app.delete('/api/boards/:board/tasks/:id', required, guard, wrap(async (req, res) => {
    await db.execute('DELETE FROM tasks WHERE id = ? AND board_id = ?', [req.params.id, req.params.board]);
    changed(req, 'deleted a task');
    res.json({ ok: true });
  }));

  io.use((socket, next) => {
    socket.user = sessions.get(socket.handshake.auth.token);
    next(socket.user ? undefined : new Error('Please log in'));
  });
  io.on('connection', (socket) => {
    socket.on('join', async (id) => {
      try {
        if (!(await isMember(Number(id) || 0, socket.user.id))) return;
        for (const room of socket.rooms) if (room !== socket.id) socket.leave(room);
        socket.join(`board:${Number(id)}`);
      } catch (err) { console.error(err); }
    });
  });

  app.use((err, req, res, next) => { console.error(err); res.status(500).json({ error: 'Server error' }); });
  server.listen(3000, () => console.log('Open http://localhost:3000'));
})().catch((err) => { console.error(err); process.exit(1); });
