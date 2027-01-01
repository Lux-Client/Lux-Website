/* Admin rights need a second factor.

   An account with the admin role only *has* admin rights in a browser session in which a code from
   the authenticator app, a passkey or a recovery code was confirmed, and only for ADMIN_HOURS. In
   every other session the same account is handled as a normal user: role becomes 'user' and
   admin_locked is set. This runs once per request, right after passport, so every admin check in
   the app (routes, Lux shop, modpack codes, Socket.IO) follows it without knowing about it.

   The master password (ADMIN_PASSWORD) opens nothing on its own any more. It is only asked for
   when an admin account gets its very first second factor, so a stolen Google login cannot simply
   set up its own.

   Locked out (phone lost and no recovery codes)? Set ADMIN_2FA=off on the server, restart, set up
   a new factor, remove the variable again. */

const ADMIN_HOURS = 12;
const FRESH_MS = 15 * 60 * 1000;

const required = () => String(process.env.ADMIN_2FA || 'on').toLowerCase() !== 'off';

const isBanned = (user) => Boolean(user.banned) && !(user.ban_expires && new Date(user.ban_expires).getTime() < Date.now());

function markVerified(session, userId) {
    session.adminVerified = { userId: Number(userId), at: Date.now() };
}

function verifiedWithin(session, userId, ms) {
    const v = session && session.adminVerified;
    return Boolean(v) && v.userId === Number(userId) && Date.now() - v.at < ms;
}

const isVerified = (session, userId) => verifiedWithin(session, userId, ADMIN_HOURS * 60 * 60 * 1000);
const isFresh = (session, userId) => !required() || verifiedWithin(session, userId, FRESH_MS);

// True when the browser says the request was started by another website.
function isForeign(req) {
    const origin = req.headers.origin;
    if (!origin) return false;
    let host;
    try { host = new URL(origin).host; } catch { return true; }
    if (host === req.headers.host) return false;
    const allowed = (process.env.ALLOWED_ORIGINS || (process.env.NODE_ENV === 'production' ? '' : 'http://localhost:5173')).split(',');
    return !allowed.some((entry) => {
        try { return new URL(entry.trim()).host === host; } catch { return false; }
    });
}

function createGate({ socket = false } = {}) {
    return (req, res, next) => {
        const user = req.user;
        if (!user || user.role !== 'admin') return next();

        // req.user is a fresh object per request (deserializeUser), so this changes nothing stored.
        const lock = () => {
            user.role = 'user';
            user.admin_locked = true;
        };
        const foreign = (socket || !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) && isForeign(req);
        if (isBanned(user) || foreign) lock();
        else if (required() && !isVerified(req.session, user.id)) lock();
        return next();
    };
}

module.exports = { createGate, markVerified, isVerified, isFresh, isForeign, required, ADMIN_HOURS };
