'use strict';
const { createApp } = require('./app');
const { migrate } = require('./migrate');
const { pool } = require('./db');

const port = Number(process.env.PORT) || 3000;

async function main() {
  await migrate();
  // Housekeeping: drop expired sessions on boot and then every 6 hours.
  const prune = () => pool.query('DELETE FROM sessions WHERE expires_at < now()').catch(console.error);
  prune();
  setInterval(prune, 6 * 60 * 60 * 1000).unref();

  const server = createApp().listen(port, () => console.log(`Clearlist listening on http://localhost:${port}`));
  const shutdown = () => server.close(() => pool.end().then(() => process.exit(0)));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((err) => {
  console.error('Failed to start:', err);
  process.exit(1);
});
