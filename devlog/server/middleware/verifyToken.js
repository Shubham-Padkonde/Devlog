const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { fail } = require('../services/access');

async function sessionUser(token) {
  let data;
  try {
    data = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    fail(401, 'Please sign in.');
  }
  const user = await User.findById(data.sub);
  if (!user || data.v !== user.sessionVersion) fail(401, 'Session expired.');
  return { user, expires: data.exp * 1000 };
}

async function verify(req, res, next) {
  req.user = (await sessionUser(req.cookies.devlog)).user;
  next();
}
module.exports = { verify, sessionUser };
