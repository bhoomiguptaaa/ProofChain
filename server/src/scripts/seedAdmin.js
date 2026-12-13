'use strict';

const bcrypt = require('bcryptjs');

const User = require('../models/User');

const SALT_ROUNDS = 12;
const MIN_PASSWORD_LENGTH = 8;

function normalizeEmail(email) {
  return String(email).trim().toLowerCase();
}

function assertValidInput({ name, email, password }) {
  const problems = [];

  if (!name || typeof name !== 'string' || name.trim() === '') {
    problems.push('name is required');
  }
  if (!email || typeof email !== 'string' || email.trim() === '') {
    problems.push('email is required');
  }
  if (!password || typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    problems.push(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }

  if (problems.length > 0) {
    throw new Error(`Invalid admin seed input: ${problems.join(', ')}`);
  }
}

/**
 * Creates an administrator account, or leaves an existing one untouched.
 * It never promotes an existing normal user: silently escalating an account
 * would be a privilege-escalation path, so that case throws.
 *
 * @param {{ name: string, email: string, password: string }} input
 * @returns {Promise<{ created: boolean, user: object }>}
 */
async function seedAdmin({ name, email, password }) {
  assertValidInput({ name, email, password });

  const normalizedEmail = normalizeEmail(email);
  const existing = await User.findOne({ email: normalizedEmail });

  if (existing) {
    if (existing.role === 'admin') {
      return { created: false, user: existing.toJSON() };
    }

    throw new Error(
      `Refusing to promote existing non-admin user ${normalizedEmail} to admin`
    );
  }

  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  const user = await User.create({
    name: String(name).trim(),
    email: normalizedEmail,
    passwordHash,
    role: 'admin',
  });

  return { created: true, user: user.toJSON() };
}

/** CLI entrypoint: reads ADMIN_* from the environment, never prints the password. */
async function main() {
  // Imported lazily so importing seedAdmin (for tests) never touches dotenv.
  const { loadEnv } = require('../config/env');
  const { connectDb, disconnectDb } = require('../config/db');

  let config;

  try {
    config = loadEnv();
  } catch (err) {
    console.error(`[seed] Invalid configuration, refusing to run.\n${err.message}`);
    process.exitCode = 1;
    return;
  }

  try {
    await connectDb(config.MONGO_URI);

    const result = await seedAdmin({
      name: process.env.ADMIN_NAME,
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD,
    });

    if (result.created) {
      console.log(`[seed] Administrator created: ${result.user.email}`);
    } else {
      console.log(`[seed] Administrator already exists, nothing to do: ${result.user.email}`);
    }
  } catch (err) {
    console.error(`[seed] Failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    try {
      await disconnectDb();
    } catch (err) {
      console.error(`[seed] Failed to close the database connection: ${err.message}`);
      process.exitCode = 1;
    }
  }
}

if (require.main === module) {
  main();
}

module.exports = { seedAdmin };
