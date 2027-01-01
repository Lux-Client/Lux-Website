// Opening and locking the admin panel: second factor check, first-time setup, alerts.
// What an unlocked session means is decided in middleware/adminGate.js.

const express = require('express');
const gate = require('../middleware/adminGate');
const { visitorIp } = require('../middleware/clientIp');

const KNOWN_IP_DAYS = 30;

module.exports = function createAdminSession({ pool, email, adminAuth, accountAuth }) {
    const router = express.Router();
    const json = express.json({ limit: '16kb' });

    const isAdminAccount = (req) => Boolean(req.user && (req.user.role === 'admin' || req.user.admin_locked));

    async function audit(user, action, details) {
        try {
            await pool.query(
                'INSERT INTO admin_audit_log (admin_user_id, admin_label, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?, ?)',
                [user.id, user.username, action, 'session', String(user.id), details]
            );
        } catch (err) {
            console.error('[AdminSession] Audit log failed:', err.message);
        }
    }

    // Log every unlock; send an email when it comes from an address not seen in the last 30 days.
    async function noteUnlock(req, user) {
        const ip = visitorIp(req) || 'unknown';
        const details = `IP ${ip}`;
        try {
            const [known] = await pool.query(
                'SELECT id FROM admin_audit_log WHERE admin_user_id = ? AND action = ? AND details = ? AND created_at > ? LIMIT 1',
                [user.id, 'admin.unlock', details, new Date(Date.now() - KNOWN_IP_DAYS * 24 * 60 * 60 * 1000)]
            );
            await audit(user, 'admin.unlock', details);
            if (!known.length && user.email) {
                await email.sendSecurityNotice({ to: user.email, username: user.username, what: `the admin panel was opened from a new address (${ip})` });
            }
        } catch (err) {
            console.error('[AdminSession] Could not record the unlock:', err.message);
        }
    }
    accountAuth.onSecondFactor((req, user) => { if (user.role === 'admin') noteUnlock(req, user); });

    router.get('/api/admin/session', async (req, res, next) => {
        try {
            res.set('Cache-Control', 'no-store');
            const admin = isAdminAccount(req);
            res.json({
                loggedIn: Boolean(req.user),
                adminAccount: admin,
                unlocked: req.user?.role === 'admin',
                // Ways to confirm; empty = this admin account has no second factor yet.
                methods: admin ? await accountAuth.secondFactors(req.user) : [],
                setupAllowed: admin && adminAuth.isUnlocked(req),
            });
        } catch (err) { next(err); }
    });

    // Code from the authenticator app or a recovery code. Passkeys use /api/auth/passkey/*.
    router.post('/api/admin/verify', json, adminAuth.adminAuthLimiter, async (req, res, next) => {
        try {
            if (!isAdminAccount(req)) return res.status(403).json({ error: 'This account has no admin rights.' });
            const result = await accountAuth.checkSecondFactor(req.user.id, req.body || {});
            if (!result.ok) {
                await audit(req.user, 'admin.unlock_failed', `IP ${visitorIp(req)}`);
                return res.status(result.locked ? 429 : 401).json({
                    error: result.locked ? 'Too many wrong codes. Please wait 15 minutes.' : 'That code is not valid.',
                });
            }
            gate.markVerified(req.session, req.user.id);
            await noteUnlock(req, req.user);
            req.session.save((err) => (err ? next(err) : res.json({ success: true })));
        } catch (err) { next(err); }
    });

    // Master password: only allows an admin account without any second factor to set up its first.
    router.post('/api/login', json, adminAuth.adminAuthLimiter, adminAuth.passwordBudget, (req, res) => {
        if (!isAdminAccount(req)) return res.status(403).json({ success: false, error: 'Sign in with your admin account first.' });
        if (!adminAuth.submitsPassword(req)) {
            adminAuth.passwordFailed();
            return res.status(401).json({ success: false, error: 'Invalid password' });
        }
        adminAuth.unlock(req);
        audit(req.user, 'admin.setup_allowed', `IP ${visitorIp(req)}`);
        return res.json({ success: true });
    });

    router.post('/api/admin/lock', (req, res) => {
        if (req.session) {
            delete req.session.adminVerified;
            delete req.session.adminSetup;
        }
        res.json({ success: true });
    });

    return router;
};
