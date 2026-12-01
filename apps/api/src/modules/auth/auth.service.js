import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { AppError, unauthenticated } from '../../lib/errors.js';

const BCRYPT_COST = 10;
// Used to burn roughly the same time when the email does not exist.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_COST);

export function createAuthService({ models, db, config }) {
  const { User } = models;
  const { secret, ttl } = config.jwt;

  async function register({ email, password, name, role, shopName }) {
    const passwordHash = await bcrypt.hash(password, BCRYPT_COST);
    return db.withTransaction(async (transaction) => {
      if (await User.findOne({ where: { email }, transaction })) {
        throw new AppError(409, 'EMAIL_TAKEN', 'Email is already registered');
      }
      try {
        return await User.create(
          { email, passwordHash, name, role, shopName: role === 'SELLER' ? shopName : null },
          { transaction },
        );
      } catch (err) {
        if (err.name === 'SequelizeUniqueConstraintError') {
          throw new AppError(409, 'EMAIL_TAKEN', 'Email is already registered');
        }
        throw err;
      }
    });
  }

  async function login({ email, password }) {
    const user = await User.findOne({ where: { email } });
    const ok = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_HASH);
    if (!user || !ok) {
      throw unauthenticated('Invalid email or password', 'INVALID_CREDENTIALS');
    }
    return user;
  }

  async function getById(id) {
    return User.findByPk(id);
  }

  function issueToken(user) {
    return jwt.sign({ role: user.role }, secret, {
      subject: String(user.id),
      expiresIn: ttl,
      algorithm: 'HS256',
    });
  }

  // Returns { id, role } or null. Never throws: an invalid token just means "anonymous".
  function verifyToken(token) {
    try {
      const payload = jwt.verify(token, secret, { algorithms: ['HS256'] });
      const id = Number(payload.sub);
      if (!Number.isSafeInteger(id) || id <= 0 || typeof payload.role !== 'string') return null;
      return { id, role: payload.role };
    } catch {
      return null;
    }
  }

  return { register, login, getById, issueToken, verifyToken };
}
