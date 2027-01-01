/* The admin gate: master password rules, second factor for admin rights, limits on guessing.
   Run with: node tests/adminAuth.test.js */

const assert = require('assert');
const http = require('http');
const express = require('express');
const session = require('express-session');
const Module = require('module');

const createAdminAuth = require('../server/middleware/adminAuth');
const { passwordMatches, readPassword } = require('../server/middleware/adminAuth');
const { visitorIp } = require('../server/middleware/clientIp');

const PASSWORD = 'correct-horse-battery-staple';
let failures = 0;

function check(name, fn) {
    try {
        fn();
        console.log(`  ok   ${name}`);
    } catch (err) {
        failures++;
        console.error(`  FAIL ${name}\n       ${err.message}`);
    }
}

async function checkAsync(name, fn) {
    try {
        await fn();
        console.log(`  ok   ${name}`);
    } catch (err) {
        failures++;
        console.error(`  FAIL ${name}\n       ${err.message}`);
    }
}

// ── unit: comparison and where the password may come from ───────────────────

console.log('passwordMatches');
check('accepts the exact password', () => assert.strictEqual(passwordMatches(PASSWORD, PASSWORD), true));
check('rejects a wrong password of equal length', () => {
    const firstCharDiffers = 'Xorrect-horse-battery-staple';
    const lastCharDiffers  = 'correct-horse-battery-staplX';
    assert.strictEqual(firstCharDiffers.length, PASSWORD.length);
    assert.strictEqual(lastCharDiffers.length, PASSWORD.length);
    assert.strictEqual(passwordMatches(firstCharDiffers, PASSWORD), false);
    assert.strictEqual(passwordMatches(lastCharDiffers, PASSWORD), false);
});
check('rejects a prefix', () => assert.strictEqual(passwordMatches('correct-horse', PASSWORD), false));
check('rejects empty and non-strings', () => {
    assert.strictEqual(passwordMatches('', PASSWORD), false);
    assert.strictEqual(passwordMatches(undefined, PASSWORD), false);
    assert.strictEqual(passwordMatches(null, PASSWORD), false);
    assert.strictEqual(passwordMatches({}, PASSWORD), false);
});
check('rejects everything when no password is configured', () => {
    assert.strictEqual(passwordMatches('anything', ''), false);
    assert.strictEqual(passwordMatches('', ''), false);
});

console.log('readPassword');
check('reads the X-Admin-Password header', () => {
    const req = { get: h => (h === 'x-admin-password' ? 'from-header' : undefined), body: {} };
    assert.strictEqual(readPassword(req), 'from-header');
});
check('reads the body', () => {
    const req = { get: () => undefined, body: { password: 'from-body' } };
    assert.strictEqual(readPassword(req), 'from-body');
});
check('never reads the query string', () => {
    const req = { get: () => undefined, body: {}, query: { password: PASSWORD } };
    assert.strictEqual(readPassword(req), null);
});

// ── visitor address behind Cloudflare ───────────────────────────────────────

console.log('visitorIp');
check('uses the address Cloudflare reports', () =>
    assert.strictEqual(visitorIp({ ip: '172.67.149.213', headers: { 'cf-connecting-ip': '203.0.113.7' } }), '203.0.113.7'));
check('works for IPv6 and mapped IPv4 peers', () => {
    assert.strictEqual(visitorIp({ ip: '::ffff:104.16.0.1', headers: { 'cf-connecting-ip': '2001:db8::1' } }), '2001:db8::1');
    assert.strictEqual(visitorIp({ ip: '2606:4700::1', headers: { 'cf-connecting-ip': '203.0.113.7' } }), '203.0.113.7');
});
check('ignores the header when the request did not come through Cloudflare', () =>
    assert.strictEqual(visitorIp({ ip: '198.51.100.9', headers: { 'cf-connecting-ip': '203.0.113.7' } }), '198.51.100.9'));
