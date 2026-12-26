const { createServer } = require('node:http');

const preview = 'https://devlog-workspace-sp.onrender.com';
const primary = 'https://devlog-ndbq.onrender.com';

function legacyRedirect(hostname) {
  return redirect(hostname, primary, preview);
}

function previewRedirect(hostname) {
  return redirect(hostname, preview, primary);
}

function redirect(hostname, source, destination) {
  if (hostname !== new URL(source).hostname) throw Error('Invalid configuration for RENDER_EXTERNAL_HOSTNAME');
  return createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const path = req.url.split('?')[0];
    // The preview's Render probe checks this listener, not the destination app.
    if (source === preview && path === '/api/health' && ['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'redirect' }));
    }
    // Never forward API requests or writes to a different origin.
    if (!['GET', 'HEAD'].includes(req.method) || /^\/(api|socket\.io)(\/|$)/i.test(path)) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'unavailable', message: 'The DevLog API has moved.' }));
    }
    // Only keep public auth routes. An explicit empty fragment prevents browsers
    // from carrying an old URL fragment (e.g. an invitation token) across origins.
    const route = path === '/register' || path === '/login' ? path : '/';
    res.writeHead(302, { Location: destination + route + '#' });
    res.end();
  });
}

module.exports = { legacyRedirect, previewRedirect };
