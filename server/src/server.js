'use strict';

const { loadEnv } = require('./config/env');
const { connectDb, disconnectDb } = require('./config/db');
const { createApp } = require('./app');

async function start() {
  let config;

  try {
    config = loadEnv();
  } catch (err) {
    console.error(`[startup] Invalid configuration, refusing to start.\n${err.message}`);
    process.exit(1);
  }

  try {
    await connectDb(config.MONGO_URI);
  } catch (err) {
    console.error(`[startup] Database connection failed: ${err.message}`);
    process.exit(1);
  }

  const app = createApp(config);
  const server = app.listen(config.PORT, () => {
    console.log(`[startup] ProofChain API listening on port ${config.PORT} (${config.NODE_ENV})`);
  });

  let shuttingDown = false;

  async function shutdown(signal) {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;

    console.log(`[shutdown] ${signal} received, closing server`);

    server.close(async () => {
      try {
        await disconnectDb();
        console.log('[shutdown] HTTP server and database connection closed');
        process.exit(0);
      } catch (err) {
        console.error(`[shutdown] Failed to close the database connection: ${err.message}`);
        process.exit(1);
      }
    });
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return server;
}

if (require.main === module) {
  start();
}

module.exports = { start };
