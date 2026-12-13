'use strict';

const mongoose = require('mongoose');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { createApp } = require('../../src/app');
const User = require('../../src/models/User');
const { connectDb, disconnectDb } = require('../../src/config/db');
const { seedAdmin } = require('../../src/scripts/seedAdmin');

jest.setTimeout(120000);

const config = {
  NODE_ENV: 'test',
  PORT: 8000,
  MONGO_URI: 'mongodb://127.0.0.1:27017/proofchain_test',
  JWT_SECRET: 'k'.repeat(40),
  CLIENT_ORIGIN: 'http://localhost:5173',
  COOKIE_SECURE: false,
};

// Same driver/Jest workaround as db.test.js: the mongodb driver loads `os` via
// a dynamic import() that Jest's CommonJS VM cannot resolve, which makes the
// handshake fail with error 183. This spy only forwards the option.
const realConnect = mongoose.connect.bind(mongoose);

let mongo;
let app;

beforeAll(async () => {
  jest.spyOn(mongoose, 'connect').mockImplementation((uri, options) =>
    realConnect(uri, { ...options, runtimeAdapters: { os: require('os') } })
  );

  mongo = await MongoMemoryServer.create();
  await connectDb(mongo.getUri());
  await User.init();

  app = createApp(config);
});

afterAll(async () => {
  await disconnectDb();
  if (mongo) {
    await mongo.stop();
  }
  jest.restoreAllMocks();
});

beforeEach(async () => {
  await User.deleteMany({});
});

const credentials = (suffix = '') => ({
  name: 'Bhoomi Gupta',
  email: `bhoomi${suffix}@example.com`,
  password: 'longpassword1',
});

function cookieFrom(res, name) {
  const cookies = res.headers['set-cookie'] || [];
  return cookies.find((cookie) => cookie.startsWith(`${name}=`));
}

async function issueCsrfToken(agent) {
  const res = await agent.get('/api/auth/csrf-token');
  return res.body.csrfToken;
}

describe('GET /api/auth/csrf-token', () => {
  it('returns a token and sets the readable CSRF cookie', async () => {
    const res = await request(app).get('/api/auth/csrf-token');

    expect(res.status).toBe(200);
    expect(res.body.csrfToken).toMatch(/^[0-9a-f]{64}$/);

    const cookie = cookieFrom(res, 'proofchain_csrf');
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/SameSite=Lax/i);
    // Must stay readable by JavaScript for the double-submit pattern.
    expect(cookie).not.toMatch(/HttpOnly/i);
  });
});

describe('POST /api/auth/register', () => {
  it('creates a user, sets the session cookie and never returns secrets', async () => {
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/register').send(credentials());

    expect(res.status).toBe(201);
    expect(Object.keys(res.body)).toEqual(['user']);
    expect(res.body.user).toMatchObject({
      name: 'Bhoomi Gupta',
      email: 'bhoomi@example.com',
      role: 'procurement',
    });
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.token).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|eyJ/);

    const cookie = cookieFrom(res, 'proofchain_session');
    expect(cookie).toBeDefined();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('ignores an injected role and keeps the default procurement role', async () => {
    const agent = request.agent(app);
    const res = await agent
      .post('/api/auth/register')
      .send({ ...credentials(), role: 'admin' });

    expect(res.status).toBe(201);
    expect(res.body.user.role).toBe('procurement');

    const stored = await User.findOne({ email: 'bhoomi@example.com' });
    expect(stored.role).toBe('procurement');
  });

  it('rejects a duplicate email with 409 EMAIL_EXISTS', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send(credentials()).expect(201);

    const res = await request(app).post('/api/auth/register').send(credentials());

    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'EMAIL_EXISTS',
      message: 'An account with this email already exists',
    });
  });
});

describe('POST /api/auth/login', () => {
  beforeEach(async () => {
    await request(app).post('/api/auth/register').send(credentials()).expect(201);
  });

  it('logs in, sets the session cookie and records lastLoginAt', async () => {
    const before = await User.findOne({ email: 'bhoomi@example.com' });
    expect(before.lastLoginAt).toBeNull();

    const agent = request.agent(app);
    const res = await agent
      .post('/api/auth/login')
      .send({ email: 'BHOOMI@Example.com', password: credentials().password });

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('bhoomi@example.com');
    expect(res.body.user.lastLoginAt).toEqual(expect.any(String));
    expect(res.body.token).toBeUndefined();
    expect(cookieFrom(res, 'proofchain_session')).toMatch(/HttpOnly/i);

    const after = await User.findOne({ email: 'bhoomi@example.com' });
    expect(after.lastLoginAt).toBeInstanceOf(Date);
  });

  it('returns 401 INVALID_CREDENTIALS for a wrong password', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: credentials().email, password: 'wrongpassword' });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(res.body.error.message).toBe('Invalid email or password');
    expect(cookieFrom(res, 'proofchain_session')).toBeUndefined();
  });

  it('returns the same 401 for an unknown email', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: credentials().password });

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(res.body.error.message).toBe('Invalid email or password');
    expect(cookieFrom(res, 'proofchain_session')).toBeUndefined();
  });
});

