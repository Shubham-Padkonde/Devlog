const router = require('express').Router();
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const User = require('../models/User');
const { verify } = require('../middleware/verifyToken');
const { name, fail } = require('../services/access');

const credentials = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(1).max(256),
});
const options = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production' || process.env.SECURE_COOKIES === 'true',
  sameSite: 'lax',
  path: '/',
};

function signIn(res, user) {
  const token = jwt.sign({ sub: String(user._id), v: user.sessionVersion }, process.env.JWT_SECRET, {
    expiresIn: '8h',
  });
  res.cookie('devlog', token, { ...options, maxAge: 8 * 3600 * 1000 });
  res.json({ user: user.toPublic() });
}

router.post('/register', async (req, res) => {
  const body = credentials.extend({ name, password: credentials.shape.password.min(8) }).parse(req.body);
  const user = await User.create(body);
  signIn(res.status(201), user);
});
router.post('/login', async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const user = await User.findOne({ email }).select('+password');
  if (!user || !(await user.verifyPassword(password))) fail(401, 'Incorrect email or password.');
  signIn(res, user);
});
router.post('/logout', verify, async (req, res) => {
  await User.updateOne({ _id: req.user._id }, { $inc: { sessionVersion: 1 } });
  req.io.in('user:' + req.user._id).disconnectSockets(true);
  res.clearCookie('devlog', options).sendStatus(204);
});
router.get('/me', verify, (req, res) => res.json({ user: req.user.toPublic() }));

module.exports = { router, signIn };
