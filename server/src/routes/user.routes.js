'use strict';

const express = require('express');

const User = require('../models/User');
const { ROLES } = require('../models/User');
const { requireAuth, requireRole } = require('../middleware/auth');
const { AppError } = require('../middleware/errorHandler');

const DEFAULT_LIMIT = 200;

/**
 * Minimal, role-filtered directory used to populate the procurement UI's
 * supplier picker. Only id, name, email and role are ever projected, so a
 * password hash cannot leak even if the model's `toJSON` changes.
 */
async function listUsers(req, res, next) {
  try {
    const { role } = req.query;
    const filter = {};

    if (role !== undefined) {
      const value = String(role).trim().toLowerCase();

      if (!ROLES.includes(value)) {
        throw new AppError(`role must be one of ${ROLES.join(', ')}`, 400, {
          code: 'INVALID_ROLE',
        });
      }

      filter.role = value;
    }

    const users = await User.find(filter)
      .select('name email role')
      .sort({ name: 1 })
      .limit(DEFAULT_LIMIT)
      .lean();

    return res.status(200).json({
      users: users.map((user) => ({
        id: String(user._id),
        name: user.name,
        email: user.email,
        role: user.role,
      })),
    });
  } catch (err) {
    return next(err);
  }
}

/**
 * Mounted at /api/users. Procurement needs the supplier list to raise a PO;
 * admins need every role. Everyone else is refused outright.
 *
 * @param {{ JWT_SECRET: string }} config
 * @returns {import('express').Router}
 */
function createUserRouter(config) {
  const router = express.Router();

  router.get('/', requireAuth(config), requireRole('procurement', 'admin'), listUsers);

  return router;
}

module.exports = { createUserRouter };
