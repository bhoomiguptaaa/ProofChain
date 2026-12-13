'use strict';

const mongoose = require('mongoose');

const ROLES = ['procurement', 'warehouse', 'supplier', 'admin'];

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: 2,
      maxlength: 100,
    },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
    /**
     * Self-registration always produces `procurement`; the other roles are
     * assigned by an administrator. `admin` is only ever created by the seed
     * script.
     */
    role: {
      type: String,
      enum: ROLES,
      default: 'procurement',
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

// Defense in depth: select: false already excludes passwordHash from queries,
// but a serialised user must never carry the hash regardless of how it was read.
userSchema.set('toJSON', {
  transform(doc, ret) {
    delete ret.passwordHash;
    delete ret.__v;
    return ret;
  },
});

const User = mongoose.models.User || mongoose.model('User', userSchema);

module.exports = User;
module.exports.ROLES = ROLES;
