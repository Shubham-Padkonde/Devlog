const { createServer } = require('node:http');

const preview = 'https://devlog-workspace-sp.onrender.com';

function legacyRedirect(hostname) {
  if (hostname !== 'devlog-ndbq.onrender.com') {
    throw Error('Invalid configuration for RENDER_EXTERNAL_HOSTNAME');
  }
  return createServer((req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const path = req.url.split('?')[0];
    // The preview has its own empty database. Never replay API requests or writes.
    if (!['GET', 'HEAD'].includes(req.method) || /^\/(api|socket\.io)(\/|$)/i.test(path)) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ status: 'unavailable', message: 'The original DevLog API is offline.' }));
    }
    // Only keep public auth routes. An explicit empty fragment prevents browsers
    // from carrying an old URL fragment (e.g. an invitation token) across origins.
    const route = path === '/register' || path === '/login' ? path : '/';
    res.writeHead(302, { Location: preview + route + '#' });
    res.end();
  });
}

module.exports = { legacyRedirect };
