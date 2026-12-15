'use strict';
// Integration tests against a real PostgreSQL database.
// Uses TEST_DATABASE_URL (or DATABASE_URL) and wipes its tables first — never point it at production.
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
  || 'postgres://clearlist:clearlist@localhost:5432/clearlist_test';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');
const { migrate } = require('../src/migrate');
const { pool } = require('../src/db');

const app = createApp();

async function signup(email, password = 'correct horse') {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/signup').send({ email, password });
  assert.equal(res.status, 201, res.text);
  return agent;
}

before(async () => {
  await migrate();
  await pool.query('TRUNCATE users, sessions, lists, items RESTART IDENTITY CASCADE');
});
after(() => pool.end());

test('signup validates input and rejects duplicates', async () => {
  let res = await request(app).post('/api/auth/signup').send({ email: '', password: '' });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /email and password/);

  res = await request(app).post('/api/auth/signup').send({ email: 'not-an-email', password: 'longenough' });
  assert.equal(res.status, 400);

  res = await request(app).post('/api/auth/signup').send({ email: 'a@example.com', password: 'short' });
  assert.equal(res.status, 400);
  assert.equal(res.body.field, 'password');

  await signup('dupe@example.com');
  res = await request(app).post('/api/auth/signup').send({ email: 'DUPE@example.com', password: 'whatever123' });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /already exists/);
});

test('passwords are stored hashed, never in plain text', async () => {
  await signup('hash@example.com', 'my secret password');
  const { rows } = await pool.query("SELECT password_hash FROM users WHERE email = 'hash@example.com'");
  assert.notEqual(rows[0].password_hash, 'my secret password');
  assert.match(rows[0].password_hash, /^\$2[aby]\$/);
});

test('login, session persistence and logout', async () => {
  await signup('login@example.com', 'password123');

  let res = await request(app).post('/api/auth/login').send({ email: 'login@example.com', password: 'wrong-pass' });
  assert.equal(res.status, 401);
  assert.equal(res.body.error, 'Incorrect email or password.');

  res = await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'password123' });
  assert.equal(res.status, 401);

  res = await request(app).post('/api/auth/login').send({ email: 'login@example.com' });
  assert.equal(res.status, 400);

  const agent = request.agent(app);
  res = await agent.post('/api/auth/login').send({ email: ' Login@Example.com ', password: 'password123' });
  assert.equal(res.status, 200);
  assert.match(res.headers['set-cookie'][0], /HttpOnly/);

  res = await agent.get('/api/auth/me');
  assert.equal(res.status, 200);
  assert.equal(res.body.user.email, 'login@example.com');

  res = await agent.post('/api/auth/logout');
  assert.equal(res.status, 204);
  res = await agent.get('/api/auth/me');
  assert.equal(res.body.user, null);
  res = await agent.get('/api/lists');
  assert.equal(res.status, 401);
});

test('signed-out visitors cannot reach list data', async () => {
  for (const [method, url] of [['get', '/api/lists'], ['get', '/api/lists/1'], ['post', '/api/lists'], ['patch', '/api/items/1'], ['delete', '/api/items/1']]) {
    const res = await request(app)[method](url).send({});
    assert.equal(res.status, 401, `${method} ${url}`);
  }
});

