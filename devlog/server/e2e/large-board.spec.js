const mongoose = require('mongoose');
const { seed, counts } = require('../scripts/board-fixture');
const { test, expect, button, field, live } = require('./team')('Priya', 'Alex');

test('two collaborators page, move and reopen the same shared view on 10,000 issues', async ({ team }) => {
  const owner = team.owner.page;
  const member = team.member.page;
  const Project = mongoose.model('Project');
  const Issue = mongoose.model('Issue');
  const p = await Project.findById(team.project._id);
  p.name = 'Catalog engineering';
  p.revision++;
  await p.save();
  await seed(p, true);
  // First visible cards get fictional team tasks to make the evidence readable.
  const titles = [
    ['Index archived products', 'Support multiple currencies', 'Add product variants to search'],
    ['Split inventory by warehouse', 'Display price history', 'Handle unavailable products'],
    ['Validate region settings', 'Keep filters after refresh', 'Preserve leading zeroes in SKUs'],
    ['Update the catalog guide', 'Track slow queries', 'Fix product image sizes'],
  ];
  const labels = ['Backend', 'Frontend', 'Design', 'Docs'];
  let lane = 0;
  for (const status of Object.keys(counts)) {
    const rows = await Issue.find({ project: p._id, status }).sort('order').limit(3);
    for (const [j, row] of rows.entries()) {
      await Issue.updateOne(
        { _id: row._id },
        {
          $set: {
            title: titles[lane][j],
            type: ['Story', 'Task', 'Bug'][j],
            labels: [labels[(j + lane) % 4]],
            label: labels[(j + lane) % 4],
            assignee: j % 2 ? p.createdBy : team.member.user._id,
          },
        }
      );
    }
    lane++;
  }
  await owner.setViewportSize({ width: 1440, height: 950 });
  const readers = [member];
  if (process.env.BOARD_TIMINGS) {
    for (let i = 0; i < 8; i++) {
      const tester = await team.account('Reader ' + i);
      p.members.push(tester.user._id);
      readers.push(tester.page);
    }
    p.revision++;
    await p.save();
  }
  const start = Date.now();
  await owner.goto(team.board);
  for (const [i, n] of Object.values(counts).entries()) {
    await expect(owner.locator('.column .count').nth(i)).toHaveText(String(n));
    await expect(owner.locator('.column').nth(i).locator('.card')).toHaveCount(20);
  }
  console.log('First board navigation to 4 visible lanes including assertions (ms)', Date.now() - start);
  await live(owner);
  async function shot(name) {
    if (!process.env.BOARD_EVIDENCE) return;
    await owner.evaluate(() => document.fonts.ready);
    await owner.screenshot({ path: process.env.BOARD_EVIDENCE + '/' + name + '.png' });
  }
  await shot('board-desktop');
  if (process.env.BOARD_TIMINGS) {
    const times = [];
    for (let n = 0; n < 20; n++) {
      const measured = async () => {
        const start = performance.now();
        await owner.reload({ waitUntil: 'commit' });
        await owner.waitForFunction(
          () =>
            document.querySelectorAll('.column .card').length === 80 &&
            [...document.querySelectorAll('.column .count')].map((c) => c.textContent).join(',') ===
              '9700,150,100,50'
        );
        times.push(performance.now() - start);
      };
      await Promise.all([
        measured(),
        ...readers.map(async (reader) => {
          const page = await reader.request.get(
            new URL('/api/issues/board?projectId=' + p.id, team.board).href
          );
          expect(page.status()).toBe(200);
          expect((await page.json()).counts).toEqual(counts);
        }),
      ]);
      await live(owner);
    }
    times.sort((a, b) => a - b);
    console.log('Warm browser with nine simultaneous readers, 20 measurements (ms)', {
      p50: times[9].toFixed(1),
      p95: times[18].toFixed(1),
    });
  }
  await button(owner, 'Load more In progress (20 of 150)').click();
  await expect(owner.locator('.card')).toHaveCount(100);
  await expect(owner.locator('.column').first().locator('.card')).toHaveCount(20);
  await member.goto(team.board);
  await live(member);
  async function swap(user, peer, expected) {
    const first = user.locator('.draggable').first();
    await first.focus();
    await user.keyboard.press('Space');
    await user.keyboard.press('ArrowDown');
    await user.waitForTimeout(350);
    await user.keyboard.press('Space');
    await expect(peer.locator('.card').first()).toContainText(expected);
    await live(user);
  }
  await swap(member, owner, titles[0][1]);
  await swap(owner, member, titles[0][0]);
  await button(owner, 'Filter issues').click();
  await owner.getByRole('combobox', { name: 'Priority', exact: true }).selectOption('high');
  await button(owner, 'Done').click();
  await expect(owner.locator('.column .count')).toHaveText(['4850', '75', '50', '25']);
  await button(owner, 'Saved views').click();
  await button(owner, 'Save current view').click();
  await field(owner, 'View name').fill('High priority');
  await field(owner, 'Share with project members').check();
  await button(owner, 'Save view').click();
  await expect(owner).toHaveURL(/saved=[0-9a-f]{24}/);
  await member.goto(owner.url());
  await member.reload();
  await live(member);
  await expect(member.locator('.column .count')).toHaveText(['4850', '75', '50', '25']);
  for (const page of [owner, member]) {
    await button(page, 'Load more Backlog (20 of 4850)').click();
    await expect(page.locator('.card')).toHaveCount(100);
  }
  const keys = (page) => page.locator('.card .ticket').allTextContents();
  expect(new Set(await keys(owner)).size).toBe(100);
  expect(await keys(owner)).toEqual(await keys(member));
  await owner.setViewportSize({ width: 360, height: 800 });
  await button(owner, 'List').click();
  await expect(owner.locator('.row')).toHaveCount(60);
  await expect(owner.locator('body')).toBeVisible();
  expect(await owner.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot('board-mobile');
});
