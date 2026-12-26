const assert = require('node:assert/strict');
const { test } = require('node:test');
const { destination } = require('../services/drive-destination');
const folder = 'test-folder-id-012345',
  id = 'test-file-012345';
const body = Buffer.from('test content for encrypted transfer');
function mock(shared = false) {
  let saved = null,
    writes = 0;
  const drive = destination(folder, 'synthetic', (url, init) => {
    const { hostname, pathname, searchParams: q } = new URL(url);
    assert.equal(hostname, 'www.googleapis.com');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer synthetic');
    if (pathname.endsWith(folder))
      return Response.json({
        id: folder,
        shared,
        ownedByMe: true,
        trashed: false,
        mimeType: 'application/vnd.google-apps.folder',
      });
    if (init.method === 'POST') {
      assert.equal(pathname, '/upload/drive/v3/files');
      const parts = init.body.toString().split('--' + init.headers['Content-Type'].split('boundary=')[1]);
      const metadata = JSON.parse(parts[1].split('\r\n\r\n')[1].trim());
      assert.deepEqual(metadata.parents, [folder]);
      assert.equal(parts[2].split('\r\n\r\n')[1], body.toString() + '\r\n');
      saved = { id, shared: false, ownedByMe: true, trashed: false, ...metadata, size: body.length };
      writes++;
      return Response.json(saved);
    }
    if (pathname.endsWith(id)) {
      assert.equal(q.get('alt'), 'media');
      return new Response(body);
    }
    if (!q.get('pageToken')) return Response.json({ nextPageToken: 'second', files: [] });
    return Response.json({ files: saved ? [saved] : [] });
  });
  return { drive, count: () => writes };
}
test('one authenticated upload and readback across paginated folder listings', async () => {
  const { drive, count } = mock();
  const name = 'DevLog-2026-12-26.dlbk';
  await drive.requirePrivateFolder();
  const item = await drive.createOnce(name, body);
  assert.equal(item.private, true);
  assert.deepEqual(await drive.read(item), body);
  await assert.rejects(drive.createOnce(name, body));
  assert.equal(count(), 1);
});
test('sharing changes, wrong file types and untrusted paths are blocked before transfer', async () => {
  const { drive, count } = mock(true);
  await assert.rejects(drive.createOnce('DevLog-2026-12-26.dlbk', body));
  await assert.rejects(drive.createOnce('../name', body));
  await assert.rejects(drive.read({ id, private: false, size: 3 }));
  assert.equal(count(), 0);
});
