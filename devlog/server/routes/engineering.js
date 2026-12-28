const { randomUUID, createHmac } = require('node:crypto');
const express = require('express');
const { z } = require('zod');
const { Connection, Link, Delivery } = require('../models/Engineering');
const Issue = require('../models/Issue');
const { id, projectFor, fail, isViewer } = require('../services/access');
const { statusKey, columns, column } = require('../services/workflow');
const write = require('../services/write');
const sync = require('../services/githubSync');
const { stop, notify } = require('./githubWebhook');

const positive = z.number().int().positive();
const selectRepo = z.strictObject({ installationId: positive, repoId: positive });
const pagination = z.strictObject({ page: z.coerce.number().int().min(1).max(1000000).default(1) });
const events = {
  opened: 'a pull request opens', changes_requested: 'a reviewer requests changes',
  merged: 'a pull request merges', failed: 'CI fails', deployed: 'GitHub confirms a successful deployment',
};
const trigger = z.enum(Object.keys(events));
const spec = z.strictObject({ trigger, from: statusKey.optional(), target: statusKey.optional() });
const enable = spec.extend({ preview: z.string().length(64), enabled: z.literal(true) });
const scope = conn => ({ project: conn.project, repoId: conn.repoId });
const live = conn => ({ ...scope(conn), generation: conn.generation, active: true });
const owner = (req, p) => p.createdBy.equals(req.user._id);
const sort = { createdAt: -1, _id: -1 };
const denied = 'Authorize GitHub and verify access to this repository.';

function preview(p, conn, input) {
  const { trigger, from, target } = input;
  const move = ['opened','merged','changes_requested'].includes(trigger);
  if (move !== Boolean(target) || (target && target === from)) fail(400, 'Choose a distinct destination for moves only.');
  const condition = from ? ' in “' + column(p, from).name + '”' : ' in any column';
  const action = move ? 'move to “' + column(p, target).name + '”'
    : trigger === 'failed' ? 'show a CI warning until recovery' : 'record deployment for the verified revision';
  const summary = 'When ' + events[trigger] + ', linked issues' + condition + ' will ' + action + '.';
  // Bind approval to this connection, exact condition, existing rule and visible workflow.
  const previous = conn.rules.find(r => r.trigger === trigger);
  const preview = createHmac('sha256', process.env.JWT_SECRET)
    .update(JSON.stringify([conn.generation, trigger, from, target, previous, columns(p)])).digest('hex');
  return { summary, preview };
}

async function current(req, ownerOnly = false, session = null) {
  const project = await projectFor(req.user, req.params.id, ownerOnly, session);
  const conn = await Connection.findOne({ project: project._id, active: true }).session(session);
  return { project, conn };
}
async function ensureIssue(req, session = null) {
  const found = await Issue.exists({ _id: id.parse(req.params.issue), project: req.params.id }).session(session);
  if (!found) fail(404, 'Issue unavailable.');
}
async function access(provider, req, ownerOnly = false) {
  const { conn } = await current(req, ownerOnly);
  if (!conn || !provider.configured) fail(403, denied);
  const repo = await provider.access(req.user.id, conn);
  // A maintainer could revoke membership or replace the repo while GitHub responds.
  const next = await current(req, ownerOnly);
  if (conn.generation !== next.conn?.generation) fail(409, 'Connection changed. Refresh and retry.');
  return { ...next, repo };
}

async function panel(req, conn) {
  await ensureIssue(req);
  const filter = scope(conn);
  const issue = req.params.issue;
  const records = await Link.find({ ...filter, issue, hidden: { $ne: true } })
    .select('number title author state review ci branch sha reviews checks ciPartial warning deployed environment updatedAt syncedAt syncedSha syncGeneration headPending -_id')
    .sort({ updatedAt: -1, _id: -1 }).limit(20).lean();
  // Keep the collapsed issue response bounded. Surface failures and requests
  // for changes first, before any passing checks or general comments.
  function signals(rows = []) {
    const important = row => Number(['failure', 'changes_requested'].includes(row.value));
    return rows.sort((a,b) => important(b) - important(a) || b.at - a.at).slice(0, 5)
      .map(({ key, label, value }) => ({ name: label || key, state: value }));
  }
  const pulls = records.map(record => {
    const { checks, reviews, syncGeneration, syncedSha, ...pull } = record;
    const stale = sync.staleLink(record, conn);
    if (pull.headPending) {
      delete pull.environment;
      delete pull.sha;
      return { ...pull, stale, checks: [], reviews: [], ci: 'unknown', review: 'pending',
        warning: false, deployed: false, more: false };
    }
    return { ...pull, stale, checks: signals(checks), reviews: signals(reviews),
      more: !!pull.ciPartial || checks?.length > 5 || reviews?.length > 5 };
  });
  const recent = await Delivery.find({ ...filter, 'results.issue': issue })
    .select('kind at data.number data.branch data.sha results').sort(sort).limit(20).lean();
  const activity = recent.map(row => ({
    kind: row.kind, at: row.at, ...row.data,
    message: row.results.find(result => String(result.issue) === issue)?.message,
  }));
  return { pulls, activity };
}