test('full list and item lifecycle with open counts', async () => {
  const agent = await signup('owner@example.com');

  let res = await agent.post('/api/lists').send({ name: '   ' });
  assert.equal(res.status, 400);

  res = await agent.post('/api/lists').send({ name: 'Groceries' });
  assert.equal(res.status, 201);
  const listId = res.body.list.id;
  assert.equal(res.body.list.open_count, 0);

  res = await agent.patch(`/api/lists/${listId}`).send({ name: 'Weekly groceries' });
  assert.equal(res.status, 200);
  assert.equal(res.body.list.name, 'Weekly groceries');

  const milk = (await agent.post(`/api/lists/${listId}/items`).send({ text: 'Milk' })).body.item;
  const eggs = (await agent.post(`/api/lists/${listId}/items`).send({ text: 'Eggs', due_date: '2026-01-02' })).body.item;
  assert.equal(eggs.due_date, '2026-01-02');
  assert.equal((await agent.post(`/api/lists/${listId}/items`).send({ text: '' })).status, 400);
  assert.equal((await agent.post(`/api/lists/${listId}/items`).send({ text: 'x', due_date: '2026-02-30' })).status, 400);

  res = await agent.patch(`/api/items/${milk.id}`).send({ text: 'Oat milk' });
  assert.equal(res.body.item.text, 'Oat milk');

  res = await agent.patch(`/api/items/${milk.id}`).send({ done: true });
  assert.equal(res.body.item.done, true);

  res = await agent.get('/api/lists');
  assert.equal(res.body.lists[0].open_count, 1);
  assert.equal(res.body.lists[0].total_count, 2);

  // Done items sort to the bottom.
  res = await agent.get(`/api/lists/${listId}`);
  assert.deepEqual(res.body.items.map((i) => i.text), ['Eggs', 'Oat milk']);

  res = await agent.patch(`/api/items/${milk.id}`).send({ done: false });
  assert.equal(res.body.item.done, false);
  assert.equal((await agent.patch(`/api/items/${milk.id}`).send({ done: 'yes' })).status, 400);

  await agent.patch(`/api/items/${eggs.id}`).send({ done: true });
  res = await agent.delete(`/api/lists/${listId}/items/done`);
  assert.equal(res.body.deleted, 1);
  assert.equal(res.body.list.total_count, 1);

  assert.equal((await agent.delete(`/api/items/${milk.id}`)).status, 204);
  assert.equal((await agent.delete(`/api/lists/${listId}`)).status, 204);
  assert.equal((await agent.get(`/api/lists/${listId}`)).status, 404);
});

test('a second browser session sees the same data', async () => {
  const first = await signup('sync@example.com', 'syncpass123');
  const { list } = (await first.post('/api/lists').send({ name: 'Shared across devices' })).body;
  await first.post(`/api/lists/${list.id}/items`).send({ text: 'Visible everywhere' });

  const second = request.agent(app);
  await second.post('/api/auth/login').send({ email: 'sync@example.com', password: 'syncpass123' });
  const res = await second.get(`/api/lists/${list.id}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.items[0].text, 'Visible everywhere');
});

test("one user can never read or change another user's data", async () => {
  const alice = await signup('alice@example.com');
  const mallory = await signup('mallory@example.com');

  const { list } = (await alice.post('/api/lists').send({ name: 'Private' })).body;
  const { item } = (await alice.post(`/api/lists/${list.id}/items`).send({ text: 'Secret' })).body;

  assert.deepEqual((await mallory.get('/api/lists')).body.lists, []);
  assert.equal((await mallory.get(`/api/lists/${list.id}`)).status, 404);
  assert.equal((await mallory.patch(`/api/lists/${list.id}`).send({ name: 'pwned' })).status, 404);
  assert.equal((await mallory.delete(`/api/lists/${list.id}`)).status, 404);
  assert.equal((await mallory.post(`/api/lists/${list.id}/items`).send({ text: 'inject' })).status, 404);
  assert.equal((await mallory.delete(`/api/lists/${list.id}/items/done`)).status, 404);
  assert.equal((await mallory.patch(`/api/items/${item.id}`).send({ text: 'pwned', done: true })).status, 404);
  assert.equal((await mallory.delete(`/api/items/${item.id}`)).status, 404);

  const res = await alice.get(`/api/lists/${list.id}`);
  assert.equal(res.body.list.name, 'Private');
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.items[0].text, 'Secret');
  assert.equal(res.body.items[0].done, false);
});

test('cross-site and non-JSON writes are rejected', async () => {
  const agent = await signup('csrf@example.com');
  let res = await agent.post('/api/lists').set('Origin', 'https://evil.example').send({ name: 'x' });
  assert.equal(res.status, 403);
  res = await agent.post('/api/lists').type('form').send('name=x');
  assert.equal(res.status, 415);
});

test('non-numeric ids return 404 and the SPA is served for app routes', async () => {
  const agent = await signup('ids@example.com');
  assert.equal((await agent.get('/api/lists/abc')).status, 404);
  const res = await request(app).get('/some/page');
  assert.equal(res.status, 200);
  assert.match(res.text, /<title>Clearlist<\/title>/);
});
