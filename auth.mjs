import { argon2, createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const hashArgon = promisify(argon2);
const hashLegacy = promisify(scrypt);
const minute = 60_000;
const otpTTL = 5 * minute;
const cooldown = minute;
const accessTTL = 15 * minute;
const refreshTTL = 7 * 24 * 60 * minute;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const digest = token => createHash('sha256').update(token).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const publicUser = ({ id, email, name, role }) => ({ id, email, name, role });
const notice = 'If eligible, you’ll receive a verification code.';
const commonPasswords = new Set(['password123', 'password123!', 'password1!', 'qwerty12345', 'welcome123!', 'admin12345!', 'letmein123!']);

export function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const [local, domain, extra] = email.split('@');
  if (extra !== undefined || local.length > 64 || !domain || domain.length > 253) return '';
  if (!local.split('.').every(atom => /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/.test(atom))) return '';
  const labels = domain.split('.');
  const tld = labels.pop();
  if (!labels.length || !/^[a-z]{2,63}$/.test(tld) || !labels.every(label =>
    label.length <= 63 && /^[a-z0-9-]+$/.test(label) && !label.startsWith('-') && !label.endsWith('-'))) return '';
  return email.length <= 254 ? email : '';
}

function securePassword(password) {
  if (typeof password !== 'string' || password.length < 10 || password.length > 160 ||
      !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password) ||
      commonPasswords.has(password.toLowerCase())) fail(400, 'Use 10–160 characters with uppercase, lowercase, a number and a symbol.');
}

async function hashPassword(password, salt = randomBytes(16)) {
  const key = await hashArgon('argon2id', { message: Buffer.from(password), nonce: salt, tagLength: 32, memory: 19456, passes: 2, parallelism: 1 });
  return 'argon2id:' + salt.toString('hex') + ':' + key.toString('hex');
}
async function verifyPassword(password, encoded) {
  const fields = encoded.split(':');
  const candidate = fields[0] === 'argon2id' ? await hashPassword(password, Buffer.from(fields[1], 'hex')) :
    fields[0] + ':' + (await hashLegacy(password, fields[0], 64)).toString('hex');
  return timingSafeEqual(Buffer.from(candidate), Buffer.from(encoded));
}

export async function checkPasswordBreach(password) {
  const hash = createHash('sha1').update(password).digest('hex').toUpperCase();
  let response;
  try {
    response = await fetch('https://api.pwnedpasswords.com/range/' + hash.slice(0, 5), {
      redirect: 'error', signal: AbortSignal.timeout(5000), headers: { 'Add-Padding': 'true' }
    });
    if (!response.ok) throw new Error();
    const range = await response.text();
    const suffix = hash.slice(5);
    if (range.split(/\r?\n/).some(line => line.startsWith(suffix + ':') && Number(line.slice(36)) > 0)) {
      return true;
    }
    if (!/^[A-F0-9]{35}:\d+/m.test(range)) throw new Error();
    return false;
  } catch { fail(503, 'Password screening is temporarily unavailable.'); }
}

export function verificationMailer(env) {
  if (env.RESEND_API_KEY && env.OTP_FROM) return async (email, code) => {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: env.OTP_FROM, to: [email], subject: 'Your Krikbuzz Live verification code',
        text: 'Your verification code is ' + code + '. It expires in five minutes.',
        html: '<p>Your Krikbuzz Live verification code is</p><p><strong>' + code + '</strong></p><p>It expires in five minutes.</p>'
      })
    });
    if (!response.ok) throw new Error('Verification delivery failed');
  };
  if (env.NODE_ENV === 'development') return async (_email, code) => { console.info('Development verification code', code); };
  return null;
}

