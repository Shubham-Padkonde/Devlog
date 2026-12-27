const mongoose = require('mongoose');
const Issue = require('../models/Issue');
const Project = require('../models/Project');
const User = require('../models/User');

const Sequence = mongoose.model('Sequence', new mongoose.Schema({ _id: String, counter: Number }));
const Receipt = mongoose.model(
  'Receipt',
  new mongoose.Schema({
    _id: String,
    hash: String,
    resource: String,
    created: { type: Date, default: Date.now, expires: '24h' },
  })
);

const models = [
  Issue, Project, User, Sequence, Receipt, require('../models/Notification'), require('../models/Activity'), require('../models/Review'),
  require('../models/ImportJob'), require('../models/ImportRow'),
  require('../models/SavedView'), require('../models/Comment'),
  require('../models/Sprint'), require('../models/SprintFact'), require('../models/Release'),
  ...Object.values(require('../models/Engineering')),
];

async function initialize({ allowBackfill = false } = {}) {
  await Promise.all(models.map((model) => model.init()));
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!hello.setName && hello.msg !== 'isdbgrid') throw Error('MongoDB replica set required');
  const indexes = await Issue.listIndexes();
  if (!indexes.some((i) => i.unique && i.key.issueId === 1 && Object.keys(i.key).length === 1)) {
    throw Error('Missing unique issueId index');
  }
  const unversionedProjects = { revision: { $exists: false } };
  const unversionedIssues = { __v: { $exists: false } };
  if (allowBackfill) {
    await Project.updateMany(unversionedProjects, { $set: { revision: 0 } }, { timestamps: false });
    await Issue.updateMany(unversionedIssues, { $set: { __v: 0 } }, { timestamps: false });
  } else if ((await Project.exists(unversionedProjects)) || (await Issue.exists(unversionedIssues))) {
    throw Object.assign(Error('Legacy version migration required'), { code: 'LEGACY_VERSIONS' });
  }
  if (!(await Sequence.exists({ _id: 'DL' }))) {
    const [last] = await Issue.aggregate([
      { $match: { issueId: /^DL-[0-9]+$/ } },
      {
        $group: {
          _id: null,
          max: { $max: { $toLong: { $arrayElemAt: [{ $split: ['$issueId', '-'] }, 1] } } },
        },
      },
    ]);
    await Sequence.updateOne({ _id: 'DL' }, { $max: { counter: last?.max || 0 } }, { upsert: true });
  }
}

async function nextNumber(session) {
  const seq = await Sequence.findByIdAndUpdate(
    'DL',
    { $inc: { counter: 1 } },
    { returnDocument: 'after', session }
  );
  return 'DL-' + String(seq.counter).padStart(3, '0');
}

module.exports = { initialize, nextNumber, Receipt, models };
