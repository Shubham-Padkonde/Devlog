const mongoose = require('mongoose');
const Issue = require('../models/Issue');
const counts = { backlog: 9700, 'in-progress': 150, review: 100, done: 50 };
async function seed(p, existingFirst = false) {
  const rows = [];
  for (const [status, count] of Object.entries(counts)) {
    for (let order = 0; order < count; order++) {
      const n = rows.length + 1;
      rows.push({
        _id: new mongoose.Types.ObjectId(),
        __v: 0,
        title: 'Catalog change ' + n,
        project: p._id,
        order,
        status,
        priority: n % 2 ? 'medium' : 'high',
        comments: [],
        label: 'Backend',
        reporter: p.createdBy,
        issueId: 'DL-' + String(n).padStart(3, '0'),
        description: 'Example content. '.repeat(16),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }
  }
  await Issue.collection.insertMany(existingFirst ? rows.slice(1) : rows);
  await mongoose.connection.collection('sequences').updateOne({ _id: 'DL' }, { $set: { counter: 10000 } });
  return rows;
}
module.exports = { seed, counts };
