import { asStore } from './database.mjs';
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
  const providers = [];
  const from = env.OTP_FROM ?? '';
  const sender = from.includes('<') ? from.slice(from.lastIndexOf('<') + 1).replace(/>$/, '').trim() : from;
  const post = async (url, headers, body) => {
    const result = await fetch(url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!result.ok) throw new Error('Verification provider rejected the request.');
  };
  if (env.RESEND_API_KEY && from) providers.push((email, message) => post('https://api.resend.com/emails',
    { authorization: 'Bearer ' + env.RESEND_API_KEY }, { from, to: [email], ...message }));
  if (env.BREVO_API_KEY && from) providers.push((email, message) => post('https://api.brevo.com/v3/smtp/email',
    { 'api-key': env.BREVO_API_KEY }, {
      sender: { email: sender, name: 'Krikbuzz Live' }, to: [{ email }],
      subject: message.subject, textContent: message.text, htmlContent: message.html
    }));
  if (env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASSWORD && from) {
    let smtp;
    providers.push(async (email, message) => {
      if (!smtp) {
        const { default: nodemailer } = await import('nodemailer');
        const port = Number(env.SMTP_PORT || 587);
        smtp = nodemailer.createTransport({
          host: env.SMTP_HOST, port, secure: port === 465, requireTLS: port !== 465,
          connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000,
          auth: { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }
        });
      }
      const sent = await smtp.sendMail({ from, to: email, ...message });
      if (!sent.accepted?.length) throw new Error('SMTP did not accept the recipient.');
    });
  }
  if (providers.length) return Object.assign(async (email, code) => {
    const message = {
      subject: 'Your Krikbuzz Live verification code',
      text: 'Your verification code is ' + code + '. It expires in five minutes.',
      html: '<p>Your Krikbuzz Live verification code is</p><p><strong>' + code + '</strong></p><p>It expires in five minutes.</p>'
    };
    for (const send of providers) {
      try { await send(email, message); return; }
      catch { /* A configured secondary transport can retry the same code. */ }
    }
    throw new Error('All configured verification providers failed.');
  }, { transport: 'email' });
  if (env.NODE_ENV === 'development') return Object.assign(async (_email, code) => {
    console.info('Development verification code', code);
  }, { transport: 'console' });
  return null;
}

