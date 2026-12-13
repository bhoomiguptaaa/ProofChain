'use strict';

const bcrypt = require('bcryptjs');

const User = require('../models/User');
const { AppError } = require('../middleware/errorHandler');

const SALT_ROUNDS = 12;
const DUPLICATE_KEY_ERROR = 11000;

/** Registration and login must normalise identically, so keep it in one place. */
function normalizeEmail(email) {
  return String(email).trim().toLowerCase();
}

/** Returns the model document as a plain object without passwordHash or __v. */
function toSafeUser(user) {
  return user.toJSON();
}

/**
 * Creates a user account. The role is always 'procurement': self-registration
 * can never choose its role, and never produces an administrator.
 *
 * @param {{ name: string, email: string, password: string }} input
 * @returns {Promise<object>} safe user
 */
async function registerUser({ name, email, password }) {
  const normalizedEmail = normalizeEmail(email);
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);

  try {
    const user = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      passwordHash,
      role: 'procurement',
    });

    return toSafeUser(user);
  } catch (err) {
    if (err && err.code === DUPLICATE_KEY_ERROR) {
      throw new AppError('An account with this email already exists', 409, {
        code: 'EMAIL_EXISTS',
      });
    }

    throw err;
  }
}

/**
 * Verifies credentials and records the login. Unknown email and wrong password
 * produce the same error so accounts cannot be enumerated.
 *
 * @param {{ email: string, password: string }} input
 * @returns {Promise<object>} safe user
 */
async function loginUser({ email, password }) {
  const normalizedEmail = normalizeEmail(email);

  const user = await User.findOne({ email: normalizedEmail }).select('+passwordHash');

  if (!user) {
    throw new AppError('Invalid email or password', 401, {
      code: 'INVALID_CREDENTIALS',
    });
  }

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);

  if (!passwordMatches) {
    throw new AppError('Invalid email or password', 401, {
      code: 'INVALID_CREDENTIALS',
    });
  }

  user.lastLoginAt = new Date();
  await user.save();

  return toSafeUser(user);
}

/**
 * Loads a user by id for the /me endpoint and ownership checks.
 *
 * @param {string} userId
 * @returns {Promise<object>} safe user
 */
async function getUserById(userId) {
  let user;

  try {
    user = await User.findById(userId);
  } catch (err) {
    // Invalid ObjectId strings are treated as "not found", never as a 500.
    if (err && err.name === 'CastError') {
      user = null;
    } else {
      throw err;
    }
  }

  if (!user) {
    throw new AppError('User not found', 404, { code: 'USER_NOT_FOUND' });
  }

  return toSafeUser(user);
}

module.exports = { registerUser, loginUser, getUserById };
