// Only loaded by the disposable demo and browser fixtures. Excluded from the web image.
const { signIn } = require('./routes/auth');
const User = require('./models/User');
module.exports = (id) => (app) => {
  app.use('/api/auth/me', (_req, res, next) => {
    res.set('X-DevLog-Demo', '1');
    next();
  });
  app.post('/api/demo', async (_req, res) => signIn(res, await User.findById(id)));
};
