'use strict';

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

const { connectDb, disconnectDb } = require('../../src/config/db');

jest.setTimeout(120000);

// The mongodb driver shipped with Mongoose 9.10+ loads `os` with a dynamic
// import(). Jest's CommonJS VM cannot resolve that, so the driver omits the
// required `driver` metadata and mongod rejects the handshake with error 183.
// Passing runtimeAdapters is the documented workaround (mongodb NODE-7832).
// This spy only adds that option and still calls the real connect.
const realConnect = mongoose.connect.bind(mongoose);

let mongo;

beforeAll(async () => {
  jest.spyOn(mongoose, 'connect').mockImplementation((uri, options) =>
    realConnect(uri, { ...options, runtimeAdapters: { os: require('os') } })
  );

  mongo = await MongoMemoryServer.create();
});

afterAll(() => {
  jest.restoreAllMocks();
});

afterAll(async () => {
  await disconnectDb();
  if (mongo) {
    await mongo.stop();
  }
});

describe('connectDb / disconnectDb', () => {
  it('connects cleanly to a running MongoDB instance', async () => {
    expect(mongoose.connection.readyState).toBe(0);

    await connectDb(mongo.getUri());

    expect(mongoose.connection.readyState).toBe(1);
    expect(mongoose.connection.host).toMatch(/127\.0\.0\.1|localhost/);
  });

  it('rejects an empty connection string', async () => {
    await expect(connectDb('')).rejects.toThrow(/non-empty MongoDB connection string/);
  });

  it('disconnects cleanly', async () => {
    await disconnectDb();

    expect(mongoose.connection.readyState).toBe(0);
  });

  it('is safe to disconnect when already disconnected', async () => {
    await expect(disconnectDb()).resolves.toBeUndefined();
    expect(mongoose.connection.readyState).toBe(0);
  });
});