function router(provider) {
  const api = express.Router({ mergeParams: true });

  api.get(['/', '/issues/:issue'], async (req, res) => {
    const initial = await current(req);
    const info = p => ({
      configured: provider.configured, connected: !!initial.conn, authorized: false,
      owner: owner(req, p), canEdit: !isViewer(p, req.user), columns: columns(p),
    });
    if (req.params.issue) await ensureIssue(req);
    if (!initial.conn || !provider.configured) return res.json(info(initial.project));
    try {
      const { project, conn, repo } = await access(provider, req);
      const details = req.params.issue ? await panel(req, conn) : {};
      const pending = details.pulls ? details.pulls.some(pr => pr.stale)
        : await Link.exists({ ...scope(conn), hidden: false, syncGeneration: { $ne: conn.generation } });
      res.json({ ...info(project), authorized: true, repository: repo, sync: sync.health(conn, pending),
        ...(owner(req, project) && { rules: conn.rules }), ...details });
    } catch (e) {
      if (!e.safe || ![403, 429, 503].includes(e.status)) throw e;
      const state = e.status === 429 ? 'limited' : e.status === 503 ? 'unavailable' : e.expired ? 'expired' : 'denied';
      res.json({ ...info(initial.project), error: e.message, sync: { state } });
    }
  });
  api.post('/authorize', async (req, res) => {
    const { project } = await current(req);
    if (!provider.configured) fail(503, 'GitHub integration is not configured.');
    res.json({ url: await provider.authorize(req, project.id) });
  });
  api.get('/repositories', async (req, res) => {
    await current(req, true);
    if (!provider.configured) fail(503, 'GitHub integration is not configured.');
    const rows = await provider.repositories(req.user.id, pagination.parse(req.query).page);
    await current(req, true);
    res.json(rows);
  });

  // Use the same project transaction and receipt protocol as other writes.
  // The socket only carries an invalidation. Clients must fetch with their own grant.
  async function change(req, res, apply, before, ownerOnly = true) {
    let saved;
    await write(req, async session => {
      const { project, conn } = await current(req, ownerOnly, session);
      if (isViewer(project, req.user)) fail(403, 'Viewers cannot edit links.');
      if (before && before.generation !== conn?.generation) fail(409, 'Repository changed. Refresh and try again.');
      await apply(project, conn, session);
      project.revision++;
      await project.save({ session });
      saved = project;
      return { project, resource: project.id };
    });
    if (saved) notify(req.io, saved);
    res.json({ ok: true });
  }
  api.post('/reconcile', async (req, res) => {
    const { cursor } = z.strictObject({ cursor: z.number().int().nonnegative().default(0) }).parse(req.body);
    const { conn, repo } = await access(provider, req, true);
    const batch = await sync.readBatch(provider, req.user.id, repo, conn, cursor);
    let saved;
    await write(req, async session => {
      const fresh = await current(req, true, session);
      await sync.applyBatch(fresh.conn, conn, batch, session);
      saved = fresh.project;
      return { project: saved, resource: saved.id };
    });
    if (saved) notify(req.io, saved);
    res.json({ ok: true });
  });
  api.post('/connect', async (req, res) => {
    const { project } = await current(req, true);
    if (project.sample) fail(403, 'Use a regular project to connect a repository.');
    if (!provider.configured) fail(503, 'GitHub integration is not configured.');
    const input = selectRepo.parse(req.body);
    await provider.access(req.user.id, input);
    await change(req, res, async (project, conn, session) => {
      if (conn) fail(409, 'Disconnect the current repository first.');
      const scope = { project: project._id, repoId: input.repoId };
      await Connection.updateOne(scope, { $set: {
        ...input, active: true, generation: randomUUID(), owner: req.user._id, connectedAt: new Date(),
      }, $unset: { syncedAt: 1, syncCursor: 1, syncStarted: 1 } }, { session, upsert: true, runValidators: true });
    });
  });
  api.post('/disconnect', async (req, res) => {
    const { conn } = await current(req, true);
    if (!conn) return res.json({ ok: true });
    await change(req, res, async (_, c, session) => stop(c, session), conn);
  });
  api.post('/preview', async (req, res) => {
    const { project, conn } = await access(provider, req, true);
    res.json(preview(project, conn, spec.parse(req.body)));
  });
  api.post('/rules', async (req, res) => {
    const { conn } = await access(provider, req, true);
    const { preview: token, enabled, ...input } = enable.parse(req.body);
    await change(req, res, async (p, current, session) => {
      if (preview(p, current, input).preview !== token) fail(409, 'Settings changed. Preview this rule again.');
      current.rules = current.rules.filter(r => r.trigger !== input.trigger);
      current.rules.push({ ...input, enabled, enabledAt: new Date() });
      await current.save({ session });
    }, conn);
  });
  api.post('/disable', async (req, res) => {
    const { trigger: event } = z.strictObject({ trigger }).parse(req.body);
    const { conn } = await current(req, true);
    if (!conn) fail(409, 'No repository connected.');
    await change(req, res, async (_, current, session) => {
      const rule = current.rules.find(r => r.trigger === event);
      if (!rule) fail(404, 'Rule unavailable.');
      rule.enabled = false;
      await current.save({ session });
    }, conn);
  });
  api.get('/history', async (req, res) => {
    const { conn } = await access(provider, req, true);
    const { page } = pagination.parse(req.query);
    const filter = scope(conn);
    const items = await Delivery.find(filter)
      .select('delivery kind state attempts message createdAt results.issueId results.action results.message -_id')
      .sort(sort).skip((page - 1) * 20).limit(20).lean();
    res.json({ items, page, total: await Delivery.countDocuments(filter), pageSize: 20 });
  });

  for (const action of ['link', 'unlink']) api.post('/issues/:issue/' + action, async (req, res) => {
    const { number } = z.strictObject({ number: positive }).parse(req.body);
    const { project, conn, repo } = await access(provider, req);
    if (isViewer(project, req.user)) fail(403, 'Viewers cannot edit links.');
    await ensureIssue(req);
    const issue = req.params.issue;
    const filter = { ...scope(conn), issue, number };
    const snapshot = action === 'link' && await sync.loadPull(provider, req.user.id, repo, number);
    await change(req, res, async (_, c, session) => {
      await ensureIssue(req, session);
      // Serialize a manual override with matching, delivery processing and revocation.
      c.serial++;
      await c.save({ session });
      if (action === 'unlink') {
        const removed = await Link.updateOne(filter, { $set: { hidden: true, manual: true } }, { session });
        if (!removed.matchedCount) fail(404, 'Link unavailable.');
      } else {
        const existing = await Link.findOne(filter).session(session);
        if ((!existing || existing.hidden) &&
            await Link.countDocuments({ ...scope(c), issue, hidden: { $ne: true } }).session(session) >= 20)
          fail(409, 'Unlink a pull request before adding another.');
        if (existing && !existing.hidden) fail(409, 'This pull request is already linked.');
        if (await Link.countDocuments({ ...scope(c), number, hidden: { $ne: true } }).session(session) >= 100)
          fail(409, 'This pull request already references 100 issues.');
        const evidence = sync.snapshotUpdate(snapshot, c.generation).$set;
        // A manual link is not itself an opened webhook.
        delete evidence.pullAt;
        await Link.replaceOne(filter, { ...filter, ...evidence, hidden: false, manual: true,
          warning: false, deployed: false }, { upsert: true, session });
      }
      await Issue.updateOne({ _id: issue }, [{ $set: Issue.versionFields(false) }],
        { session, updatePipeline: true, timestamps: false });
    }, conn, false);
  });
  return api;
}

async function callback(provider, req, res, origin) {
  try {
    const project = await provider.callback(req);
    await projectFor(req.user, project);
    return res.redirect(origin + '/projects/' + project + '/engineering?authorized=1');
  } catch {
    res.status(403).type('html').send('<!doctype html><html lang="en"><meta charset="utf-8">' +
      '<title>GitHub authorization</title><h1>Authorization could not finish</h1>' +
      '<p>Return to the project and authorize GitHub again.</p><a href="/">Return to DevLog</a></html>');
  }
}
module.exports = { router, callback };
