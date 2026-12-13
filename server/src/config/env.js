'use strict';

const path = require('path');
const { z } = require('zod');

const NODE_ENVS = ['development', 'test', 'production'];

/**
 * Absolute http(s) URL, parsed rather than pattern-matched, so malformed
 * origins (missing scheme, "javascript:", a bare host) are rejected.
 */
const httpOrigin = z
  .string({ message: 'is required' })
  .trim()
  .refine(
    (value) => {
      try {
        const url = new URL(value);
        return (
          (url.protocol === 'http:' || url.protocol === 'https:') &&
          url.hostname.length > 0
        );
      } catch {
        return false;
      }
    },
    { message: 'must be an absolute http:// or https:// URL, e.g. https://example.com' }
  );

/** Accepts "true"/"false" (or a real boolean) and normalises to a boolean. */
const booleanish = z
  .union([z.boolean(), z.enum(['true', 'false'])])
  .transform((value) => value === true || value === 'true');

const envSchema = z.object({
  NODE_ENV: z.enum(NODE_ENVS).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8000),
  MONGO_URI: z.string({ message: 'is required' }).trim().min(1, 'is required'),
  JWT_SECRET: z
    .string({ message: 'is required' })
    .min(32, 'must be at least 32 characters'),
  /**
   * Key for the HMAC that signs a shipment's chain head (see #5). Optional:
   * when absent it falls back to JWT_SECRET, so an existing deployment keeps
   * working while still getting signed heads.
   */
  HMAC_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
  CLIENT_ORIGIN: httpOrigin,
  COOKIE_SECURE: booleanish.optional(),
});

/**
 * Turns Zod issues into a readable, key-by-key list.
 * @param {import('zod').core.$ZodIssue[]} issues
 * @returns {string}
 */
function describeIssues(issues) {
  const lines = issues.map((issue) => {
    const key = issue.path.join('.') || '(root)';
    const message = /received undefined/.test(issue.message)
      ? 'is required'
      : issue.message;
    return `  - ${key}: ${message}`;
  });

  return [
    `Invalid environment configuration (${issues.length} problem${
      issues.length === 1 ? '' : 's'
    }):`,
    ...lines,
  ].join('\n');
}

/**
 * Validates a plain object of environment values. Pure: it never reads or
 * mutates process.env, so tests can call it with any fixture.
 *
 * @param {Record<string, unknown>} [rawEnv]
 * @returns {{
 *   NODE_ENV: 'development' | 'test' | 'production',
 *   PORT: number,
 *   MONGO_URI: string,
 *   JWT_SECRET: string,
 *   CLIENT_ORIGIN: string,
 *   COOKIE_SECURE: boolean
 * }}
 * @throws {Error} when any value is missing or invalid
 */
function parseEnv(rawEnv = process.env) {
  if (rawEnv === null || typeof rawEnv !== 'object') {
    throw new Error('Invalid environment configuration: expected an object of values');
  }

  const result = envSchema.safeParse(rawEnv);

  if (!result.success) {
    throw new Error(describeIssues(result.error.issues));
  }

  const parsed = result.data;

  return Object.freeze({
    ...parsed,
    // The chain-head HMAC falls back to the session secret so the feature is on
    // by default; operators can rotate it independently via HMAC_SECRET.
    HMAC_SECRET: parsed.HMAC_SECRET ?? parsed.JWT_SECRET,
    // Explicit COOKIE_SECURE always wins; otherwise it follows NODE_ENV.
    COOKIE_SECURE: parsed.COOKIE_SECURE ?? parsed.NODE_ENV === 'production',
  });
}

/**
 * Loads server/.env (if present) into process.env and validates it.
 * Call this from server startup only; importing this module never validates
 * anything, so unit tests that use parseEnv() are unaffected.
 *
 * @param {{ path?: string }} [options] override the .env file location
 * @returns {ReturnType<typeof parseEnv>}
 * @throws {Error} when the resulting configuration is invalid
 */
function loadEnv(options = {}) {
  const envPath = options.path || path.resolve(__dirname, '..', '..', '.env');

  require('dotenv').config({ path: envPath });

  return parseEnv(process.env);
}

module.exports = { parseEnv, loadEnv };
