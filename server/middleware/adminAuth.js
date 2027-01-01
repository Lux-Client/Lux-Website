const crypto = require('crypto');
const { rateLimit } = require('express-rate-limit');
const { visitorIp, visitorKey } = require('./clientIp');

/* Everything that guards the admin master password lives here, so the rules
   cannot drift apart across the eight endpoints that used to check it by hand.
   Three problems this fixes:

   - the password was compared with ===, which leaks its length and prefix
     through timing,
   - it was accepted from the query string, where it ends up in access logs,
     proxy logs, browser history and the Referer header sent to other sites,
   - nothing limited how fast it could be guessed. */

// Constant-time comparison. Both branches do the same amount of work, so a
// wrong guess cannot be narrowed down by how long the answer took.
function passwordMatches(candidate, expected) {
    if (typeof candidate !== 'string' || typeof expected !== 'string' || !expected) return false;
    const a = Buffer.from(candidate, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) {
        crypto.timingSafeEqual(b, b); // keep the reject path the same shape
        return false;
    }
    return crypto.timingSafeEqual(a, b);
}

// Body or header only — never req.query.
function readPassword(req) {
    const header = req.get && req.get('x-admin-password');
    if (typeof header === 'string' && header.length > 0) return header;
    if (req.body && typeof req.body.password === 'string') return req.body.password;
    return null;
}

// One budget per IP across every endpoint that can be probed with a guess.
// Successful requests are not counted, so an admin working normally never
// runs into it.
const adminAuthLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: visitorKey,
    handler: (req, res) => {
        console.warn(`[AdminAuth] Rate limit hit from ${visitorIp(req)} on ${req.path}`);
        res.status(429).json({
            success: false,
            error: 'Too many attempts. Try again in 15 minutes.'
        });
    }
});

// Wrong master passwords from everywhere together. Changing the IP address does not help.
const PASSWORD_FAILS_PER_HOUR = 30;
let passwordFails = [];

function passwordBudget(req, res, next) {
    const cutoff = Date.now() - 60 * 60 * 1000;
    passwordFails = passwordFails.filter((at) => at > cutoff);
    if (passwordFails.length >= PASSWORD_FAILS_PER_HOUR) {
        return res.status(429).json({ success: false, error: 'Too many wrong passwords. Try again in an hour.' });
    }
    next();
}

const SETUP_MS = 30 * 60 * 1000;

module.exports = function createAdminAuth(ADMIN_PASSWORD) {
    // The role is already 'user' here when the second factor is missing (see adminGate.js).
    const isSessionAdmin = req =>
        typeof req.isAuthenticated === 'function' && req.isAuthenticated() && req.user?.role === 'admin';

    // The master password was entered in this session a moment ago. This only allows setting up
    // the first second factor of an admin account; it gives no admin rights.
    const isUnlocked = req => Number(req.session?.adminSetup || 0) > Date.now() - SETUP_MS;

    const submitsPassword = req => passwordMatches(readPassword(req), ADMIN_PASSWORD);

    function unlock(req) {
        if (req.session) req.session.adminSetup = Date.now();
    }

    function adminOnly(req, res, next) {
        if (isSessionAdmin(req)) return next();
        return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    return {
        adminAuthLimiter,
        adminOnly,
        isSessionAdmin,
        isUnlocked,
        submitsPassword,
        unlock,
        passwordMatches,
        passwordBudget,
        passwordFailed: () => passwordFails.push(Date.now()),
    };
};

module.exports.adminAuthLimiter = adminAuthLimiter;
module.exports.passwordMatches = passwordMatches;
module.exports.readPassword = readPassword;
