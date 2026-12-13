'use strict';

const express = require('express');
const request = require('supertest');

const { createApp } = require('../../src/app');
const {
  AppError,
  notFoundHandler,
  errorHandler,
} = require('../../src/middleware/errorHandler');

const CLIENT_ORIGIN = 'http://localhost:5173';
const testConfig = {
  NODE_ENV: 'test',
  PORT: 8000,
  MONGO_URI: 'mongodb://127.0.0.1:27017/proofchain_test',
  JWT_SECRET: 'a'.repeat(32),
  CLIENT_ORIGIN,
  COOKIE_SECURE: false,
};

/**
 * Small app that throws on purpose, so the shared error handler can be
 * exercised without adding routes to the real application.
 */
function errorApp(handler, appEnv) {
  const app = express();
  if (appEnv) {
    app.set('env', appEnv);
  }
  app.get('/boom', handler);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

describe('createApp', () => {
  const app = createApp(testConfig);

  describe('GET /api/health', () => {
    it('returns 200 with the documented JSON shape', async () => {
      const res = await request(app).get('/api/health');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.body).toEqual({
        status: 'ok',
        service: 'proofchain-server',
        timestamp: expect.any(String),
      });
      expect(Number.isNaN(Date.parse(res.body.timestamp))).toBe(false);
    });

    it('sets security headers and hides x-powered-by', async () => {
      const res = await request(app).get('/api/health');

      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-powered-by']).toBeUndefined();
    });

    it('allows the configured client origin with credentials', async () => {
      const res = await request(app).get('/api/health').set('Origin', CLIENT_ORIGIN);

      expect(res.headers['access-control-allow-origin']).toBe(CLIENT_ORIGIN);
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });
  });

  describe('unknown route', () => {
    it('returns 404 with a NOT_FOUND error', async () => {
      const res = await request(app).get('/api/does-not-exist');

      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({
        code: 'NOT_FOUND',
        message: expect.stringContaining('/api/does-not-exist'),
      });
    });
  });

  describe('malformed JSON body', () => {
    it('returns 400 with an INVALID_JSON error', async () => {
      const res = await request(app)
        .post('/api/anything')
        .set('Content-Type', 'application/json')
        .send('{ "broken": ');

      expect(res.status).toBe(400);
      expect(res.body.error).toMatchObject({
        code: 'INVALID_JSON',
        message: 'Malformed JSON in request body',
      });
    });
  });
});

describe('errorHandler', () => {
  it('passes AppError status, code, message and details through', async () => {
    const app = errorApp(() => {
      throw new AppError('Registration is closed', 422, {
        code: 'REGISTRATION_CLOSED',
        details: { field: 'status' },
      });
    });

    const res = await request(app).get('/boom');

    expect(res.status).toBe(422);
    expect(res.body).toEqual({
      error: {
        message: 'Registration is closed',
        code: 'REGISTRATION_CLOSED',
        details: { field: 'status' },
      },
    });
  });

  it('masks unexpected errors in production', async () => {
    const app = errorApp(() => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:27017 internal-secret');
    }, 'production');

    const res = await request(app).get('/boom');

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: { message: 'Internal server error', code: 'INTERNAL_ERROR' },
    });

    const serialised = JSON.stringify(res.body);
    expect(serialised).not.toMatch(/ECONNREFUSED|internal-secret/);
    expect(serialised).not.toMatch(/at .*\(/); // no stack frames
    expect(res.body.error.stack).toBeUndefined();
  });
});