check('ignores a broken header', () =>
    assert.strictEqual(visitorIp({ ip: '172.67.149.213', headers: { 'cf-connecting-ip': 'evil' } }), '172.67.149.213'));

// ── integration: accounts, second factor and the admin gate together ────────

process.env.NODE_ENV = 'test';
process.env.GOOGLE_CLIENT_ID = 'test-client';
process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
process.env.SESSION_SECRET = 'test-session-secret';
process.env.ALLOWED_ORIGINS = 'https://lux.example';
delete process.env.ADMIN_2FA;

const { newDb } = require('pg-mem');
const db = newDb({ autoCreateForeignKeyIndices: true });
db.public.registerFunction({ name: 'version', returns: 'text', implementation: () => 'PostgreSQL 14 (pg-mem)' });
const pgAdapter = db.adapters.createPg();
const originalLoad = Module._load;
Module._load = function (name, parent, isMain) {
    if (name === 'pg') return pgAdapter;
    if (name === 'dotenv') return { config: () => ({}) };
    return originalLoad.call(this, name, parent, isMain);
};

const pool = require('../server/database/database');
const c = require('../server/auth/crypto');
const gate = require('../server/middleware/adminGate');

const LOGIN_PW = 'a long login password';
const mails = [];
const email = { sendSecurityNotice: async (m) => { mails.push(m); }, getStatus: async () => ({ available: true }) };
let skew = 0;
const realNow = Date.now;
Date.now = () => realNow() + skew;

