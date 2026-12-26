// The existing Render service runs npm install from devlog/server.
// Other environments (including Docker) build the client separately.
if (process.env.DEVLOG_BUILD_CLIENT === '1') {
  const { execFileSync } = require('node:child_process');
  const { resolve } = require('node:path');
  const client = resolve(__dirname, '../client');
  const { PATH, HOME, TMPDIR, NODE_EXTRA_CA_CERTS } = process.env;
  const options = {
    cwd: client,
    stdio: 'inherit',
    // Do not forward API keys, database credentials or signing keys to Vite.
    env: { PATH, HOME, TMPDIR, NODE_EXTRA_CA_CERTS, NODE_ENV: 'production' },
  };
  const npm = (args, env = options.env) =>
    execFileSync(process.execPath, [process.env.npm_execpath, ...args], { ...options, env });
  const proxies = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => /^(https?|no)_proxy$/i.test(key))
  );
  npm(['ci', '--include=dev', '--no-audit', '--no-fund'], { ...options.env, ...proxies });
  npm(['run', 'build']);
  require('node:fs').accessSync(resolve(client, 'dist/index.html'));
}

// Use a separate environment so the downloader never receives credentials.
if (process.env.DEVLOG_DRIVE_FOLDER_ID && process.env.DEVLOG_BUILD_CLIENT === '1') {
  const { PATH, HOME, TMPDIR, HTTPS_PROXY, https_proxy, NO_PROXY, no_proxy } = process.env;
  require('node:child_process').execFileSync('bash', ['install-rclone.sh'], {
    cwd: __dirname,
    env: { PATH, HOME, TMPDIR, HTTPS_PROXY, https_proxy, NO_PROXY, no_proxy },
    stdio: 'inherit',
  });
}
