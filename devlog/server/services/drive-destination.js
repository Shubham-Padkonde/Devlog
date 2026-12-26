// Scope drive.file. A Google folder ID is fixed at provisioning, never supplied by a visitor.
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const { readFile, writeFile, mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const api = 'https://www.googleapis.com/drive/v3/files';
const upload = 'https://www.googleapis.com/upload/drive/v3/files';
const fields = 'id,name,parents,trashed,shared,ownedByMe,mimeType,size';
async function access(binary, folder, token) {
  if (!/^[A-Za-z0-9_-]{10,150}$/.test(folder)) throw Error('Invalid Drive configuration');
  const directory = await mkdtemp(path.join(tmpdir(), 'devlog-drive-'));
  try {
    const config = path.join(directory, 'rclone.conf');
    const value = JSON.parse(token);
    if (!value.refresh_token) throw Error('Drive authorization missing');
    const contents =
      '[managed]\ntype = drive\nscope = drive.file\nroot_folder_id = ' +
      folder +
      '\ntoken = ' +
      JSON.stringify(value) +
      '\n';
    await writeFile(config, contents, { mode: 0o600, flag: 'wx' });
    // Let the OAuth client refresh its own grant before the short upload session.
    await promisify(execFile)(
      binary,
      ['--config', config, 'lsf', 'managed:', '--max-depth', '1', '--retries', '1'],
      {
        env: { HOME: directory, PATH: process.env.PATH },
        timeout: 40000,
      }
    );
    const line = (await readFile(config, 'utf8')).match(/^token = (.+)$/m);
    const refreshed = JSON.parse(line[1]);
    if (!refreshed.access_token) throw Error('Drive authentication failed');
    return refreshed.access_token;
  } catch {
    throw Error('Drive authentication failed');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function destination(folder, bearer, request = fetch) {
  if (!/^[A-Za-z0-9_-]{10,150}$/.test(folder)) throw Error('Invalid folder');
  const query = (url, params) => url + '?' + new URLSearchParams(params);
  const send = async (url, options = {}) => {
    const result = await request(url, {
      ...options,
      signal: AbortSignal.timeout(30000),
      redirect: 'error',
      headers: { ...options.headers, Authorization: 'Bearer ' + bearer },
    });
    if (!result.ok) throw Error('Drive request failed');
    return result;
  };
  const privateItem = (item) => item.shared === false && item.ownedByMe === true && item.trashed === false;
  const validId = (id) => {
    if (!/^[A-Za-z0-9_-]{10,150}$/.test(id)) throw Error('Invalid Drive item');
    return id;
  };
  const info = (file) => ({
    id: validId(file.id),
    name: file.name,
    size: Number(file.size),
    private:
      privateItem(file) && file.parents?.includes(folder) && file.mimeType === 'application/octet-stream',
  });
  const requirePrivateFolder = async () => {
    const meta = await (await send(query(api + '/' + folder, { fields }))).json();
    if (!privateItem(meta) || meta.id !== folder || meta.mimeType !== 'application/vnd.google-apps.folder')
      throw Error('Private folder required');
  };
  async function files() {
    const list = [];
    let pageToken;
    do {
      const url = query(api, {
        q: "'" + folder + "' in parents and trashed = false",
        fields: 'nextPageToken,files(' + fields + ')',
        pageSize: '1000',
        ...(pageToken ? { pageToken } : {}),
      });
      const page = await (await send(url)).json();
      for (const item of page.files)
        if (/^DevLog-\d{4}-\d{2}-\d{2}\.dlbk$/.test(item.name)) list.push(info(item));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return list;
  }
  async function createOnce(name, bytes) {
    if (!/^DevLog-\d{4}-\d{2}-\d{2}\.dlbk$/.test(name)) throw Error('Invalid file name');
    if ((await files()).some((f) => f.name === name)) throw Error('Already exists');
    await requirePrivateFolder();
    const boundary = 'devlog-' + randomUUID();
    const metadata = JSON.stringify({ name, parents: [folder], mimeType: 'application/octet-stream' });
    const body = Buffer.concat([
      Buffer.from(
        '--' +
          boundary +
          '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
          metadata +
          '\r\n--' +
          boundary +
          '\r\nContent-Type: application/octet-stream\r\n\r\n'
      ),
      bytes,
      Buffer.from('\r\n--' + boundary + '--\r\n'),
    ]);
    const res = await send(query(upload, { uploadType: 'multipart', fields }), {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
      body,
    });
    return info(await res.json());
  }
  async function read(file) {
    if (!file.private || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > 12 * 1024 * 1024)
      throw Error('Bad metadata');
    const response = await send(query(api + '/' + validId(file.id), { alt: 'media' }));
    return Buffer.from(await response.arrayBuffer());
  }
  return { files, requirePrivateFolder, createOnce, read };
}
module.exports = { access, destination };
