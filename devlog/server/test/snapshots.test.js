const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { EventEmitter, once } = require('node:events');
const { MongoMemoryReplSet } = require('mongodb-memory-server-core');
const { MongoClient, ObjectId } = require('mongoose').mongo;
const { schedule, snapshot, open } = require('../services/snapshots');
const { restore } = require('../restore-snapshot');

test(
  'scheduled encrypted backups recover BSON, keep history and refuse unsafe restores',
  {
    timeout: 120000,
  },
  async (t) => {
    const set = await MongoMemoryReplSet.create({ replSet: { count: 1 }, binary: { version: '8.0.12' } });
    const client = new MongoClient(set.getUri());
    t.after(async () => {
      await client.close();
      await set.stop();
    });
    const db = client.db('test_workspace');
    const backups = client.db('test_workspace_backups').collection('snapshots');
    const secret = randomBytes(32).toString('hex');
    const wrong = randomBytes(32).toString('hex');
    const owner = new ObjectId();
    const project = new ObjectId();
    const user = { _id: owner, name: 'Backup owner', password: 'fictional_hash', createdAt: new Date() };
    const item = { _id: project, members: [owner], createdBy: owner, revision: 7 };
    await db.collection('users').insertOne(user);
    await db.collection('projects').insertOne(item);
    await db.collection('issues').insertOne({ project, comments: [{ user: owner, text: 'Keep me' }] });
    await db.collection('sequences').insertOne({ _id: 'DL', counter: 27 });
    await db.collection('receipts').insertOne({ _id: 'test', created: new Date() });

    const server = new EventEmitter();
    const events = new EventEmitter();
    const log = {
      info: (d) => events.emit('saved', d.counts),
      error: () => events.emit('error', Error('failed')),
    };
    assert.throws(() => schedule({ db, server, log, secret: 'short' }), /Invalid configuration/);
    const saved = once(events, 'saved');
    const stop = schedule({ db, server, secret, log, interval: 75 });
    const counts = { users: 1, projects: 1, issues: 1, sequences: 1, receipts: 1 };
    assert.deepEqual((await saved)[0], counts);
    const daily = await backups.findOne({ _id: new Date().toISOString().slice(0, 10) });
    assert(!JSON.stringify(daily).includes('fictional_hash'));
    const change = once(events, 'saved');
    const response = Object.assign(new EventEmitter(), { statusCode: 201 });
    server.emit('request', { method: 'POST' }, response);
    await db.collection('users').insertOne({ name: 'Second account' });
    response.emit('finish');
    assert.equal((await change)[0].users, 2);
    await stop();
    assert.equal((await backups.findOne({ _id: daily._id })).archive, daily.archive);
    assert.equal((await backups.findOne({ _id: 'latest' })).counts.users, 2);
    assert.equal(server.listenerCount('request'), 0);
    await assert.rejects(open(daily.archive, wrong));
    const broken = Buffer.from(daily.archive, 'base64');
    broken[broken.length - 1] ^= 1;
    const other = client.db('devlog_restore_rehearsal');
    await assert.rejects(restore(other, broken.toString('base64'), secret));
    assert.deepEqual(await other.listCollections().toArray(), []);
    await assert.rejects(restore(db, daily.archive, secret), /new restore database/);
    assert.deepEqual(await restore(other, daily.archive, secret), counts);
    assert.deepEqual(await other.collection('users').findOne({ _id: owner }), user);
    assert.deepEqual(await other.collection('projects').findOne({ _id: project }), item);
    assert.equal((await other.collection('issues').findOne({ project })).comments[0].text, 'Keep me');
    assert.equal((await other.collection('sequences').findOne({ _id: 'DL' })).counter, 27);
    await assert.rejects(restore(other, daily.archive, secret), /already exists/);
    assert.equal(await db.collection('users').countDocuments(), 2);
    const future = new Date(Date.now() + 86400000);
    await assert.rejects(snapshot(db, wrong, future));
    assert.equal(await backups.countDocuments(), 2);
    for (let i = 1; i <= 15; i++) await snapshot(db, secret, new Date(Date.now() + 86400000 * i));
    assert.equal(await backups.countDocuments(), 15);
    assert.equal(await backups.findOne({ _id: daily._id }), null);
    assert.equal((await backups.findOne({ _id: 'latest' })).counts.users, 2);
  }
);