describe('GET /api/auth/me', () => {
  it('returns the current user when authenticated', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send(credentials()).expect(201);

    const res = await agent.get('/api/auth/me');

    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('bhoomi@example.com');
    expect(res.body.user.passwordHash).toBeUndefined();
  });

  it('returns 401 UNAUTHORIZED without a session', async () => {
    const res = await request(app).get('/api/auth/me');

    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({
      code: 'UNAUTHORIZED',
      message: 'Authentication required',
    });
  });
});

describe('POST /api/auth/logout', () => {
  async function registeredAgent() {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send(credentials()).expect(201);
    return agent;
  }

  it('rejects a missing CSRF token', async () => {
    const agent = await registeredAgent();

    const res = await agent.post('/api/auth/logout');

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  it('rejects a mismatched CSRF token', async () => {
    const agent = await registeredAgent();
    await issueCsrfToken(agent);

    const res = await agent
      .post('/api/auth/logout')
      .set('x-csrf-token', 'not-the-cookie-value');

    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  it('logs out with a valid token and clears the session', async () => {
    const agent = await registeredAgent();
    const csrfToken = await issueCsrfToken(agent);

    const res = await agent.post('/api/auth/logout').set('x-csrf-token', csrfToken);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ message: 'Logged out successfully' });

    const me = await agent.get('/api/auth/me');
    expect(me.status).toBe(401);
    expect(me.body.error.code).toBe('UNAUTHORIZED');
  });
});

describe('GET /api/users', () => {
  async function createUserWithRole({ name, email, role }) {
    return User.create({
      name,
      email,
      passwordHash: await bcrypt.hash(credentials().password, 4),
      role,
    });
  }

  async function signedInAgent(email) {
    const agent = request.agent(app);

    await agent
      .post('/api/auth/login')
      .send({ email, password: credentials().password })
      .expect(200);

    return agent;
  }

  it('lists suppliers for procurement without leaking secrets', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send(credentials()).expect(201);
    await createUserWithRole({
      name: 'Apex Logistics',
      email: 'apex@example.com',
      role: 'supplier',
    });

    const res = await agent.get('/api/users?role=supplier');

    expect(res.status).toBe(200);
    expect(res.body.users).toEqual([
      {
        id: expect.any(String),
        name: 'Apex Logistics',
        email: 'apex@example.com',
        role: 'supplier',
      },
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash/);

    const all = await agent.get('/api/users');
    expect(all.status).toBe(200);
    expect(all.body.users).toHaveLength(2);
  });

  it('rejects supplier and warehouse roles with 403', async () => {
    await createUserWithRole({
      name: 'Sam Supplier',
      email: 'supplier-role@example.com',
      role: 'supplier',
    });
    await createUserWithRole({
      name: 'Wendy Warehouse',
      email: 'warehouse-role@example.com',
      role: 'warehouse',
    });

    for (const email of ['supplier-role@example.com', 'warehouse-role@example.com']) {
      const agent = await signedInAgent(email);
      const res = await agent.get('/api/users?role=supplier');

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    }
  });

  it('rejects an unknown role filter with 400', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send(credentials()).expect(201);

    const res = await agent.get('/api/users?role=superuser');

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_ROLE');
  });
});

describe('seedAdmin', () => {
  const admin = {
    name: 'Site Admin',
    email: ' Admin@Example.com ',
    password: 'adminpassword1',
  };

  it('creates an admin user with a hashed password', async () => {
    const result = await seedAdmin(admin);

    expect(result.created).toBe(true);
    expect(result.user).toMatchObject({ email: 'admin@example.com', role: 'admin' });
    expect(result.user.passwordHash).toBeUndefined();

    const stored = await User.findOne({ email: 'admin@example.com' }).select(
      '+passwordHash'
    );
    expect(stored.role).toBe('admin');
    expect(stored.passwordHash).not.toBe(admin.password);
    await expect(bcrypt.compare(admin.password, stored.passwordHash)).resolves.toBe(true);
  });

  it('is idempotent for an existing admin', async () => {
    const first = await seedAdmin(admin);
    const second = await seedAdmin(admin);

    expect(second.created).toBe(false);
    expect(second.user._id).toEqual(first.user._id);
    await expect(User.countDocuments({ email: 'admin@example.com' })).resolves.toBe(1);
  });

  it('refuses to escalate an existing normal user', async () => {
    await User.create({
      name: 'Plain User',
      email: 'plain@example.com',
      passwordHash: 'hashed-placeholder',
      role: 'supplier',
    });

    await expect(seedAdmin({ ...admin, email: 'plain@example.com' })).rejects.toThrow(
      /Refusing to promote existing non-admin user/
    );

    const stored = await User.findOne({ email: 'plain@example.com' });
    expect(stored.role).toBe('supplier');
  });

  it('rejects invalid input', async () => {
    await expect(
      seedAdmin({ name: '', email: 'admin@example.com', password: 'short' })
    ).rejects.toThrow(/Invalid admin seed input/);
  });
});
