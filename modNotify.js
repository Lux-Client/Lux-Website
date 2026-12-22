/* Discord messages for moderation: as soon as something lands in a review queue (extension, cape,
   report, infected file ...), a message with a ping goes to one Discord channel through a webhook.

   - Webhook address, Discord user id and the wanted kinds are set in the admin panel (table
     lux_mod_webhook). The address is a secret: the API only ever returns a shortened form.
   - Several things within a few seconds become one message (one ping, up to 10 entries).
   - Names and reasons come from users, so they are escaped and only the configured user can be pinged. */

const EVENTS = {
    extension: { label: 'New extension', color: 0xe27602, tab: 'moderation' },
    version: { label: 'New extension version', color: 0x3b82f6, tab: 'moderation' },
    report: { label: 'Content report', color: 0xef4444, tab: 'moderation' },
    cape: { label: 'New cape', color: 0x14b8a6, tab: 'moderation' },
    chat_report: { label: 'Player reported (chat)', color: 0xf43f5e, tab: 'luxreports' },
    virus: { label: 'Virus check', color: 0xf59e0b, tab: 'virusscan' },
};
const URL_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/(\d{15,22})\/([A-Za-z0-9_-]{50,100})$/;
const USER_RE = /^\d{15,22}$/;
const COLLECT_MS = 2000;
const MAX_EMBEDS = 10;
const MAX_QUEUE = 500;
const MAX_TRIES = 6;

