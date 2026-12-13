'use strict';

const { parseEnv } = require('../../src/config/env');

const VALID = {
  NODE_ENV: 'development',
  PORT: '8000',
  MONGO_URI: 'mongodb://127.0.0.1:27017/proofchain_dev',
  JWT_SECRET: 'a'.repeat(32),
  CLIENT_ORIGIN: 'http://localhost:5173',
};

/** Builds a raw env object from VALID with overrides (or deletions). */
function env(overrides = {}) {
  const merged = { ...VALID, ...overrides };
  for (const key of Object.keys(merged)) {
    if (merged[key] === undefined) {
      delete merged[key];
    }
  }
  return merged;
}

describe('parseEnv', () => {
  describe('valid input', () => {
    it('returns the parsed configuration', () => {
      const config = parseEnv(env());

      expect(config).toMatchObject({
        NODE_ENV: 'development',
        PORT: 8000,
        MONGO_URI: VALID.MONGO_URI,
        JWT_SECRET: VALID.JWT_SECRET,
        CLIENT_ORIGIN: VALID.CLIENT_ORIGIN,
        COOKIE_SECURE: false,
      });
    });

    it('coerces PORT from a string to a number', () => {
      expect(parseEnv(env({ PORT: '5123' })).PORT).toBe(5123);
    });

    it('returns a frozen object', () => {
      expect(Object.isFrozen(parseEnv(env()))).toBe(true);
    });

    it('does not mutate the object it is given', () => {
      const raw = env();
      const snapshot = { ...raw };

      parseEnv(raw);

      expect(raw).toEqual(snapshot);
    });
  });

  describe('defaults', () => {
    it('defaults NODE_ENV to development and PORT to 8000', () => {
      const config = parseEnv(env({ NODE_ENV: undefined, PORT: undefined }));

      expect(config.NODE_ENV).toBe('development');
      expect(config.PORT).toBe(8000);
    });

    it('defaults COOKIE_SECURE to false outside production', () => {
      expect(parseEnv(env({ NODE_ENV: 'development' })).COOKIE_SECURE).toBe(false);
      expect(parseEnv(env({ NODE_ENV: 'test' })).COOKIE_SECURE).toBe(false);
    });

    it('defaults COOKIE_SECURE to true in production', () => {
      expect(parseEnv(env({ NODE_ENV: 'production' })).COOKIE_SECURE).toBe(true);
    });
  });

  describe('explicit COOKIE_SECURE', () => {
    it('honours an explicit false in production', () => {
      expect(
        parseEnv(env({ NODE_ENV: 'production', COOKIE_SECURE: 'false' })).COOKIE_SECURE
      ).toBe(false);
    });

    it('honours an explicit true outside production', () => {
      expect(parseEnv(env({ COOKIE_SECURE: 'true' })).COOKIE_SECURE).toBe(true);
    });
  });

  describe('invalid input', () => {
    it('lists every missing required key', () => {
      expect(() =>
        parseEnv({ NODE_ENV: 'development' })
      ).toThrow(/MONGO_URI[\s\S]*JWT_SECRET[\s\S]*CLIENT_ORIGIN/);
    });

    it.each(['70000', '0', '-1', 'not-a-port'])('rejects PORT=%s', (port) => {
      expect(() => parseEnv(env({ PORT: port }))).toThrow(/PORT/);
    });

    it.each([
      ['SecretKey', 'the legacy value'],
      ['too-short', 'a short value'],
      ['a'.repeat(31), '31 characters'],
    ])('rejects JWT_SECRET %s (%s)', (secret) => {
      expect(() => parseEnv(env({ JWT_SECRET: secret }))).toThrow(
        /JWT_SECRET.*at least 32/
      );
    });

    it.each([
      'localhost:5173',
      'ftp://example.com',
      'javascript:alert(1)',
      'not a url',
    ])('rejects CLIENT_ORIGIN=%s', (origin) => {
      expect(() => parseEnv(env({ CLIENT_ORIGIN: origin }))).toThrow(/CLIENT_ORIGIN/);
    });

    it('rejects an unknown NODE_ENV', () => {
      expect(() => parseEnv(env({ NODE_ENV: 'staging' }))).toThrow(/NODE_ENV/);
    });

    it('names the offending key in the error message', () => {
      expect(() => parseEnv(env({ PORT: '99999' }))).toThrow(
        /Invalid environment configuration[\s\S]*PORT/
      );
    });
  });
});
