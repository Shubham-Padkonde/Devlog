const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const express = require('express');
const request = require('supertest');
const { SignJWT, generateKeyPair } = require('jose');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { MongoClient } = require('mongoose').mongo;
const { backupRouter } = require('../services/github-backup');
const { schedule, snapshot } = require('../services/snapshots');
const { restore } = require('../restore-snapshot');

const target = 'devlog/private:12:34';
const claims = {
  iss: 'https://token.actions.githubusercontent.com',
  aud: 'devlog-daily-backup',
  sub: 'repo:devlog/private:ref:refs/heads/main',
  repository: 'devlog/private',
  repository_id: '34',
  repository_owner_id: '12',
  repository_visibility: 'private',
  ref: 'refs/heads/main',
  workflow_ref: 'devlog/private/.github/workflows/snapshot.yml@refs/heads/main',
  runner_environment: 'github-hosted',
  event_name: 'schedule',
};

async function identity() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const token = (extra = {}, key = privateKey) =>
    new SignJWT({ ...claims, ...extra })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key);
  return { publicKey, token };
}

test('only the configured private workflow can request ciphertext', async () => {
  const { publicKey, token } = await identity();
  assert.throws(() => backupRouter({ target: 'devlog/private' }), /Invalid configuration/);
  let reads = 0;
  const db = { client: { db() { reads++; throw Error('offline'); } } };
  const app = express().use(backupRouter({ db, target, keys: publicKey }));
  const api = request(app);
  await api.get('/').expect(404);
  await api.get('/').set('Authorization', 'Bearer invalid').expect(404);
  const wrongKey = (await generateKeyPair('RS256')).privateKey;
  await api.get('/').set('Authorization', 'Bearer ' + await token({}, wrongKey)).expect(404);
  for (const field of Object.keys(claims).filter((name) => name !== 'sub')) {
    const auth = await token({ [field]: field === 'repository_visibility' ? 'public' : 'other' });
    await api.get('/').set('Authorization', 'Bearer ' + auth).expect(404);
  }
  const auth = 'Bearer ' + await token();
  await api.get('/latest').set('Authorization', auth).expect(404);
  await api.post('/').set('Authorization', auth).expect(404);
  assert.equal(reads, 0);
  await api.get('/').set('Authorization', auth).expect(503);
  assert.equal(reads, 1);
});

test('cold start, UTC rollover, authenticated download, restore and corruption checks', {
  timeout: 90000,
}, async (t) => {
  const repl = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
  const client = new MongoClient(repl.getUri());
  t.after(async () => {
    await client.close();
    await repl.stop();
  });
  const db = client.db('workspace');
  const store = client.db('workspace_backups').collection('snapshots');
  const secret = randomBytes(32).toString('hex');
  const date = new Date();
  const today = date.toISOString().slice(0, 10);
  let now = new Date(+date - 86400000);
  const owner = await db.collection('users').insertOne({ name: 'Fixture owner' });
  const project = await db.collection('projects').insertOne({
    owner: owner.insertedId, createdBy: owner.insertedId, members: [owner.insertedId], revision: 0,
  });
  for (const name of ['issues', 'sequences', 'receipts']) await db.createCollection(name);
  const { publicKey, token } = await identity();
  const api = request(express().use(backupRouter({ db, secret, target, keys: publicKey })));
  const auth = 'Bearer ' + await token();
  const get = (path) => api.get(path).set('Authorization', auth);
  const events = new EventEmitter();
  const server = new EventEmitter();
  const log = {
    info: () => events.emit('saved'),
    error: () => events.emit('error', Error('failed')),
  };
  const first = once(events, 'saved');
  const stop = schedule({ db, server, secret, log, clock: () => now, interval: 50 });
  t.after(stop);
  await first;
  await get('/').expect(503);
  const rollover = once(events, 'saved');
  now = date;
  await rollover;
  await stop();
  const { body } = await get('/').expect(200);
  assert.equal(body.today, today);
  assert.equal(body.days.length, 2);
  assert(!body.days.includes('latest'));
  const copy = await get('/' + today).expect(200).expect('Cache-Control', 'private, no-store');
  assert(!copy.body.includes('Fixture owner'));
  await snapshot(db, secret, date);
  assert.deepEqual((await get('/' + today)).body, copy.body);
  const isolated = client.db('devlog_restore_github');
  await restore(isolated, copy.body.toString('ascii'), secret);
  assert.equal((await isolated.collection('projects').findOne({ _id: project.insertedId })).owner.toString(),
    owner.insertedId.toString());
  await store.updateOne({ _id: today }, { $set: { archive: 'corrupt' } });
  await get('/' + today).expect(503);
});
