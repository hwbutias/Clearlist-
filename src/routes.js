'use strict';
const express = require('express');
const { rateLimit } = require('express-rate-limit');
const db = require('./db');
const auth = require('./auth');
const { HttpError, EMAIL_RE, str, requireText, parseId, parseDueDate } = require('./validate');

const router = express.Router();

// ---------- Authentication ----------

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: process.env.NODE_ENV === 'test' ? 1000 : 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please wait a few minutes and try again.' },
});

function readCredentials(body) {
  const email = str(body?.email).toLowerCase();
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!email && !password) throw new HttpError(400, 'Please enter your email and password.', 'email');
  if (!email) throw new HttpError(400, 'Please enter your email.', 'email');
  if (!password) throw new HttpError(400, 'Please enter your password.', 'password');
  return { email, password };
}

router.post('/auth/signup', authLimiter, async (req, res) => {
  const { email, password } = readCredentials(req.body);
  if (!EMAIL_RE.test(email) || email.length > 254) {
    throw new HttpError(400, 'Please enter a valid email address.', 'email');
  }
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.', 'password');
  if (password.length > 72) throw new HttpError(400, 'Password must be 72 characters or fewer.', 'password');

  const hash = await auth.hashPassword(password);
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash) VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING RETURNING id, email`,
    [email, hash],
  );
  if (!rows[0]) throw new HttpError(409, 'An account with this email already exists. Try logging in.', 'email');

  await auth.createSession(res, rows[0].id);
  res.status(201).json({ user: rows[0] });
});

router.post('/auth/login', authLimiter, async (req, res) => {
  const { email, password } = readCredentials(req.body);
  const { rows } = await db.query('SELECT id, email, password_hash FROM users WHERE email = $1', [email]);
  const user = rows[0];
  const ok = await auth.checkPassword(password, user ? user.password_hash : auth.DUMMY_HASH);
  if (!user || !ok) throw new HttpError(401, 'Incorrect email or password.');

  await auth.createSession(res, user.id);
  res.json({ user: { id: user.id, email: user.email } });
});

router.post('/auth/logout', async (req, res) => {
  await auth.destroySession(req, res);
  res.status(204).end();
});

// Returns { user: null } (not an error) when signed out, so the app can check quietly.
router.get('/auth/me', (req, res) => {
  res.json({ user: req.user || null });
});

// ---------- Everything below requires a logged-in user ----------

router.use(auth.requireUser);

// Every query below is scoped by user_id, so one user can never read or change
// another user's lists or items. A resource owned by someone else gives a 404,
// exactly as if it did not exist.

const LIST_COLUMNS = `
  l.id, l.name, l.created_at,
  (SELECT count(*)::int FROM items i WHERE i.list_id = l.id AND NOT i.done) AS open_count,
  (SELECT count(*)::int FROM items i WHERE i.list_id = l.id) AS total_count`;

async function getOwnedList(userId, listId) {
  const { rows } = await db.query(
    `SELECT ${LIST_COLUMNS} FROM lists l WHERE l.id = $1 AND l.user_id = $2`, [listId, userId],
  );
  if (!rows[0]) throw new HttpError(404, 'List not found.');
  return rows[0];
}

router.get('/lists', async (req, res) => {
  const { rows } = await db.query(
    `SELECT ${LIST_COLUMNS} FROM lists l WHERE l.user_id = $1 ORDER BY l.created_at, l.id`, [req.user.id],
  );
  res.json({ lists: rows });
});

router.post('/lists', async (req, res) => {
  const name = requireText(req.body?.name, 'name', 'List name', 100);
  const { rows } = await db.query(
    'INSERT INTO lists (user_id, name) VALUES ($1, $2) RETURNING id', [req.user.id, name],
  );
  res.status(201).json({ list: await getOwnedList(req.user.id, rows[0].id) });
});

router.get('/lists/:id', async (req, res) => {
  const list = await getOwnedList(req.user.id, parseId(req.params.id));
  const { rows } = await db.query(
    `SELECT id, text, done, due_date, created_at, updated_at FROM items
      WHERE list_id = $1 ORDER BY done, created_at, id`, [list.id],
  );
  res.json({ list, items: rows });
});

router.patch('/lists/:id', async (req, res) => {
  const name = requireText(req.body?.name, 'name', 'List name', 100);
  const { rowCount } = await db.query(
    'UPDATE lists SET name = $1 WHERE id = $2 AND user_id = $3', [name, parseId(req.params.id), req.user.id],
  );
  if (!rowCount) throw new HttpError(404, 'List not found.');
  res.json({ list: await getOwnedList(req.user.id, parseId(req.params.id)) });
});

router.delete('/lists/:id', async (req, res) => {
  const { rowCount } = await db.query(
    'DELETE FROM lists WHERE id = $1 AND user_id = $2', [parseId(req.params.id), req.user.id],
  );
  if (!rowCount) throw new HttpError(404, 'List not found.');
  res.status(204).end();
});

// Clear completed items from a list.
router.delete('/lists/:id/items/done', async (req, res) => {
  const list = await getOwnedList(req.user.id, parseId(req.params.id));
  const { rowCount } = await db.query('DELETE FROM items WHERE list_id = $1 AND done', [list.id]);
  res.json({ deleted: rowCount, list: await getOwnedList(req.user.id, list.id) });
});

router.post('/lists/:id/items', async (req, res) => {
  const list = await getOwnedList(req.user.id, parseId(req.params.id));
  const text = requireText(req.body?.text, 'text', 'Item text', 500);
  const due = parseDueDate(req.body?.due_date) ?? null;
  const { rows } = await db.query(
    `INSERT INTO items (list_id, text, due_date) VALUES ($1, $2, $3)
     RETURNING id, text, done, due_date, created_at, updated_at`, [list.id, text, due],
  );
  res.status(201).json({ item: rows[0] });
});

router.patch('/items/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const body = req.body ?? {};
  const sets = [];
  const params = [];

  if (body.text !== undefined) {
    params.push(requireText(body.text, 'text', 'Item text', 500));
    sets.push(`text = $${params.length}`);
  }
  if (body.done !== undefined) {
    if (typeof body.done !== 'boolean') throw new HttpError(400, '"done" must be true or false.', 'done');
    params.push(body.done);
    sets.push(`done = $${params.length}`);
  }
  const due = parseDueDate(body.due_date);
  if (due !== undefined) {
    params.push(due);
    sets.push(`due_date = $${params.length}`);
  }
  if (!sets.length) throw new HttpError(400, 'Nothing to update.');

  params.push(id, req.user.id);
  const { rows } = await db.query(
    `UPDATE items i SET ${sets.join(', ')}, updated_at = now()
       FROM lists l
      WHERE i.id = $${params.length - 1} AND i.list_id = l.id AND l.user_id = $${params.length}
      RETURNING i.id, i.text, i.done, i.due_date, i.created_at, i.updated_at`,
    params,
  );
  if (!rows[0]) throw new HttpError(404, 'Item not found.');
  res.json({ item: rows[0] });
});

router.delete('/items/:id', async (req, res) => {
  const { rowCount } = await db.query(
    `DELETE FROM items i USING lists l
      WHERE i.id = $1 AND i.list_id = l.id AND l.user_id = $2`, [parseId(req.params.id), req.user.id],
  );
  if (!rowCount) throw new HttpError(404, 'Item not found.');
  res.status(204).end();
});

module.exports = { router, HttpError };
