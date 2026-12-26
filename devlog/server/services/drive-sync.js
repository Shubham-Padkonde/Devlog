const { timingSafeEqual } = require('node:crypto');
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

function decodeSnapshot(row) {
  if (!datePattern.test(row._id) || row.createdAt.toISOString().slice(0, 10) !== row._id)
    throw Error('Wrong snapshot date');
  if (typeof row.archive !== 'string' || row.archive.length > 12 * 1024 * 1024) throw Error('Bad length');
  const bytes = Buffer.from(row.archive, 'base64');
  if (
    bytes.length <= 36 ||
    bytes.subarray(0, 8).toString() !== 'DevLog/1' ||
    bytes.toString('base64') !== row.archive
  )
    throw Error('Invalid archive');
  return Buffer.from(row.archive, 'ascii');
}

// Reads only the encrypted snapshots. No plaintext database collections or key are needed.
async function syncSnapshots(source, drive, date = new Date()) {
  const day = date.toISOString().slice(0, 10);
  const stamps = await source.dates();
  if (new Set(stamps).size !== stamps.length || stamps.some((s) => !datePattern.test(s) || s > day))
    throw Error('Invalid date index');
  await drive.requirePrivateFolder();
  const files = await drive.files();
  const results = { copied: [], checked: [], failed: [] };
  // Process the newest first and retry missing days even after a partial outage.
  for (const stamp of [...stamps].sort().reverse()) {
    try {
      const name = 'DevLog-' + stamp + '.dlbk';
      const matches = files.filter((file) => file.name === name);
      if (matches.length > 1) throw Error('Ambiguous file');
      const row = await source.get(stamp);
      if (row._id !== stamp) throw Error('Source changed');
      const archive = decodeSnapshot(row);
      let file = matches[0];
      if (!file) {
        await drive.requirePrivateFolder();
        file = await drive.createOnce(name, archive);
      }
      if (file.name !== name || !file.private || file.size !== archive.length) throw Error('Bad metadata');
      const fetched = await drive.read(file);
      if (fetched.length !== archive.length || !timingSafeEqual(archive, fetched))
        throw Error('Corrupt copy');
      if (!matches.length) results.copied.push(stamp);
      results.checked.push(stamp);
    } catch {
      results.failed.push(stamp);
    }
  }
  if (!stamps.includes(day)) results.failed.push(day);
  return results;
}
module.exports = { syncSnapshots };
