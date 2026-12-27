const mongoose = require('mongoose');
const argon2 = require('argon2');
const bcrypt = require('bcryptjs');

const schema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String, required: true, select: false },
    avatar: { type: String, default: '' },
    inboxPreferences: { type: mongoose.Schema.Types.Mixed, select: false },
    sessionVersion: { type: Number, default: 0 },
  },
  { timestamps: true }
);

schema.pre('save', async function () {
  if (this.isModified('password')) {
    this.password = await argon2.hash(this.password, {
      type: argon2.argon2id,
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
  }
});

schema.methods.verifyPassword = async function (input) {
  if (this.password.startsWith('$argon2id$')) return argon2.verify(this.password, input);
  if (!(await bcrypt.compare(input, this.password))) return false;
  this.password = input;
  await this.save();
  return true;
};

schema.methods.toPublic = function () {
  const { _id, name, email, avatar } = this;
  return { _id, name, email, avatar };
};
module.exports = mongoose.model('User', schema);