function browser(port) {
    let cookie = '';
    const call = (method, path, body, headers = {}) => new Promise((resolve, reject) => {
        const payload = body === undefined ? null : JSON.stringify(body);
        const req = http.request({
            host: '127.0.0.1', port, method, path,
            headers: {
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
                ...(cookie ? { Cookie: cookie } : {}), ...headers,
            },
        }, (res) => {
            const set = res.headers['set-cookie'];
            if (set) cookie = set.map((x) => x.split(';')[0]).join('; ');
            let data = '';
            res.on('data', (d) => { data += d; });
            res.on('end', () => { let b = data; try { b = JSON.parse(data); } catch { /* text */ } resolve({ status: res.statusCode, body: b }); });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
    return {
        get: (path, headers) => call('GET', path, undefined, headers),
        post: (path, body = {}, headers) => call('POST', path, body, headers),
        login: () => call('POST', '/api/auth/login', { email: 'boss@example.com', password: LOGIN_PW }),
    };
}

(async () => {
    const conn = await pool.getConnection();
    await conn.query(`
        CREATE TABLE users (
            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, google_id VARCHAR(255) UNIQUE,
            username VARCHAR(50) UNIQUE NOT NULL, email VARCHAR(100), role VARCHAR(20) NOT NULL DEFAULT 'user',
            last_login TIMESTAMPTZ, banned BOOLEAN NOT NULL DEFAULT FALSE, ban_reason TEXT, ban_expires TIMESTAMPTZ
        )`);
    await conn.query(`
        CREATE TABLE admin_audit_log (
            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, admin_user_id INTEGER, admin_label VARCHAR(100),
            action VARCHAR(50), target_type VARCHAR(30), target_id VARCHAR(50), details TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
    await require('../server/database/db_init_auth').createAuthTables(conn);
    conn.release();
    await pool.query("INSERT INTO users (username, email, role, email_verified, password_hash) VALUES ('boss', 'boss@example.com', 'admin', TRUE, ?)", [await c.hashPassword(LOGIN_PW)]);

    const passport = require('../server/services/passport-setup');
    const adminAuth = createAdminAuth(PASSWORD);
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.use(session({ secret: 'test-secret', resave: false, saveUninitialized: false }));
    app.use(passport.initialize());
    app.use(passport.session());
    app.use(gate.createGate());
    const accountAuth = require('../server/routes/accountAuth')({ pool, email, limitScale: 20 });
    app.use(accountAuth);
    app.use(require('../server/routes/adminSession')({ pool, email, adminAuth, accountAuth }));
    app.all('/api/protected', adminAuth.adminOnly, (req, res) => res.json({ secret: 'ok' }));
    const server = http.createServer(app).listen(0);
    await new Promise((r) => server.once('listening', r));
    const port = server.address().port;
    // A different visitor address per group, so the rate limits of one do not hit the next.
    const from = (ip) => ({ 'X-Forwarded-For': ip });
    let secret = null;
    const nextCode = () => { skew += 30000; return c.totpAt(secret, Date.now()); };

    console.log('admin rights');

    await checkAsync('the master password alone opens nothing', async () => {
        const b = browser(port);
        assert.strictEqual((await b.get('/api/protected', { 'X-Admin-Password': PASSWORD })).status, 401);
        assert.strictEqual((await b.post('/api/protected', { password: PASSWORD })).status, 401);
        assert.strictEqual((await b.post('/api/login', { password: PASSWORD }, from('10.0.0.1'))).status, 403);
        assert.strictEqual((await b.get('/api/protected')).status, 401);
    });

    const owner = browser(port);
    await checkAsync('an admin login without second factor has no admin rights', async () => {
        assert.strictEqual((await owner.login()).status, 200);
        assert.strictEqual((await owner.get('/api/protected')).status, 401);
        const s = await owner.get('/api/admin/session');
        assert.deepStrictEqual(s.body, { loggedIn: true, adminAccount: true, unlocked: false, methods: [], setupAllowed: false });
    });

    await checkAsync('a stolen login cannot set up its own second factor', async () => {
        assert.strictEqual((await owner.post('/api/account/totp/setup')).status, 403);
        assert.strictEqual((await owner.post('/api/account/passkeys/options')).status, 403);
        assert.strictEqual((await owner.post('/api/account/password', { currentPassword: LOGIN_PW, newPassword: 'another password' })).status, 403);
    });

    let recovery = null;
    await checkAsync('first setup works after the master password and unlocks the session', async () => {
        assert.strictEqual((await owner.post('/api/login', { password: 'wrong' }, from('10.0.0.2'))).status, 401);
        assert.strictEqual((await owner.post('/api/login', { password: PASSWORD }, from('10.0.0.2'))).status, 200);
        assert.strictEqual((await owner.get('/api/protected')).status, 401, 'still no rights');
        const setup = await owner.post('/api/account/totp/setup');
        assert.strictEqual(setup.status, 200, JSON.stringify(setup.body));
        secret = setup.body.secret;
        const on = await owner.post('/api/account/totp/enable', { code: nextCode() });
        assert.strictEqual(on.status, 200, JSON.stringify(on.body));
        recovery = on.body.recoveryCodes;
        assert.strictEqual((await owner.get('/api/protected')).status, 200);
    });

    await checkAsync('a request started by another website gets no admin rights', async () => {
        assert.strictEqual((await owner.post('/api/protected', {}, { Origin: 'https://evil.example' })).status, 401);
        assert.strictEqual((await owner.post('/api/protected', {}, { Origin: 'null' })).status, 401);
        assert.strictEqual((await owner.post('/api/protected', {}, { Origin: `http://127.0.0.1:${port}` })).status, 200);
        assert.strictEqual((await owner.post('/api/protected', {}, { Origin: 'https://lux.example' })).status, 200);
    });

    await checkAsync('rights end after 12 hours, a code brings them back', async () => {
        skew += 13 * 60 * 60 * 1000;
        assert.strictEqual((await owner.get('/api/protected')).status, 401);
        assert.strictEqual((await owner.post('/api/account/totp/disable', { password: LOGIN_PW })).status, 403, '2FA cannot be switched off from a locked session');
        assert.strictEqual((await owner.post('/api/admin/verify', { code: '000000' }, from('10.0.0.3'))).status, 401);
        assert.strictEqual((await owner.post('/api/admin/verify', { code: nextCode() }, from('10.0.0.3'))).status, 200);
        assert.strictEqual((await owner.get('/api/protected')).status, 200);
    });

    await checkAsync('locking the panel revokes the rights', async () => {
        await owner.post('/api/admin/lock');
        assert.strictEqual((await owner.get('/api/protected')).status, 401);
        assert.strictEqual((await owner.post('/api/admin/verify', { recoveryCode: recovery[0] }, from('10.0.0.3'))).status, 200);
        assert.strictEqual((await owner.post('/api/admin/verify', { recoveryCode: recovery[0] }, from('10.0.0.3'))).status, 401, 'works once');
    });

    await checkAsync('signing in with a code unlocks right away', async () => {
        const b = browser(port);
        assert.strictEqual((await b.login()).body.twoFactor, true);
        assert.strictEqual((await b.get('/api/protected')).status, 401);
        assert.strictEqual((await b.post('/api/auth/login/2fa', { code: nextCode() })).status, 200);
        assert.strictEqual((await b.get('/api/protected')).status, 200);
    });

    await checkAsync('unlocks are in the audit log, a known address sends only one email', async () => {
        const [rows] = await pool.query("SELECT details FROM admin_audit_log WHERE action = 'admin.unlock'");
        assert.ok(rows.length >= 3, `got ${rows.length}`);
        assert.strictEqual(mails.filter((m) => m.what.includes('10.0.0.3')).length, 1);
    });

    await checkAsync('a banned or demoted admin loses the rights in open sessions', async () => {
        await pool.query("UPDATE users SET banned = TRUE WHERE username = 'boss'");
        assert.strictEqual((await owner.get('/api/protected')).status, 401);
        await pool.query("UPDATE users SET banned = FALSE, role = 'user' WHERE username = 'boss'");
        assert.strictEqual((await owner.get('/api/protected')).status, 401);
        await pool.query("UPDATE users SET role = 'admin' WHERE username = 'boss'");
        assert.strictEqual((await owner.get('/api/protected')).status, 200);
    });

    await checkAsync('ADMIN_2FA=off is the way back in, the role still counts', async () => {
        process.env.ADMIN_2FA = 'off';
        const b = browser(port);
        assert.strictEqual((await b.get('/api/protected')).status, 401);
        await owner.post('/api/admin/lock');
        assert.strictEqual((await owner.get('/api/protected')).status, 200);
        delete process.env.ADMIN_2FA;
        assert.strictEqual((await owner.get('/api/protected')).status, 401);
    });

    console.log('guessing');

    await checkAsync('codes: changing the address and signing in again does not give more guesses', async () => {
        let locked = false;
        for (let i = 0; i < 14 && !locked; i++) {
            const b = browser(port);
            await b.login();
            const r = await b.post('/api/auth/login/2fa', { code: '000000' }, from(`10.1.0.${i}`));
            locked = r.status === 429;
        }
        assert.ok(locked, 'expected the account to stop accepting codes');
        const r = await owner.post('/api/admin/verify', { code: nextCode() }, from('10.1.1.1'));
        assert.strictEqual(r.status, 429, 'even the right code has to wait');
        skew += 16 * 60 * 1000;
        assert.strictEqual((await owner.post('/api/admin/verify', { code: nextCode() }, from('10.1.1.2'))).status, 200);
    });

    await checkAsync('master password: cut off per address, and overall when addresses change', async () => {
        let tries = 0;
        for (; tries < 40; tries++) if ((await owner.post('/api/login', { password: 'x' }, from('10.2.0.1'))).status === 429) break;
        assert.ok(tries <= 10, `one address got ${tries} tries`);
        for (; tries < 60; tries++) if ((await owner.post('/api/login', { password: 'x' }, from(`10.3.0.${tries}`))).status === 429) break;
        assert.ok(tries <= 31, `all addresses together got ${tries} tries`);
    });

    server.close();
    console.log(failures === 0 ? '\nall admin auth checks passed' : `\n${failures} check(s) failed`);
    process.exit(failures === 0 ? 0 : 1);
})();
