const { test, expect, live, url } = require('./team')();

// Browser zoom changes the CSS viewport. Also enlarge the content separately
// while leaving desktop media queries active and the sidebar expanded.
test('dashboard totals and page title remain available at narrow widths and 200% content zoom', async ({ team }) => {
  const page = team.owner.page;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(url + '/dashboard');
  await live(page);
  await expect(page.locator('.totals > div')).toHaveCount(4);
  await page.evaluate(() => document.fonts.ready);
  for (const [width, zoom] of [[1440, 2], [1280, 2], [720, 1], [320, 1], [1360, 1]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(value => { document.body.style.zoom = value; }, zoom);
    const view = await page.evaluate(() => {
      const panel = document.querySelector('.totals');
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        totals: panel.scrollWidth - panel.clientWidth,
        title: document.querySelector('.bread strong').clientWidth,
      };
    });
    expect(view.overflow, String(width)).toBeLessThanOrEqual(0);
    expect(view.totals, String(width)).toBeLessThanOrEqual(1);
    expect(view.title, String(width)).toBeGreaterThan(20);
  }
});

// Run separately with the trusted local axe-core script, without a network dependency.
if (process.env.REFLOW_AXE_PATH) {
  test('core screens fit at 320 px and high magnification and pass the selected axe rules', async ({ team }) => {
    test.setTimeout(150000);
    const page = team.owner.page;
    const script = require('node:fs').readFileSync(process.env.REFLOW_AXE_PATH, 'utf8');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const routes = [
      ['/dashboard', '.totals'], ['/projects', '.directory'], ['/team', '.directory'],
      ['/today', '.today'], ['/my-issues', '.toolbar'], ['/inbox', '.inbox-page'],
      ['/imports', '.transfer'], [team.board, '.board'], [team.link, 'dialog[open]'],
      [team.board.replace('/board', '/planning'), '.planning-nav'],
      [team.board.replace('/board', '/engineering'), '.engineering'],
    ];
    for (const [width, zoom] of [[320, 1], [1440, 2]]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [path, selector] of routes) {
        await test.step(width + ' px ' + selector, async () => {
          await page.goto(new URL(path, url).href);
          await live(page);
          await expect(page.locator(selector).first()).toBeVisible();
          await page.evaluate(async scale => {
            document.body.style.zoom = scale;
            await document.fonts.ready;
          }, zoom);
          await page.evaluate(script);
          const result = await page.evaluate(async () => {
            const audit = await window.axe.run({
              runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
            });
            return {
              rules: audit.violations.map(v => [v.id, v.nodes.map(n => n.target)]),
              overflow: document.documentElement.scrollWidth - innerWidth,
              clipped: [...document.querySelectorAll('dialog[open]')].some(d => d.scrollWidth > d.clientWidth + 1),
            };
          });
          expect.soft(result, width + ' px ' + selector).toEqual({ rules: [], overflow: 0, clipped: false });
        });
      }
    }
  });
}
