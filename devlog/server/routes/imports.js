const path = require('node:path');
const { Router } = require('express');
const { z } = require('zod');
const { id, fail } = require('../services/access');
const { upload, ticket, canImport, pending, capacity, reserve } = require('../services/importPlan');
const { count, enqueue, summary, summaryFields, scope, transaction, receipt, owned, discard, rollback } =
  require('../services/importLedger');
const Job = require('../models/ImportJob');

module.exports = function imports(worker) {
  const router = Router();
  router.get('/sample', (_req, res) => res.download(path.resolve(__dirname, '../samples/jira.csv'), 'DevLog-Jira-sample.csv'));

  router.get('/', async (req, res) => {
    const jobs = await Job.find({ owner: req.user._id }).sort('-createdAt').limit(100).select(summaryFields).lean();
    res.json(jobs.map(summary));
  });

  router.get('/:id', async (req, res) => {
    res.json(await receipt(req.user, id.parse(req.params.id)));
  });

  router.post(['/preview', '/confirm'], async (req, res) => {
    if (!await canImport(req.user._id)) fail(403, 'Only project owners can import.');
    const input = await upload(req);
    const preview = req.path === '/preview';
    const prior = input.plan.projectKey && await Job.findOne(scope(req.user, input)).select('state').lean();
    const totals = count(input.plan.rows);
    const warning = !totals.ready || !input.plan.projectKey ? 'Map valid issues before confirming.'
      : prior ? '' : input.plan.workflowWarning || (preview ? await capacity(input.plan) : '');
    if (preview) return res.json({
      ...input.plan, token: await ticket(req.user, input.digest, prior, scope(req.user, input)), totals,
      canConfirm: !warning, warning, compareOnly: !!prior && ['completed', 'rolledBack'].includes(prior.state),
    });
    const job = await enqueue(req.user, input, warning);
    res.status(job.state === 'queued' ? 202 : 200).json(job);
    worker.wake();
  });

  router.post('/:id/:action', async (req, res) => {
    const jobId = id.parse(req.params.id);
    const action = z.enum(['pause', 'resume', 'cancel', 'rollback']).parse(req.params.action);
    const result = await transaction(async (session) => {
      const job = await owned(req.user, jobId, session);
      if (action === 'rollback') return rollback(req.user, job, session);
      if (action === 'cancel' && job.state === 'cancelled') return summary(job);
      if (!pending.includes(job.state)) fail(409, 'This import has already finished.');
      if (action === 'cancel' || job.expiresAt <= new Date()) {
        await discard(job, session);
      } else if (action === 'pause') {
        job.state = 'paused';
        await job.save({ session });
      } else {
        if (!await canImport(req.user._id, session)) fail(403, 'Only owners can resume an import.');
        const warning = await reserve(job, session);
        if (warning) fail(409, warning);
        job.set({ state: 'queued', message: undefined, sessionVersion: req.user.sessionVersion });
        await job.save({ session });
      }
      return summary(job);
    });
    if (result.notice) {
      const { project, members, revision } = result.notice;
      req.io.to(members.map(member => 'user:' + member)).emit('changed', { project, revision });
    }
    res.json(result.result || result);
    if (action === 'resume') worker.wake();
  });
  return router;
};
