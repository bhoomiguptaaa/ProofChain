'use strict';

const { z } = require('zod');

/**
 * Email as used for storage and lookup: trimmed, lowercased, then validated.
 * Both schemas use it so registration and login normalise identically.
 */
const email = z
  .string({ message: 'Email is required' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ message: 'Enter a valid email address' }));

const password = z
  .string({ message: 'Password is required' })
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters');

/**
 * Registration input. Unknown keys are stripped by Zod's default object mode,
 * so a body containing `role: "admin"` yields a payload without `role`; the
 * model default (`user`) is the only way a role is assigned.
 */
const registerSchema = z.object({
  name: z
    .string({ message: 'Name is required' })
    .trim()
    .min(2, 'Name must be at least 2 characters')
    .max(100, 'Name must be at most 100 characters'),
  email,
  password,
});

/**
 * Login input. The password is only checked for presence and length: strength
 * rules belong to registration, and a mismatch must not leak which rule failed.
 */
const loginSchema = z.object({
  email,
  password: z
    .string({ message: 'Password is required' })
    .min(1, 'Password is required')
    .max(128, 'Password must be at most 128 characters'),
});

module.exports = { registerSchema, loginSchema };
