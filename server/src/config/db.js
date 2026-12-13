'use strict';

const mongoose = require('mongoose');

/**
 * Opens the MongoDB connection. Rejects on failure so startup can fail fast.
 * No legacy options (useNewUrlParser, useUnifiedTopology, useCreateIndex) are
 * passed: Mongoose 9 rejects them.
 *
 * @param {string} mongoUri validated connection string
 * @returns {Promise<import('mongoose').Mongoose>}
 */
async function connectDb(mongoUri) {
  if (typeof mongoUri !== 'string' || mongoUri.trim() === '') {
    throw new Error('connectDb requires a non-empty MongoDB connection string');
  }

  mongoose.set('strictQuery', true);

  await mongoose.connect(mongoUri.trim(), {
    serverSelectionTimeoutMS: 10000,
  });

  return mongoose;
}

/**
 * Closes the MongoDB connection if one is open. Safe to call when already
 * disconnected, so shutdown handlers can run unconditionally.
 *
 * @returns {Promise<void>}
 */
async function disconnectDb() {
  if (mongoose.connection.readyState === 0) {
    return;
  }

  await mongoose.disconnect();
}

module.exports = { connectDb, disconnectDb };