export async function createAuth(database, { secret, mail, cache, secure = true, sameSite = 'Lax', cookieDomain, legacyDemo = false, screenPassword = async () => false, now = Date.now }) {
  const db = asStore(database);
  if (db.dialect === 'postgres') await db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, email TEXT UNIQUE, name TEXT,
      password TEXT, role TEXT, verified INTEGER NOT NULL DEFAULT 0
    );
  `);
  await db.exec(`
    CREATE TABLE IF NOT EXISTS signup_challenges (
      email TEXT NOT NULL, purpose TEXT NOT NULL, name TEXT, password TEXT, mac TEXT, expires BIGINT, attempts INTEGER,
      PRIMARY KEY(email,purpose)
    );
    CREATE TABLE IF NOT EXISTS otp_sends (email TEXT NOT NULL, ip TEXT NOT NULL, sent BIGINT NOT NULL);
    CREATE INDEX IF NOT EXISTS otp_email_time ON otp_sends(email,sent);
    CREATE INDEX IF NOT EXISTS otp_ip_time ON otp_sends(ip,sent);
    CREATE TABLE IF NOT EXISTS auth_refresh (
      digest TEXT PRIMARY KEY, "user" BIGINT NOT NULL, family TEXT NOT NULL, expires BIGINT NOT NULL, used INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS auth_refresh_family ON auth_refresh(family);
    CREATE TABLE IF NOT EXISTS auth_access (digest TEXT PRIMARY KEY, "user" BIGINT NOT NULL, family TEXT NOT NULL, expires BIGINT NOT NULL);
    CREATE INDEX IF NOT EXISTS auth_access_family ON auth_access(family);
  `);
  if (db.dialect === 'sqlite' && !(await db.prepare('PRAGMA table_info(users)').all()).some(column => column.name === 'verified')) {
    await db.exec('ALTER TABLE users ADD COLUMN verified INTEGER NOT NULL DEFAULT 0');
  }
  const query = sql => db.prepare(sql);
  const account = email => query('SELECT * FROM users WHERE email=?').get(email);
  const userById = id => query('SELECT * FROM users WHERE id=?').get(id);
  const challenge = (email, purpose) => query('SELECT * FROM signup_challenges WHERE email=? AND purpose=?').get(email, purpose);
  const mac = (email, purpose, code, ticket) => createHmac('sha256', secret).update(JSON.stringify([email, purpose, code, ticket])).digest('hex');
  const dummyHash = await hashPassword(token());
  async function blockedSend(email, ip, time) {
    await query('DELETE FROM otp_sends WHERE sent<=?').run(time - 60 * minute);
    if (db.dialect === 'postgres') {
      // The same address and email must serialize across pool connections.
      await query("SELECT pg_advisory_xact_lock(hashtext('otp-ip:' || ?))").get(ip);
      await query("SELECT pg_advisory_xact_lock(hashtext('otp-email:' || ?))").get(email);
    }
    const { count, last } = await query('SELECT COUNT(*) AS count,MAX(sent) AS last FROM otp_sends WHERE email=? AND sent>?').get(email, time - 15 * minute);
    const { count: ipCount } = await query('SELECT COUNT(*) AS count FROM otp_sends WHERE ip=?').get(ip);
    if (count >= 3 || ipCount >= 10 || (last && time - last < cooldown)) fail(429, 'Wait before requesting another code.');
    await query('INSERT INTO otp_sends VALUES (?,?,?)').run(email, ip, time);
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
    }
    if (!mail) fail(503, 'Verification emails are temporarily unavailable.');
    if (signup) {
      if (await screenPassword(input.password)) fail(400, 'Choose a password that has not appeared in a known breach.');
    }
    const password = signup ? await hashPassword(input.password) : null;
    const code = String(randomInt(100000, 1000000));
    const time = now();
    const challengeKey = email + ':' + purpose;
    const signature = mac(email, purpose, code, ticket);
    const shouldSend = await db.transaction(async () => {
      await query('DELETE FROM signup_challenges WHERE expires<=? AND email<>?').run(time, email);
      await blockedSend(email, ip, time);
      const user = await account(email);
      const pending = await challenge(email, purpose);
      if (purpose === 'reset' ? !user?.verified : user?.verified || (!signup && !pending && !user)) return false;
      const candidateName = user?.name ?? (signup ? name : pending?.name);
      const candidatePassword = user?.password ?? (signup ? password : pending?.password);
      await query(`INSERT INTO signup_challenges VALUES (?,?,?,?,?,?,0)
        ON CONFLICT(email,purpose) DO UPDATE SET name=excluded.name,password=excluded.password,mac=excluded.mac,expires=excluded.expires,attempts=0`)
        .run(email, purpose, candidateName ?? null, candidatePassword ?? null, signature, time + otpTTL);
      return true;
    });
    if (shouldSend) {
      void cache?.set('otp', challengeKey, signature, otpTTL / 1000);
      try { await mail(email, code); }
      catch {
        console.error(JSON.stringify({ level: 'error', event: 'verification_delivery_failed' }));
        fail(503, 'The email provider could not accept the verification code. Try again in a minute.');
      }
    }
    return { ticket, message: notice, delivery: mail.transport ?? 'email', expiresIn: otpTTL / 1000, resendIn: cooldown / 1000 };
  }
  async function revoke(family) {
    await query('DELETE FROM auth_access WHERE family=?').run(family);
    await query('DELETE FROM auth_refresh WHERE family=?').run(family);
  }
  async function issue(user, family = token(), expires = now() + refreshTTL) {
    const access = token();
    const refresh = token();
    await query('DELETE FROM auth_access WHERE expires<=?').run(now());
    await query('DELETE FROM auth_refresh WHERE expires<=?').run(now());
    await query('INSERT INTO auth_access VALUES (?,?,?,?)').run(digest(access), user.id, family, now() + accessTTL);
    await query('INSERT INTO auth_refresh VALUES (?,?,?,?,0)').run(digest(refresh), user.id, family, expires);
    return { access, refresh, user: publicUser(user), expires };
  }
  function readCookie(req, name) {
    const value = req.headers.cookie?.split(/;\s*/).find(entry => entry.startsWith(name + '='))?.slice(name.length + 1);
    return tokenPattern.test(value ?? '') ? value : null;
  }
  function cookies(res, result) {
    const attrs = '; Path=/; HttpOnly; SameSite=' + sameSite + (secure ? '; Secure' : '') + (cookieDomain ? '; Domain=' + cookieDomain : '');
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
    const challengeKey = email + ':' + purpose;
    const hot = await cache?.get('otp', challengeKey);
    const result = await db.transaction(async () => {
      const row = await query('SELECT * FROM signup_challenges WHERE email=? AND purpose=?' +
        (db.dialect === 'postgres' ? ' FOR UPDATE' : '')).get(email, purpose);
      const dummy = mac(email, purpose, '000000', null);
      const match = timingSafeEqual(Buffer.from(row?.mac && row.mac === hot ? hot : row?.mac ?? dummy, 'hex'), Buffer.from(mac(email, purpose, input.code, ticket), 'hex'));
      if (!tokenPattern.test(ticket ?? '') || !row || row.expires <= now() || row.attempts >= 5) return null;
      if (!match) {
        await query('UPDATE signup_challenges SET attempts=attempts+1 WHERE email=? AND purpose=?').run(email, purpose);
        return null;
      }
      const user = await account(email);
      if (reset && !user?.verified || !reset && user?.verified) return null;
      await query('DELETE FROM signup_challenges WHERE email=? AND purpose=?').run(email, purpose);
      if (reset) {
        await query('UPDATE users SET password=? WHERE id=?').run(replacement, user.id);
        await query('DELETE FROM auth_access WHERE "user"=?').run(user.id);
        await query('DELETE FROM auth_refresh WHERE "user"=?').run(user.id);
        return { ok: true };
      }
      if (user) await query('UPDATE users SET verified=1 WHERE id=?').run(user.id);
      else await query("INSERT INTO users(email,name,password,role,verified) VALUES (?,?,?,'fan',1)").run(email, row.name, row.password);
      return issue(await account(email));
    });
    if (!result) fail(401, 'The verification code is invalid or expired.');
    void cache?.delete('otp', challengeKey);
    return result;
  }
  async function login(input) {
    const email = normalizeEmail(input.email);
    const password = typeof input.password === 'string' && input.password.length <= 160 ? input.password : '';
    const user = email ? await account(email) : null;
    const valid = await verifyPassword(password, user?.password ?? dummyHash);
    if (!valid || !user || (!legacyDemo && !user.verified)) fail(401, 'Email or password is incorrect, or verification is required.');
    const replacement = user.password.startsWith('argon2id:') ? null : await hashPassword(password);
    return db.transaction(async () => {
      const current = await userById(user.id);
      if (!current || current.password !== user.password) fail(401, 'Email or password is incorrect, or verification is required.');
      if (replacement) await query('UPDATE users SET password=? WHERE id=?').run(replacement, user.id);
      return issue(current);
    });
  }
  async function authenticate(req) {
    const access = accessToken(req);
    if (!access) return null;
    return query('SELECT users.* FROM auth_access JOIN users ON auth_access."user"=users.id WHERE digest=? AND expires>? AND verified=1')
      .get(digest(access), now());
  }
  function accessToken(req) {
    const authorization = req.headers.authorization;
    return authorization === undefined ? readCookie(req, 'krikbuzz_session') :
      /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization)?.[1];
  }
  async function refresh(req) {
    const raw = readCookie(req, 'krikbuzz_refresh');
    const result = raw && await db.transaction(async () => {
      const row = await query('SELECT * FROM auth_refresh WHERE digest=?' + (db.dialect === 'postgres' ? ' FOR UPDATE' : '')).get(digest(raw));
      if (!row || row.expires <= now()) return null;
      if (row.used) {
        await revoke(row.family);
        return null;
      }
      await query('UPDATE auth_refresh SET used=1 WHERE digest=?').run(row.digest);
      await query('DELETE FROM auth_access WHERE family=?').run(row.family);
      return issue(await userById(row.user), row.family, row.expires);
    });
    if (!result) fail(401, 'Sign in to continue.');
    return result;
  }
  async function logout(req) {
    const raw = req.headers.authorization === undefined ? readCookie(req, 'krikbuzz_refresh') : null;
    const access = accessToken(req);
    const row = raw && await query('SELECT family FROM auth_refresh WHERE digest=?').get(digest(raw)) ||
      access && await query('SELECT family FROM auth_access WHERE digest=?').get(digest(access));
    if (row) await db.transaction(() => revoke(row.family));
  }
  return { requestCode, verify, readCookie, login, authenticate, refresh, logout, cookies, hashPassword };
}