/** Plain text for Discord: no formatting, no links, no mentions. */
function plain(value, max = 200) {
    let s = String(value === undefined || value === null ? '' : value)
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]+/g, ' ').trim();
    if (s.length > max) s = `${s.slice(0, max - 1)}…`;
    return s.replace(/([\\*_~`|>#[\]()<@:])/g, '\\$1');
}

function createModNotify({ pool, siteUrl, fetchImpl = (...a) => fetch(...a), collectMs = COLLECT_MS, retryMs = 5000 }) {
    let config = null;
    let queue = [];
    let timer = null;
    let sending = false;
    let tries = 0;
    let lastSentAt = null;
    let lastError = null;
    let ready = null;

    function ensureTable() {
        if (!ready) {
            ready = pool.query(`
                CREATE TABLE IF NOT EXISTS lux_mod_webhook (
                    id INTEGER PRIMARY KEY,
                    url TEXT,
                    user_id VARCHAR(24),
                    enabled BOOLEAN NOT NULL DEFAULT TRUE,
                    muted TEXT NOT NULL DEFAULT '',
                    updated_at BIGINT NOT NULL DEFAULT 0
                )
            `).catch((err) => { ready = null; throw err; });
        }
        return ready;
    }

    async function load() {
        if (config) return config;
        await ensureTable();
        const [rows] = await pool.query('SELECT url, user_id, enabled, muted FROM lux_mod_webhook WHERE id = 1');
        const r = rows[0];
        config = {
            url: (r && r.url) || null,
            userId: (r && r.user_id) || null,
            enabled: r ? Boolean(r.enabled) : true,
            muted: new Set(String((r && r.muted) || '').split(',').filter((k) => EVENTS[k])),
        };
        return config;
    }

    /** What the admin panel may see (never the whole webhook address). */
    async function view() {
        const c = await load();
        const m = c.url ? URL_RE.exec(c.url) : null;
        return {
            configured: Boolean(c.url),
            urlHint: m ? `discord.com/api/webhooks/…${m[1].slice(-4)}/…` : null,
            userId: c.userId,
            enabled: c.enabled,
            events: Object.entries(EVENTS).map(([id, e]) => ({ id, label: e.label, on: !c.muted.has(id) })),
            lastSentAt,
            lastError,
            waiting: queue.length,
        };
    }

    /** patch: { url?, userId?, enabled?, events?: { id: bool } }. Throws an Error with .status = 400 on bad values. */
    async function save(patch) {
        const c = await load();
        const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
        const next = { ...c, muted: new Set(c.muted) };
        if (patch.url !== undefined) {
            const url = String(patch.url || '').trim();
            if (url && !URL_RE.test(url)) throw bad('This is not a Discord webhook address (https://discord.com/api/webhooks/...).');
            next.url = url || null;
        }
        if (patch.userId !== undefined) {
            const id = String(patch.userId || '').trim();
            if (id && !USER_RE.test(id)) throw bad('The Discord user id is a long number (right-click your name in Discord > Copy User ID).');
            next.userId = id || null;
        }
        if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
        for (const [id, on] of Object.entries(patch.events || {})) {
            if (!Object.prototype.hasOwnProperty.call(EVENTS, id)) continue;
            if (on) next.muted.delete(id);
            else next.muted.add(id);
        }
        await pool.query(
            `INSERT INTO lux_mod_webhook (id, url, user_id, enabled, muted, updated_at) VALUES (1, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET url = EXCLUDED.url, user_id = EXCLUDED.user_id, enabled = EXCLUDED.enabled,
                muted = EXCLUDED.muted, updated_at = EXCLUDED.updated_at RETURNING id`,
            [next.url, next.userId, next.enabled, [...next.muted].join(','), Date.now()]
        );
        config = next;
        lastError = null;
        tries = 0;
        return view();
    }

    function payload(c, items) {
        const ping = c.userId ? `<@${c.userId}> ` : '';
        const embeds = items.slice(0, MAX_EMBEDS).map((i) => ({
            title: i.title,
            url: `${siteUrl}/admin?tab=${i.tab}`,
            color: i.color,
            fields: i.fields,
            timestamp: new Date(i.at).toISOString(),
        }));
        const n = items.length;
        return {
            username: 'Lux Moderation',
            content: `${ping}${n === 1 ? 'Something new to review' : `${n} new things to review`}`,
            embeds,
            allowed_mentions: { parse: [], users: c.userId ? [c.userId] : [] },
        };
    }

    /** One request to Discord. { ok } | { retry: ms } | { error } */
    async function post(c, body) {
        let res;
        try {
            res = await fetchImpl(c.url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                redirect: 'error',
                signal: AbortSignal.timeout(10000),
            });
        } catch {
            return { retry: retryMs, error: 'Discord could not be reached.' };
        }
        if (res.ok) return { ok: true };
        if (res.status === 429) {
            const wait = Number(res.headers.get('retry-after')) || 5;
            return { retry: Math.min(wait, 600) * 1000, error: 'Discord asked to slow down.', limited: true };
        }
        if (res.status >= 500) return { retry: retryMs, error: `Discord answered with ${res.status}.` };
        if (res.status === 401 || res.status === 404) return { error: 'This webhook no longer exists in Discord - please create a new one.' };
        return { error: `Discord refused the message (${res.status}).` };
    }

    function schedule(ms) {
        if (timer || sending || !queue.length) return;
        timer = setTimeout(() => { timer = null; flush(); }, ms);
        if (timer.unref) timer.unref();
    }

    async function flush() {
        if (sending || !queue.length) return;
        sending = true;
        let wait = collectMs;
        try {
            const c = await load();
            if (!c.url || !c.enabled) {
                queue = [];
                return;
            }
            const items = queue.slice(0, MAX_EMBEDS);
            const r = await post(c, payload(c, items));
            if (r.ok) {
                queue.splice(0, items.length);
                lastSentAt = Date.now();
                lastError = null;
                tries = 0;
            } else {
                lastError = r.error;
                if (r.retry && (r.limited || ++tries < MAX_TRIES)) {
                    wait = r.limited ? r.retry : r.retry * 2 ** (tries - 1);
                } else {
                    console.error(`[ModNotify] ${items.length} message(s) dropped: ${r.error}`);
                    queue.splice(0, items.length);
                    tries = 0;
                }
            }
        } catch (err) {
            lastError = 'Could not read the webhook settings.';
            console.error('[ModNotify]', err.message);
            wait = 30000;
        } finally {
            sending = false;
            schedule(wait);
        }
    }

    /** Never throws and never blocks the request that caused it. fields: { name: value } (user text is fine). */
    function notify(kind, fields = {}) {
        const e = Object.prototype.hasOwnProperty.call(EVENTS, kind) ? EVENTS[kind] : null;
        if (!e) return;
        load().then((c) => {
            if (!c.url || !c.enabled || c.muted.has(kind) || queue.length >= MAX_QUEUE) return;
            queue.push({
                title: e.label, color: e.color, tab: e.tab, at: Date.now(),
                fields: Object.entries(fields)
                    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
                    .map(([name, v]) => ({ name, value: plain(v, 300), inline: String(v).length < 40 })),
            });
            schedule(collectMs);
        }).catch((err) => console.error('[ModNotify]', err.message));
    }

    /** Test message from the admin panel; throws with a readable text when it does not arrive. */
    async function test() {
        const c = await load();
        if (!c.url) throw Object.assign(new Error('Please save a webhook address first.'), { status: 400 });
        const r = await post(c, {
            username: 'Lux Moderation',
            content: `${c.userId ? `<@${c.userId}> ` : ''}Test message - moderation notifications work.`,
            allowed_mentions: { parse: [], users: c.userId ? [c.userId] : [] },
        });
        if (!r.ok) {
            lastError = r.error;
            throw Object.assign(new Error(r.error), { status: 502 });
        }
        lastSentAt = Date.now();
        lastError = null;
        return view();
    }

    return { notify, view, save, test, flush };
}

/* One shared instance. The parts that report something only call notify(); without start() (tests,
   scripts) that does nothing. */
let shared = null;
module.exports = {
    createModNotify,
    EVENTS,
    start(options) { shared = createModNotify(options); return shared; },
    notify(kind, fields) { if (shared) shared.notify(kind, fields); },
};
