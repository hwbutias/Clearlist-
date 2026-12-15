'use strict';
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const db = require('./db');
const { loadUser } = require('./auth');
const { router } = require('./routes');

function createApp() {
  const app = express();
  const production = process.env.NODE_ENV === 'production';

  app.disable('x-powered-by');
  // Render (and most PaaS hosts) terminate TLS at a proxy in front of the app.
  app.set('trust proxy', 1);

  if (production) {
    app.use((req, res, next) => {
      if (req.secure || req.path === '/healthz') return next();
      res.redirect(308, `https://${req.headers.host}${req.originalUrl}`);
    });
  }

  app.use(helmet({
    contentSecurityPolicy: {
      directives: { 'default-src': ["'self'"], 'img-src': ["'self'", 'data:'] },
    },
    hsts: production,
  }));

  app.get('/healthz', async (_req, res) => {
    await db.query('SELECT 1');
    res.json({ ok: true });
  });

  // ----- API -----
  const api = express.Router();
  api.use(express.json({ limit: '20kb' }));

  // CSRF defence: state-changing requests must be JSON (which a cross-site form
  // cannot send without a CORS preflight) and, if the browser says where they
  // come from, must come from this site.
  api.use((req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
    const origin = req.headers.origin;
    if (origin) {
      let host;
      try { host = new URL(origin).host; } catch { host = null; }
      if (host !== req.headers.host) return res.status(403).json({ error: 'Cross-site request blocked.' });
    }
    // Bodyless requests (logout, deletes) are fine; any body must be JSON.
    const hasBody = req.headers['transfer-encoding'] !== undefined || Number(req.headers['content-length']) > 0;
    if (hasBody && !req.is('application/json')) {
      return res.status(415).json({ error: 'Requests must be sent as JSON.' });
    }
    next();
  });
  api.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  api.use(loadUser);
  api.use(router);
  api.use((_req, res) => res.status(404).json({ error: 'Not found.' }));
  app.use('/api', api);

  // ----- Front end (single page app) -----
  const pub = path.join(__dirname, '..', 'public');
  app.use(express.static(pub, { index: 'index.html', maxAge: production ? '1h' : 0 }));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(pub, 'index.html')));

  // ----- Errors -----
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' });
    if (err.status && err.status < 500) {
      return res.status(err.status).json({ error: err.message, field: err.field });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on our side. Please try again.' });
  });

  return app;
}

module.exports = { createApp };