export async function createAuth(db, { secret, mail, secure = true, legacyDemo = false, screenPassword = async () => false, now = Date.now }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS signup_challenges (
      email TEXT NOT NULL, purpose TEXT NOT NULL, name TEXT, password TEXT, mac TEXT, expires INTEGER, attempts INTEGER,
      PRIMARY KEY(email,purpose)
    );
    CREATE TABLE IF NOT EXISTS otp_sends (email TEXT NOT NULL, ip TEXT NOT NULL, sent INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS otp_email_time ON otp_sends(email,sent);
    CREATE INDEX IF NOT EXISTS otp_ip_time ON otp_sends(ip,sent);
    CREATE TABLE IF NOT EXISTS auth_refresh (
      digest TEXT PRIMARY KEY, user INTEGER NOT NULL, family TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS auth_refresh_family ON auth_refresh(family);
    CREATE TABLE IF NOT EXISTS auth_access (digest TEXT PRIMARY KEY, user INTEGER NOT NULL, family TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS auth_access_family ON auth_access(family);
  `);
  if (!db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'verified')) {
    db.exec('ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0');
  }
  const query = sql => db.prepare(sql);
  const account = email => query('SELECT * FROM users WHERE email=?').get(email);
  const userById = id => query('SELECT * FROM users WHERE id=?').get(id);
  const challenge = (email, purpose) => query('SELECT * FROM signup_challenges WHERE email=? AND purpose=?').get(email, purpose);
  const mac = (email, purpose, code, ticket) => createHmac('sha256', secret).update(JSON.stringify([email, purpose, code, ticket])).digest('hex');
  const dummyHash = await hashPassword(token());
  function atomic(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function blockedSend(email, ip, time) {
    query('DELETE FROM otp_sends WHERE sent<=?').run(time - 60 * minute);
    const { count, last } = query('SELECT COUNT(*) AS count,MAX(sent) AS last FROM otp_sends WHERE email=? AND sent>?').get(email, time - 15 * minute);
    const { count: ipCount } = query('SELECT COUNT(*) AS count FROM otp_sends WHERE ip=?').get(ip);
    if (count >= 3 || ipCount >= 10 || (last && time - last < cooldown)) fail(429, 'Wait before requesting another code.');
    query('INSERT INTO otp_sends VALUES (?,?,?)').run(email, ip, time);
  }
  async function requestCode(input, ip, mode, ticket = token()) {
    const email = normalizeEmail(input.email);
    if (!email) fail(400, 'Enter a valid email address.');
    const signup = mode === 'signup';
    const purpose = mode === 'reset' ? 'reset' : 'signup';
    const name = typeof (input.name ?? input.username) === 'string' ? (input.name ?? input.username).trim() : '';
    if (signup && (!name || name.length > 40 || /[<>\p{Cc}]/u.test(name))) fail(400, 'Enter a name up to 40 characters.');
    if (signup) {
      securePassword(input.password);
      if (await screenPassword(input.password)) fail(400, 'Choose a password that has not appeared in a known breach.');
    }
    if (!mail) fail(503, 'Email verification is temporarily unavailable.');
    const password = signup ? await hashPassword(input.password) : null;
    const code = String(randomInt(100000, 1000000));
    const time = now();
    const shouldSend = atomic(() => {
      query('DELETE FROM signup_challenges WHERE expires<=? AND email<>?').run(time, email);
      blockedSend(email, ip, time);
      const user = account(email);
      const pending = challenge(email, purpose);
      if (purpose === 'reset' ? !user?.verified : user?.verified || (!signup && !pending && !user)) return false;
      const candidateName = user?.name ?? (signup ? name : pending?.name);
      const candidatePassword = user?.password ?? (signup ? password : pending?.password);
      query('INSERT OR REPLACE INTO signup_challenges VALUES (?,?,?,?,?,?,0)')
        .run(email, purpose, candidateName ?? null, candidatePassword ?? null, mac(email, purpose, code, ticket), time + otpTTL);
      return true;
    });
    if (shouldSend) void Promise.resolve().then(() => mail(email, code)).catch(() => console.error(JSON.stringify({ level: 'error', event: 'verification_delivery_failed' })));
    return { ticket, message: notice, expiresIn: otpTTL / 1000, resendIn: cooldown / 1000 };
  }
  function revoke(family) {
    query('DELETE FROM auth_access WHERE family=?').run(family);
    query('DELETE FROM auth_refresh WHERE family=?').run(family);
  }
  function issue(user, family = token(), expires = now() + refreshTTL) {
    const access = token();
    const refresh = token();
    query('DELETE FROM auth_access WHERE expires<=?').run(now());
    query('DELETE FROM auth_refresh WHERE expires<=?').run(now());
    query('INSERT INTO auth_access VALUES (?,?,?,?)').run(digest(access), user.id, family, now() + accessTTL);
    query('INSERT INTO auth_refresh VALUES (?,?,?,?,0)').run(digest(refresh), user.id, family, expires);
    return { access, refresh, user: publicUser(user), expires };
  }
  function readCookie(req, name) {
    const value = req.headers.cookie?.split(/;\s*/).find(entry => entry.startsWith(name + '='))?.slice(name.length + 1);
    return tokenPattern.test(value ?? '') ? value : null;
  }
  function cookies(res, result) {
    const attrs = '; Path=/; HttpOnly; SameSite=Lax' + (secure ? '; Secure' : '');
    res.setHeader('set-cookie', [
      'krikbuzz_session=' + (result?.access ?? '') + attrs + '; Max-Age=' + (result ? accessTTL / 1000 : 0),
      'krikbuzz_refresh=' + (result?.refresh ?? '') + attrs + '; Max-Age=' + (result ? Math.max(0, Math.floor((result.expires - now()) / 1000)) : 0)
    ]);
  }
  async function verify(input, reset = false, ticket = null) {
    const purpose = reset ? 'reset' : 'signup';
    const email = normalizeEmail(input.email);
    if (!email || typeof input.code !== 'string' || !/^\d{6}$/.test(input.code)) fail(400, 'Enter a valid email and six-digit code.');
    if (reset) {
      securePassword(input.password);
      if (await screenPassword(input.password)) fail(400, 'Choose a password that has not appeared in a known breach.');
    }
    const replacement = reset ? await hashPassword(input.password) : null;
    const result = atomic(() => {
      const row = challenge(email, purpose);
      const dummy = mac(email, purpose, '000000', null);
      const match = timingSafeEqual(Buffer.from(row?.mac ?? dummy, 'hex'), Buffer.from(mac(email, purpose, input.code, ticket), 'hex'));
      if (!tokenPattern.test(ticket ?? '') || !row || row.expires <= now() || row.attempts >= 5) return null;
      if (!match) {
        query('UPDATE signup_challenges SET attempts=attempts+1 WHERE email=? AND purpose=?').run(email, purpose);
        return null;
      }
      const user = account(email);
      if (reset && !user?.verified || !reset && user?.verified) return null;
      query('DELETE FROM signup_challenges WHERE email=? AND purpose=?').run(email, purpose);
      if (reset) {
        query('UPDATE users SET password=? WHERE id=?').run(replacement, user.id);
        query('DELETE FROM auth_access WHERE user=?').run(user.id);
        query('DELETE FROM auth_refresh WHERE user=?').run(user.id);
        return { ok: true };
      }
      if (user) query('UPDATE users SET verified=1 WHERE id=?').run(user.id);
      else query("INSERT INTO users(email,name,password,role,verified) VALUES (?,?,?,'fan',1)").run(email, row.name, row.password);
      return issue(account(email));
    });
    if (!result) fail(401, 'The verification code is invalid or expired.');
    return result;
  }
  async function login(input) {
    const email = normalizeEmail(input.email);
    const password = typeof input.password === 'string' && input.password.length <= 160 ? input.password : '';
    const user = email ? account(email) : null;
    const valid = await verifyPassword(password, user?.password ?? dummyHash);
    if (!valid || !user || (!legacyDemo && !user.verified)) fail(401, 'Email or password is incorrect, or verification is required.');
    const replacement = user.password.startsWith('argon2id:') ? null : await hashPassword(password);
    return atomic(() => {
      const current = userById(user.id);
      if (!current || current.password !== user.password) fail(401, 'Email or password is incorrect, or verification is required.');
      if (replacement) query('UPDATE users SET password=? WHERE id=?').run(replacement, user.id);
      return issue(current);
    });
  }
  function authenticate(req) {
    const access = readCookie(req, 'krikbuzz_session');
    if (!access) return null;
    return query('SELECT users.* FROM auth_access JOIN users ON auth_access.user=users.id WHERE digest=? AND expires>? AND verified=1')
      .get(digest(access), now());
  }
  function refresh(req) {
    const raw = readCookie(req, 'krikbuzz_refresh');
    const result = raw && atomic(() => {
      const row = query('SELECT * FROM auth_refresh WHERE digest=?').get(digest(raw));
      if (!row || row.expires <= now()) return null;
      if (row.used) {
        revoke(row.family);
        return null;
      }
      query('UPDATE auth_refresh SET used=1 WHERE digest=?').run(row.digest);
      query('DELETE FROM auth_access WHERE family=?').run(row.family);
      return issue(userById(row.user), row.family, row.expires);
    });
    if (!result) fail(401, 'Sign in to continue.');
    return result;
  }
  function logout(req) {
    const raw = readCookie(req, 'krikbuzz_refresh');
    const access = readCookie(req, 'krikbuzz_session');
    const row = raw && query('SELECT family FROM auth_refresh WHERE digest=?').get(digest(raw)) ||
      access && query('SELECT family FROM auth_access WHERE digest=?').get(digest(access));
    if (row) atomic(() => revoke(row.family));
  }
  return { requestCode, verify, readCookie, login, authenticate, refresh, logout, cookies, hashPassword };
}
