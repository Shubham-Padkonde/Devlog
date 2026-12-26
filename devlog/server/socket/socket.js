const { parseCookie } = require('cookie');
const { sessionUser } = require('../middleware/verifyToken');

function initSocket(io) {
  io.use(async (socket, next) => {
    try {
      const token = parseCookie(socket.request.headers.cookie || '').devlog;
      const { user, expires } = await sessionUser(token);
      socket.data.userId = user.id;
      socket.data.expires = expires;
      next();
    } catch {
      next(new Error('Sign in required'));
    }
  });
  io.on('connection', (socket) => {
    socket.join('user:' + socket.data.userId);
    const timer = setTimeout(() => socket.disconnect(true), socket.data.expires - Date.now());
    socket.on('disconnect', () => clearTimeout(timer));
  });
}
module.exports = { initSocket };
