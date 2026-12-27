const { readFile } = require('node:fs/promises');
const { test, expect, button, live, url } = require('./team')();
const Issue = require('../models/Issue');
const Comment = require('../models/Comment');

test('CSV download warns before a non-importable discussion and requires an explicit choice', async ({ team }) => {
  const { page, user } = team.owner;
  const issue = team.issue._id;
  const project = team.project._id;
  await Comment.insertMany(Array.from({ length: 101 }, (_, position) => ({
    issue, project, position, user: user._id, text: 'Follow up ' + position,
  })));
  await Issue.updateOne({ _id: issue }, { $set: { commentCount: 101 } });
  await page.goto(url + '/projects');
  await live(page);
  await button(page, 'Export Private test board').click();
  const dialog = page.getByRole('dialog', { name: 'Export project' });
  const downloads = [];
  page.on('download', download => downloads.push(download));
  await button(dialog, 'Download CSV').click();
  await expect(dialog.getByRole('alert')).toContainText('100 comments');
  expect(downloads).toHaveLength(0);
  await expect(button(dialog, 'Download JSON')).toBeEnabled();
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    button(dialog, 'Download CSV anyway').click(),
  ]);
  expect(downloads).toHaveLength(1);
  const text = await readFile(await file.path(), 'utf8');
  expect(text.match(/Follow up /g)).toHaveLength(101);
});
