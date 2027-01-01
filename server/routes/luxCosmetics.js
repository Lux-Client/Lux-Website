/* Lux Client mod: cosmetics API and cape marketplace.

   - The mod signs in with its Minecraft account the same way a server checks a
     joining player (random serverId -> Mojang joinServer -> we ask Mojang hasJoined),
     then pushes its cape and name style and asks which players around it use Lux.
   - The website side uses the normal website account (Google sign-in): upload capes
     to the marketplace, link a Minecraft account, put a cape on.
   - Moderation: every uploaded picture (marketplace or a player's own picture from the
     mod) stays private until an admin approves it in the admin panel. Other players
     only ever receive approved pictures. */

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { rateLimit } = require('express-rate-limit');
const pool = require('../database/database');
const shop = require('../lux/luxShop');
const { attachFriends } = require('../lux/luxFriends');
const { attachRedeem } = require('../lux/luxRedeem');
const { attachStore } = require('../lux/luxStore');
const { attachDaily } = require('../lux/luxDaily');
const { attachCreators } = require('../lux/luxCreators');
const { attachHost } = require('../lux/luxHost');
const luxTime = require('../lux/luxTime');
const modNotify = require('../services/modNotify');

const TOKEN_DAYS = 30;
/** How long a player counts as "playing with Lux" (the mod pings every 2 minutes). */
const ONLINE_MS = 10 * 60 * 1000;
const LINK_CODE_MS = 10 * 60 * 1000;
const MAX_IMAGE_BYTES = 1024 * 1024;
/** Uploads may be bigger (photos, JPG); they are shrunk until the stored PNG fits MAX_IMAGE_BYTES. */
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const UPLOAD_FORMATS = ['png', 'jpeg', 'webp'];
const MAX_IMAGE_SIDE = 2048;
const MAX_CAPES_PER_USER = 20;
const MAX_PENDING_PER_USER = 5;
const PAGE_SIZE = 36;
const CAPE_STYLES = 7; // built-in animated patterns 0..6 in the mod
const COSMETIC_SLOTS = ['head', 'bandana', 'ears', 'face', 'neck', 'shoulder', 'head_pet', 'companion', 'trail', 'hit_effect',
    'kill_effect', 'profile', 'back', 'wings',
    'tail', 'aura', 'ring', 'shield'];
/** Custom second line under the name. */
const LINE_MAX = 32;
const ID_RE = /^[a-z0-9_]{1,32}$/;
/** An emote is forgotten after this long (looping emotes are stopped by the mod). */
const EMOTE_MS = 10 * 60 * 1000;

/** Playtime: two /live polls further apart than this are a break (game closed, menu, crash). */
const PLAYTIME_GAP_MS = 30 * 1000;
/** Collected playtime is written to the database this often. */
const PLAYTIME_FLUSH_MS = 60 * 1000;
/** Pseudo item of the "gift" that tells the mod the whole shop is now free (only from redeem codes since 2026-12-21;
    the playtime unlock was replaced by daily rewards). */
const FREE_SHOP_ITEM = 'shop:all';

const UUID_RE = /^[0-9a-f]{32}$/;
/** Texture name on textures.minecraft.net (SHA-256; Mojang drops leading zeros). */
const SKIN_RE = /^[0-9a-f]{32,64}$/;
/** A changed skin is passed on this long. After that everybody has joined a server again and
    Minecraft itself delivers the current skin. */
const SKIN_MS = 24 * 60 * 60 * 1000;
const HASH_RE = /^[0-9a-f]{64}$/;

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const now = () => Date.now();
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const cleanUuid = (v) => (typeof v === 'string' ? v.replace(/-/g, '').toLowerCase() : '');

/** Minecraft name -> { uuid, name } (for admins giving credits to someone who never used Lux). */
async function mojangLookup(name) {
    const res = await fetch(`https://api.mojang.com/users/profiles/minecraft/${encodeURIComponent(name)}`,
        { signal: AbortSignal.timeout(8000) });
    if (res.status !== 200) return null;
    const body = await res.json().catch(() => null);
    if (!body || typeof body.id !== 'string' || typeof body.name !== 'string') return null;
    return { uuid: body.id.toLowerCase(), name: body.name };
}

/** Minecraft name -> { png, slim } of the current skin (for the 3D preview on the website). */
async function mojangSkin(name, lookup = mojangLookup) {
    const who = await lookup(name);
    if (!who) return null;
    const base = process.env.MOJANG_SESSION_URL || 'https://sessionserver.mojang.com';
    const res = await fetch(`${base}/session/minecraft/profile/${who.uuid}`, { signal: AbortSignal.timeout(8000) });
    if (res.status !== 200) return null;
    const body = await res.json().catch(() => null);
    const prop = body && Array.isArray(body.properties) && body.properties.find((p) => p.name === 'textures');
    if (!prop) return null;
    let tex;
    try {
        tex = JSON.parse(Buffer.from(prop.value, 'base64').toString('utf8')).textures?.SKIN;
    } catch {
        return null;
    }
    if (!tex || typeof tex.url !== 'string') return null;
    const url = new URL(tex.url);
    if (url.hostname !== 'textures.minecraft.net') return null;
    url.protocol = 'https:';
    const img = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (img.status !== 200) return null;
    const png = Buffer.from(await img.arrayBuffer());
    if (png.length > 256 * 1024 || png.readUInt32BE(0) !== 0x89504e47) return null;
    return { png, slim: tex.metadata?.model === 'slim', name: who.name };
}

async function mojangHasJoined(name, serverId) {
    const base = process.env.MOJANG_SESSION_URL || 'https://sessionserver.mojang.com';
    const url = `${base}/session/minecraft/hasJoined?username=${encodeURIComponent(name)}&serverId=${encodeURIComponent(serverId)}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (res.status !== 200) return null;
    const body = await res.json().catch(() => null);
    if (!body || typeof body.id !== 'string' || typeof body.name !== 'string') return null;
    return { uuid: body.id.toLowerCase(), name: body.name };
}

/**
 * Validates a picture (PNG, JPG or WebP - checked by its content, not the file name) and
 * re-encodes it as PNG (drops metadata and anything hidden in extra chunks). Big pictures
 * are scaled down until they fit MAX_IMAGE_SIDE and MAX_IMAGE_BYTES.
 */
async function normalizePng(buf) {
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw new HttpError(400, 'Please send a PNG or JPG picture.');
    const sharp = require('sharp');
    let meta;
    try {
        meta = await sharp(buf).metadata();
    } catch {
        throw new HttpError(400, 'That is not a valid PNG or JPG picture.');
    }
    if (!UPLOAD_FORMATS.includes(meta.format)) throw new HttpError(400, 'Only PNG, JPG and WebP pictures are allowed.');
    if (!meta.width || !meta.height || meta.width < 8 || meta.height < 8) {
        throw new HttpError(400, 'The picture must be at least 8x8 pixels.');
    }
    // JPG photos can be stored rotated (EXIF); turn them the right way up first
    let width = meta.width, height = meta.height;
    if (meta.orientation >= 5) [width, height] = [height, width];
    let side = Math.min(MAX_IMAGE_SIDE, Math.max(width, height));
    for (;;) {
        const scale = Math.min(1, side / Math.max(width, height));
        const w = Math.max(8, Math.round(width * scale)), h = Math.max(8, Math.round(height * scale));
        const out = await sharp(buf).rotate().resize(w, h, { fit: 'fill' }).png({ compressionLevel: 9 }).toBuffer();
        if (out.length <= MAX_IMAGE_BYTES || side <= 64) {
            return { buf: out, width: w, height: h };
        }
        side = Math.floor(side * 0.75);
    }
}

function createLuxRouter(options = {}) {
    const hasJoined = options.hasJoined || mojangHasJoined;
    const lookupName = options.lookupName || mojangLookup;
    const fetchSkin = options.fetchSkin || ((name) => mojangSkin(name, lookupName));
    const allowOffline = options.allowOffline ?? process.env.LUX_ALLOW_OFFLINE === 'true';
    const imageDir = options.imageDir || path.join(
        process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, '..', '..', 'data'),
        'lux-capes'
    );
    fs.mkdirSync(imageDir, { recursive: true });

    /** serverId -> { name, expires } while a mod sign-in is running */
    const challenges = new Map();
    /** link code -> { uuid, expires } */
    const linkCodes = new Map();
    /** uuid -> { id, started, partner } - emotes only live in memory, they are over in seconds */
    const emotes = new Map();
    /** uuid -> { rev, seen }: who plays with Lux right now and when the profile last changed. */
    const live = new Map();
    /** uuid -> time until which "not a Lux player" is believed (saves database lookups). */
    const missing = new Map();

    function touch(uuid, rev, partner) {
        const e = live.get(uuid) || { rev: 0, seen: 0 };
        e.seen = now();
        if (rev !== undefined && rev !== null) e.rev = Number(rev);
        if (partner !== undefined && partner !== null) e.partner = Boolean(partner);
        live.set(uuid, e);
        missing.delete(uuid);
    }

    /** Something others see changed outside of the mod (website, admin): raise rev so clients reload right away. */
    async function bumpRev(uuids) {
        const list = [...new Set(uuids.filter(Boolean))];
        if (list.length === 0) return;
        const t = now();
        for (const u of list) {
            const [rows] = await pool.query('SELECT rev, partner FROM lux_players WHERE uuid = ?', [u]);
            if (!rows[0]) continue;
            const rev = Math.max(t, Number(rows[0].rev || 0) + 1);
            await pool.query('UPDATE lux_players SET rev = ? WHERE uuid = ?', [rev, u]);
            const e = live.get(u);
            if (e) {
                e.rev = rev;
                e.partner = Boolean(rows[0].partner);
            }
        }
    }

    /** Everybody wearing this picture (approval / rejection changes what others see). */
    async function bumpWearers(hash) {
        const [rows] = await pool.query('SELECT uuid FROM lux_players WHERE cape LIKE ?', [`%${hash}%`]);
        await bumpRev(rows.map((r) => r.uuid));
    }

    const router = express.Router();
    const rawPng = express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES });

    const limiter = (limit) => rateLimit({
        windowMs: 60 * 1000,
        limit,
        standardHeaders: true,
        legacyHeaders: false,
        handler: (req, res) => res.status(429).json({ error: 'Too many requests - please wait a moment.' })
    });
    const authLimiter = limiter(30);
    const liveLimiter = limiter(150);
    const writeLimiter = limiter(60);
    const uploadLimiter = limiter(10);
    const skinLimiter = limiter(40);
    /** lowercase name -> { at, skin } (skin null = no such player) */
    const skins = new Map();

    const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

    // ------------------------------------------------------------------ helpers

    async function issueToken(uuid) {
        const token = crypto.randomBytes(32).toString('hex');
        await pool.query('INSERT INTO lux_tokens (token_hash, uuid, expires) VALUES (?, ?, ?) RETURNING uuid',
            [sha256(token), uuid, now() + TOKEN_DAYS * 86400000]);
        return token;
    }

    /** The Minecraft player behind the mod's bearer token, or null. */
    async function modPlayer(req) {
        const header = req.get('authorization') || '';
        if (!header.startsWith('Bearer ')) return null;
        return tokenPlayer(header.slice(7).trim());
    }

    /** The Minecraft player behind a raw mod token (also used by the Host World relay), or null. */
    async function tokenPlayer(token) {
        token = String(token || '');
        if (!/^[0-9a-f]{64}$/.test(token)) return null;
        const [rows] = await pool.query(
            'SELECT p.* FROM lux_tokens t JOIN lux_players p ON p.uuid = t.uuid WHERE t.token_hash = ? AND t.expires > ?',
            [sha256(token), now()]
        );
        return rows[0] || null;
    }

    async function requireMod(req) {
        const player = await modPlayer(req);
        if (!player) throw new HttpError(401, 'Not signed in.');
        return player;
    }

    function webUser(req) {
        return typeof req.isAuthenticated === 'function' && req.isAuthenticated() ? req.user : null;
    }

    function requireWeb(req) {
        const user = webUser(req);
        if (!user) throw new HttpError(401, 'Please sign in first.');
        if (user.banned) throw new HttpError(403, 'Your account is banned.');
        return user;
    }

    function requireAdmin(req) {
        const user = webUser(req);
        if (!user || user.role !== 'admin') throw new HttpError(403, 'Forbidden');
        return user;
    }

    async function audit(admin, action, targetType, targetId, details = null) {
        try {
            await pool.query(
                'INSERT INTO admin_audit_log (admin_user_id, admin_label, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?, ?)',
                [admin.id, admin.username, action, targetType, String(targetId), details]
            );
        } catch (err) {
            console.error('[LuxCosmetics] Failed to write audit log:', err.message);
        }
    }

    async function notify(userId, message, type) {
        if (!userId) return;
        try {
            await pool.query('INSERT INTO notifications (user_id, message, type) VALUES (?, ?, ?)', [userId, message, type]);
        } catch (err) {
            console.error('[LuxCosmetics] Failed to send notification:', err.message);
        }
    }

    async function imageRow(hash) {
        const [rows] = await pool.query('SELECT * FROM lux_cape_images WHERE hash = ?', [hash]);
        return rows[0] || null;
    }

    async function playerName(uuid) {
        const [rows] = await pool.query('SELECT name FROM lux_players WHERE uuid = ?', [uuid]);
        return rows[0] ? rows[0].name : 'unknown';
    }

    /** Stores a picture (file name = sha256). A picture that was rejected once stays rejected. */
    async function storeImage(buf, { ownerUuid = null, ownerUserId = null } = {}) {
        const img = await normalizePng(buf);
        const hash = sha256(img.buf);
        const file = path.join(imageDir, `${hash}.png`);
        if (!fs.existsSync(file)) fs.writeFileSync(file, img.buf);
        let row = await imageRow(hash);
        if (!row) {
            await pool.query(
                'INSERT INTO lux_cape_images (hash, width, height, status, owner_uuid, owner_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING hash',
                [hash, img.width, img.height, 'pending', ownerUuid, ownerUserId, now()]
            );
            row = await imageRow(hash);
            // marketplace uploads are announced with their title (POST /capes)
            if (ownerUuid) modNotify.notify('cape', { From: await playerName(ownerUuid), Where: 'Own picture from the game' });
        }
        return row;
    }

    async function uploadedBy(hash, uuid) {
        if (!uuid) return false;
        const [rows] = await pool.query('SELECT hash FROM lux_image_uploads WHERE hash = ? AND uuid = ?', [hash, uuid]);
        return rows.length > 0;
    }

    async function approvedHashes(hashes) {
        const list = [...new Set(hashes.filter((h) => HASH_RE.test(h)))];
        if (list.length === 0) return new Set();
        const [rows] = await pool.query(
            `SELECT hash FROM lux_cape_images WHERE status = 'approved' AND hash IN (${list.map(() => '?').join(',')})`,
            list
        );
        return new Set(rows.map((r) => r.hash));
    }

    function parse(text) {
        if (!text) return null;
        try {
            return JSON.parse(text);
        } catch {
            return null;
        }
    }

    /** What other players get to see: pictures only once approved. */
    function publicCape(cape, approved) {
        if (!cape) return null;
        if (cape.type === 'image' && !approved.has(cape.hash)) return null;
        if (cape.type === 'painted' && !(cape.hash && approved.has(cape.hash))) return null;
        return cape;
    }

    async function ownedSet(uuid) {
        const [rows] = await pool.query('SELECT item FROM lux_owned WHERE uuid = ?', [uuid]);
        const set = new Set(rows.map((r) => r.item));
        const [p] = await pool.query('SELECT free_shop_at FROM lux_players WHERE uuid = ?', [uuid]);
        return p[0] && p[0].free_shop_at ? withFreeShop(set) : set;
    }

    /** Played long enough: everything that is for sale counts as owned (also items added later). */
    function withFreeShop(set) {
        for (const item of Object.keys(priceList())) set.add(item);
        return set;
    }

    // ------------------------------------------------------------------ playtime (total and today, for daily rewards)
    /* The mod polls /live about every 1.5 s while it is in a world. The time between two polls of
       the same account counts as playtime (gaps over PLAYTIME_GAP_MS do not), so two games open
       at once do not count double. Kept in memory and written to the database once a minute. */
    /** uuid -> { last, pending } */
    const playtime = new Map();
    /** sha256(token) -> { uuid, until } so /live does not need a database lookup every poll */
    const liveTokens = new Map();

    async function liveUuid(req) {
        const header = req.get('authorization') || '';
        if (!header.startsWith('Bearer ')) return null;
        const token = header.slice(7).trim();
        if (!/^[0-9a-f]{64}$/.test(token)) return null;
        const hash = sha256(token);
        const t = now();
        const c = liveTokens.get(hash);
        if (c && c.until > t) return c.uuid;
        const [rows] = await pool.query('SELECT uuid FROM lux_tokens WHERE token_hash = ? AND expires > ?', [hash, t]);
        const uuid = rows[0] ? rows[0].uuid : null;
        liveTokens.set(hash, { uuid, until: t + (uuid ? 5 * 60 * 1000 : 60 * 1000) });
        return uuid;
    }

    function countPlaytime(uuid, t) {
        const e = playtime.get(uuid);
        if (!e) {
            playtime.set(uuid, { last: t, pending: 0 });
            return;
        }
        const gap = t - e.last;
        if (gap > 0 && gap <= PLAYTIME_GAP_MS) e.pending += gap;
        if (gap > 0) e.last = t;
    }

    async function flushPlaytime() {
        const t = now();
        for (const [uuid, e] of [...playtime]) {
            const ms = e.pending;
            e.pending = 0;
            if (t - e.last > PLAYTIME_GAP_MS) playtime.delete(uuid);
            if (ms <= 0) continue;
            try {
                const today = luxTime.day(t);
                await pool.query(
                    `UPDATE lux_players SET playtime_ms = playtime_ms + ?,
                     day_play_ms = CASE WHEN day_play_date = ? THEN day_play_ms + ? ELSE ? END, day_play_date = ?
                     WHERE uuid = ? RETURNING uuid`,
                    [ms, today, ms, ms, today, uuid]
                );
            } catch (err) {
                const back = playtime.get(uuid);
                if (back) back.pending += ms; // next round
            }
        }
    }

    /** gift = false: no pop-up in the game (a redeem code in the mod shows its own result). */
    async function unlockFreeShop(uuid, gift = true) {
        const t = now();
        const [done] = await pool.query(
            'UPDATE lux_players SET free_shop_at = ? WHERE uuid = ? AND free_shop_at IS NULL RETURNING uuid', [t, uuid]
        );
        if (!done.affectedRows) return false;
        // Shown in the game like a gift ("Lux Client hat dir den kompletten Cosmetic-Shop geschenkt").
        if (gift) {
            await pool.query(
                'INSERT INTO lux_gifts (from_uuid, from_name, to_uuid, item, price, seen, created_at) VALUES (?, ?, ?, ?, 0, FALSE, ?) RETURNING id',
                ['', 'Lux Client', uuid, FREE_SHOP_ITEM, t]
            );
        }
        await bumpRev([uuid]);
        return true;
    }
    const playtimeTimer = setInterval(() => { flushPlaytime().catch(() => {}); }, PLAYTIME_FLUSH_MS);
    playtimeTimer.unref();

    // ------------------------------------------------------------------ prices
    /* Prices: luxShop.js holds the defaults, admins override them in the panel (lux_prices).
       Kept in memory and re-read every few seconds; "version" goes up with every change, the
       mod sees it in /live and reloads the shop right away. */
    const prices = { overrides: new Map(), version: 0, loadedAt: 0, loading: null };
    async function loadPrices(force) {
        if (!force && now() - prices.loadedAt < 10000) return;
        if (prices.loading) return prices.loading;
        prices.loading = (async () => {
            try {
                const [rows] = await pool.query('SELECT item, price, updated_at FROM lux_prices');
                const map = new Map();
                let version = 0;
                for (const r of rows) {
                    version = Math.max(version, Number(r.updated_at || 0));
                    if (r.price !== null && r.price !== undefined) map.set(r.item, Number(r.price));
                }
                prices.overrides = map;
                prices.version = version;
                prices.loadedAt = now();
            } finally {
                prices.loading = null;
            }
        })();
        return prices.loading;
    }
    /** Current price of an item, or null if it is not for sale. */
    function priceOf(item) {
        if (prices.overrides.has(item)) {
            const v = prices.overrides.get(item);
            return v < 0 ? null : v;
        }
        return shop.price(item);
    }
    /** Everything for sale with its current price. */
    function priceList() {
        const out = {};
        const items = new Set([...Object.keys(shop.PRICES), ...prices.overrides.keys()]);
        for (const item of items) {
            const v = priceOf(item);
            if (v !== null) out[item] = v;
        }
        return out;
    }
    const owns = (owned, item) => priceOf(item) === 0 || owned.has(item);

    // ------------------------------------------------------------------ shop: new + popular
    // NEW = item first seen in the price list in the last NEW_DAYS days (the mod shows the badge),
    // POPULAR = top POPULAR_TOP cosmetics/emotes by purchases this week (gifts count too).
    const NEW_DAYS = 14;
    const POPULAR_TOP = 5;
    const STATS_MS = 5 * 60 * 1000;
    const stats = { at: 0, data: { added: {}, sales: {}, popular: [] }, loading: null };

    async function shopStats() {
        if (now() - stats.at < STATS_MS) return stats.data;
        if (stats.loading) return stats.loading;
        stats.loading = (async () => {
            try {
                const t = now();
                const items = Object.keys(priceList()).filter((i) => i.startsWith('cosmetic:') || i.startsWith('emote:'));
                const [known] = await pool.query('SELECT item, added_at FROM lux_item_added');
                const added = new Map(known.map((r) => [r.item, Number(r.added_at || 0)]));
                // Very first run: everything that is already for sale counts as old.
                const first = added.size === 0;
                for (const item of items) {
                    if (added.has(item)) continue;
                    const at = first ? 0 : t;
                    await pool.query('INSERT INTO lux_item_added (item, added_at) VALUES (?, ?) ON CONFLICT (item) DO NOTHING RETURNING item', [item, at]);
                    added.set(item, at);
                }
                const [all] = await pool.query(
                    "SELECT item, COUNT(*) AS n FROM lux_owned WHERE source IN ('shop', 'gift') GROUP BY item"
                );
                const [week] = await pool.query(
                    "SELECT item, COUNT(*) AS n FROM lux_owned WHERE source IN ('shop', 'gift') AND acquired_at >= ? GROUP BY item",
                    [t - 7 * 24 * 3600 * 1000]
                );
                const forSale = new Set(items);
                const sales = {};
                for (const r of all) if (forSale.has(r.item)) sales[r.item] = Number(r.n);
                const rank = (rows) => rows.filter((r) => forSale.has(r.item) && Number(r.n) > 0)
                    .sort((a, b) => Number(b.n) - Number(a.n) || String(a.item).localeCompare(String(b.item)))
                    .slice(0, POPULAR_TOP).map((r) => r.item);
                let popular = rank(week);
                if (popular.length === 0) popular = rank(all); // quiet week: all-time favourites
                const out = {};
                for (const [item, at] of added) if (at > 0 && forSale.has(item)) out[item] = at;
                stats.data = { added: out, sales, popular, newDays: NEW_DAYS };
                stats.at = t;
                return stats.data;
            } finally {
                stats.loading = null;
            }
        })();
        return stats.loading;
    }

    function cleanLine(text) {
        if (typeof text !== 'string') return '';
        // no colour codes, no control characters, single spaces
        return text.replace(/§./g, '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').replace(/\s+/g, ' ')
            .trim().slice(0, LINE_MAX);
    }

    async function cleanCape(c, player) {
        if (c === null || c === undefined) return null;
        if (typeof c !== 'object') throw new HttpError(400, 'Invalid cape.');
        const color = (v) => (isInt(v, 0, 0xffffff) ? v : 0);
        switch (c.type) {
            case 'style':
                if (!isInt(c.style, 0, CAPE_STYLES - 1)) throw new HttpError(400, 'Invalid cape pattern.');
                return { type: 'style', style: c.style, c1: color(c.c1), c2: color(c.c2), speed: isInt(c.speed, 10, 300) ? c.speed : 100 };
            case 'painted':
                if (!Array.isArray(c.pixels) || c.pixels.length !== 160 || !c.pixels.every((v) => isInt(v, 0, 0xffffff))) {
                    throw new HttpError(400, 'Invalid painted cape.');
                }
                // Wie hochgeladene Bilder: als PNG in die Prüfung - andere sehen es erst nach der Freigabe.
                // Jede Änderung ergibt ein neues Bild und muss neu geprüft werden.
                const raw = Buffer.alloc(160 * 4);
                c.pixels.forEach((v, i) => {
                    raw[i * 4] = (v >> 16) & 255;
                    raw[i * 4 + 1] = (v >> 8) & 255;
                    raw[i * 4 + 2] = v & 255;
                    raw[i * 4 + 3] = 255;
                });
                const png = await require('sharp')(raw, { raw: { width: 10, height: 16, channels: 4 } }).png().toBuffer();
                const img = await storeImage(png, { ownerUuid: player.uuid, ownerUserId: player.user_id || null });
                return { type: 'painted', pixels: c.pixels, hash: img.hash };
            case 'image': {
                if (typeof c.hash !== 'string' || !HASH_RE.test(c.hash)) throw new HttpError(400, 'Invalid picture.');
                const img = await imageRow(c.hash);
                if (!img) throw new HttpError(400, 'Picture not found - upload it first.');
                // Your own picture or an approved one; nobody can wear someone else's unreviewed upload.
                if (img.status !== 'approved' && img.owner_uuid !== player.uuid && !(await uploadedBy(img.hash, player.uuid))) {
                    throw new HttpError(400, 'This picture has not been approved yet.');
                }
                return c.market ? { type: 'image', hash: c.hash, market: Number(c.market) || undefined } : { type: 'image', hash: c.hash };
            }
            case 'market': {
                const [rows] = isInt(c.id, 1, 2 ** 31 - 1)
                    ? await pool.query("SELECT id, image_hash FROM lux_capes WHERE id = ? AND status = 'approved'", [c.id])
                    : [[]];
                if (!rows[0]) throw new HttpError(400, 'Cape not found in the marketplace.');
                return { type: 'image', hash: rows[0].image_hash, market: rows[0].id };
            }
            default:
                throw new HttpError(400, 'Unknown cape type.');
        }
    }

    /** Name style; whatever is not unlocked falls back to the plain variant. */
    function cleanNameStyle(s, owned, warnings = []) {
        if (s === null || s === undefined) return null;
        if (typeof s !== 'object' || !isInt(s.color, 0, 7) || !isInt(s.animation, 0, 4)) {
            throw new HttpError(400, 'Invalid name style.');
        }
        const out = {
            color: s.color,
            c1: isInt(s.c1, 0, 0xffffff) ? s.c1 : 0xffaa00,
            c2: isInt(s.c2, 0, 0xffffff) ? s.c2 : 0xff55ff,
            speed: isInt(s.speed, 10, 400) ? s.speed : 100,
            animation: s.animation,
            bold: s.bold === true
        };
        if (out.color && !owns(owned, `name:color:${out.color}`)) {
            warnings.push(`nameStyle: colour ${out.color} is not unlocked`);
            out.color = 0;
        }
        if (out.animation && !owns(owned, `name:anim:${out.animation}`)) {
            warnings.push(`nameStyle: animation ${out.animation} is not unlocked`);
            out.animation = 0;
        }
        if (out.bold && !owns(owned, 'name:bold')) {
            warnings.push('nameStyle: bold is not unlocked');
            out.bold = false;
        }
        const line = cleanLine(s.line);
        if (line) {
            if (owns(owned, 'name:line')) {
                out.line = line;
                // colour / animation / bold of the second line (items line:*)
                const ls = s.lineStyle;
                if (ls && typeof ls === 'object' && isInt(ls.color, 0, 7) && isInt(ls.animation, 0, 4)) {
                    const o = {
                        color: owns(owned, `line:color:${ls.color}`) ? ls.color : 0,
                        c1: isInt(ls.c1, 0, 0xffffff) ? ls.c1 : 0xffaa00,
                        c2: isInt(ls.c2, 0, 0xffffff) ? ls.c2 : 0xff55ff,
                        speed: isInt(ls.speed, 10, 400) ? ls.speed : 100,
                        animation: owns(owned, `line:anim:${ls.animation}`) ? ls.animation : 0,
                        bold: ls.bold === true && owns(owned, 'line:bold'),
                    };
                    if (o.color !== ls.color || o.animation !== ls.animation || o.bold !== (ls.bold === true)) {
                        warnings.push('nameStyle: part of the second line style is not unlocked');
                    }
                    if (o.color || o.animation || o.bold) out.lineStyle = o;
                }
            } else {
                warnings.push('nameStyle: the second line is not unlocked');
            }
        }
        return out;
    }

    /** Hats, wings, tails ...: one cosmetic per slot, only what the player unlocked. */
    function cleanCosmetics(c, owned, warnings = []) {
        if (c === null || c === undefined) return null;
        if (typeof c !== 'object' || Array.isArray(c)) throw new HttpError(400, 'Invalid cosmetics.');
        const out = {};
        for (const slot of COSMETIC_SLOTS) {
            const e = c[slot];
            if (e === undefined || e === null) continue;
            if (typeof e !== 'object' || typeof e.id !== 'string' || !ID_RE.test(e.id)) {
                throw new HttpError(400, 'Invalid cosmetic.');
            }
            if (!owns(owned, `cosmetic:${e.id}`)) {
                warnings.push(`cosmetics: ${e.id} is not unlocked`);
                continue;
            }
            const clean = { id: e.id };
            if (isInt(e.color, 0, 0xffffff)) clean.color = e.color;
            if (e.rainbow === true) clean.rainbow = true;
            out[slot] = clean;
        }
        return out;
    }

    /** The skin somebody changed to a short while ago, or null (Minecraft's own data is right then). */
    function recentSkin(text) {
        const s = parse(text);
        return s && Number(s.at) > now() - SKIN_MS ? s : null;
    }

    /** The mod's own view: includes the review state of its own picture. */
    async function ownProfile(uuid) {
        const [rows] = await pool.query(
            'SELECT p.*, u.username AS linked FROM lux_players p LEFT JOIN users u ON u.id = p.user_id WHERE p.uuid = ?',
            [uuid]
        );
        const p = rows[0];
        const cape = parse(p.cape);
        let capeReview = null;
        // Marktplatz-Capes sind schon geprüft - keine "freigegeben"-Meldung im Spiel
        if (cape && !cape.market && (cape.type === 'image' || (cape.type === 'painted' && cape.hash))) {
            const img = await imageRow(cape.hash);
            capeReview = img ? img.status : 'pending';
        }
        return {
            uuid: p.uuid, name: p.name, cape, nameStyle: parse(p.name_style),
            cosmetics: parse(p.cosmetics), skin: recentSkin(p.skin), capeReview, linked: p.linked || null,
            credits: Number(p.credits || 0) + Number(p.bound_credits || 0), bound: Number(p.bound_credits || 0),
            partner: Boolean(p.partner), rev: Number(p.rev || 0),
            gifts: await unseenGifts(p.uuid)
        };
    }

    /** Gifts the player has not seen yet (the mod shows a pop-up, then marks them seen). */
    async function unseenGifts(uuid) {
        const [rows] = await pool.query(
            'SELECT id, from_name, item, created_at FROM lux_gifts WHERE to_uuid = ? AND seen = FALSE ORDER BY id LIMIT 20',
            [uuid]
        );
        return rows.map((r) => ({ id: Number(r.id), from: r.from_name, item: r.item, at: Number(r.created_at) }));
    }

    function listing(row) {
        return {
            id: row.id,
            title: row.title,
            hash: row.image_hash,
            author: row.author || 'Unknown',
            uses: Number(row.uses || 0),
            created: Number(row.created_at || 0),
            image: `/api/lux/images/${row.image_hash}.png`
        };
    }

    // ------------------------------------------------------------------ mod: sign-in

    router.get('/health', (req, res) => res.json({ ok: true }));

    router.post('/auth/start', authLimiter, wrap(async (req, res) => {
        const name = req.body && req.body.name;
        if (typeof name !== 'string' || !/^[A-Za-z0-9_]{1,16}$/.test(name)) throw new HttpError(400, 'Invalid name.');
        const serverId = crypto.randomBytes(16).toString('hex');
        challenges.set(serverId, { name, expires: now() + 120000 });
        res.json({ serverId });
    }));

    router.post('/auth/finish', authLimiter, wrap(async (req, res) => {
        const body = req.body || {};
        const ch = typeof body.serverId === 'string' ? challenges.get(body.serverId) : null;
        if (!ch || ch.expires < now()) throw new HttpError(400, 'Sign-in expired - please try again.');
        challenges.delete(body.serverId);
        let profile = await hasJoined(ch.name, body.serverId).catch(() => null);
        if (!profile && allowOffline && UUID_RE.test(cleanUuid(body.uuid))) {
            // Testing only (LUX_ALLOW_OFFLINE=true): skip the Mojang check.
            profile = { uuid: cleanUuid(body.uuid), name: ch.name };
        }
        if (!profile) throw new HttpError(403, 'Mojang did not confirm the sign-in.');
        const t = now();
        await pool.query(
            `INSERT INTO lux_players (uuid, name, last_seen, created_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (uuid) DO UPDATE SET name = EXCLUDED.name, last_seen = EXCLUDED.last_seen RETURNING uuid`,
            [profile.uuid, profile.name, t, t]
        );
        const [revRows] = await pool.query('SELECT rev, partner FROM lux_players WHERE uuid = ?', [profile.uuid]);
        touch(profile.uuid, revRows[0] ? revRows[0].rev : 0, revRows[0] ? revRows[0].partner : false);
        res.json({ token: await issueToken(profile.uuid), uuid: profile.uuid, name: profile.name });
    }));

    // ------------------------------------------------------------------ mod: own profile

    router.get('/me', wrap(async (req, res) => {
        const p = await requireMod(req);
        res.json(await ownProfile(p.uuid));
    }));

    router.put('/me/profile', writeLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        await loadPrices();
        const body = req.body || {};
        const fields = [];
        const values = [];
        const warnings = [];
        // One bad part (e.g. a cape picture that was rejected) must not throw away the rest.
        const owned = await ownedSet(p.uuid);
        const take = async (key, column, clean) => {
            if (!(key in body)) return;
            let value = null;
            try {
                value = await clean(body[key]);
            } catch (err) {
                if (!(err instanceof HttpError)) throw err;
                warnings.push(`${key}: ${err.message}`);
            }
            fields.push(`${column} = ?`);
            values.push(value ? JSON.stringify(value) : null);
        };
        await take('cape', 'cape', (c) => cleanCape(c, p));
        await take('nameStyle', 'name_style', (s) => cleanNameStyle(s, owned, warnings));
        await take('cosmetics', 'cosmetics', (c) => cleanCosmetics(c, owned, warnings));
        // Did anything others see change? Then raise rev so their clients fetch it right away.
        const before = [p.cape, p.name_style, p.cosmetics];
        const t = now();
        let rev = Number(p.rev || 0);
        const changed = fields.some((f, i) => {
            const col = f.split(' ')[0];
            const old = col === 'cape' ? before[0] : col === 'name_style' ? before[1] : before[2];
            return (old || null) !== (values[i] || null);
        });
        if (changed) {
            rev = Math.max(t, rev + 1);
            fields.push('rev = ?');
            values.push(rev);
        }
        fields.push('last_seen = ?');
        values.push(t);
        await pool.query(`UPDATE lux_players SET ${fields.join(', ')} WHERE uuid = ?`, [...values, p.uuid]);
        touch(p.uuid, rev, p.partner);
        const profile = await ownProfile(p.uuid);
        if (warnings.length) profile.warnings = warnings;
        res.json(profile);
    }));

    // Skin changed in the mod or the launcher. Minecraft servers only send skins when somebody joins,
    // so Lux players get the new one from here. Only the texture name is stored; clients load the
    // picture from Mojang, nobody can show a picture that Mojang does not host.
    router.post('/me/skin', writeLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const { hash, slim } = req.body || {};
        if (typeof hash !== 'string' || !SKIN_RE.test(hash)) throw new HttpError(400, 'Invalid skin.');
        const skin = { hash, slim: slim === true, at: now() };
        await pool.query('UPDATE lux_players SET skin = ? WHERE uuid = ?', [JSON.stringify(skin), p.uuid]);
        await bumpRev([p.uuid]);
        res.json({ skin });
    }));

    router.post('/me/ping', wrap(async (req, res) => {
        const p = await requireMod(req);
        await pool.query('UPDATE lux_players SET last_seen = ? WHERE uuid = ?', [now(), p.uuid]);
        touch(p.uuid, undefined, p.partner);
        res.json({ ok: true });
    }));

    // The player's own picture from the mod. Others see it after an admin approved it.
    router.put('/me/cape-image', uploadLimiter, rawPng, wrap(async (req, res) => {
        const p = await requireMod(req);
        const img = await storeImage(req.body, { ownerUuid: p.uuid, ownerUserId: p.user_id || null });
        await pool.query(
            'INSERT INTO lux_image_uploads (hash, uuid) VALUES (?, ?) ON CONFLICT (hash, uuid) DO NOTHING RETURNING hash',
            [img.hash, p.uuid]
        );
        res.json({ hash: img.hash, width: img.width, height: img.height, status: img.status });
    }));

    // One-time code: opens the website, which links this Minecraft account to the website account.
    router.post('/me/link-code', writeLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const code = crypto.randomBytes(6).toString('hex').toUpperCase();
        linkCodes.set(code, { uuid: p.uuid, expires: now() + LINK_CODE_MS });
        res.json({ code, url: `/capes?link=${code}` });
    }));

    // ------------------------------------------------------------------ mod: other players

    router.get('/players', wrap(async (req, res) => {
        const uuids = String(req.query.uuids || '')
            .split(',')
            .map(cleanUuid)
            .filter((u) => UUID_RE.test(u))
            .slice(0, 200);
        const out = {};
        if (uuids.length) {
            const [rows] = await pool.query(
                `SELECT uuid, name, cape, name_style, cosmetics, skin, rev, free_shop_at, partner FROM lux_players WHERE last_seen > ? AND uuid IN (${uuids.map(() => '?').join(',')})`,
                [now() - ONLINE_MS, ...uuids]
            );
            const capes = rows.map((r) => parse(r.cape));
            const approved = await approvedHashes(capes.filter((c) => c && (c.type === 'image' || c.type === 'painted') && c.hash).map((c) => c.hash));
            // Anti-cheat: nochmal gegen den Besitz prüfen (z.B. Item seitdem kostenpflichtig) - andere
            // sehen nur, was wirklich gekauft oder gratis ist, egal was gespeichert ist.
            await loadPrices();
            const ownedBy = new Map();
            if (rows.length) {
                const [own] = await pool.query(
                    `SELECT uuid, item FROM lux_owned WHERE uuid IN (${rows.map(() => '?').join(',')})`,
                    rows.map((r) => r.uuid)
                );
                for (const o of own) {
                    if (!ownedBy.has(o.uuid)) ownedBy.set(o.uuid, new Set());
                    ownedBy.get(o.uuid).add(o.item);
                }
            }
            const safe = (fn, v, owned) => {
                try {
                    return v ? fn(v, owned) : null;
                } catch (e) {
                    return null;
                }
            };
            rows.forEach((r, i) => {
                let owned = ownedBy.get(r.uuid) || new Set();
                if (r.free_shop_at) owned = withFreeShop(new Set(owned));
                out[r.uuid] = {
                    name: r.name,
                    cape: publicCape(capes[i], approved),
                    nameStyle: safe(cleanNameStyle, parse(r.name_style), owned),
                    cosmetics: safe(cleanCosmetics, parse(r.cosmetics), owned),
                    skin: recentSkin(r.skin),
                    partner: Boolean(r.partner),
                    rev: Number(r.rev || 0)
                };
            });
        }
        // Never cache: a changed cape or name has to show up right away.
        res.set('Cache-Control', 'no-store');
        res.json({ players: out });
    }));

    // Emotes: start/stop your own, ask for the players around you (polled about once a second).
    router.post('/me/emote', writeLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const id = req.body && req.body.emote;
        if (id === null || id === undefined) {
            emotes.delete(p.uuid);
        } else if (typeof id === 'string' && ID_RE.test(id)) {
            const partner = cleanUuid(req.body.partner);
            // Joining somebody's partner emote is free - only starting one needs it unlocked.
            const partnerEmote = UUID_RE.test(partner) ? emotes.get(partner) : null;
            const joining = partnerEmote && partnerEmote.id === id && !partnerEmote.partner;
            if (!joining && !owns(await ownedSet(p.uuid), `emote:${id}`)) throw new HttpError(403, 'This emote is not unlocked.');
            emotes.set(p.uuid, { id, started: now(), partner: UUID_RE.test(partner) ? partner : null });
        } else {
            throw new HttpError(400, 'Invalid emote.');
        }
        touch(p.uuid, undefined, p.partner);
        res.json({ ok: true });
    }));

    router.get('/emotes', (req, res) => {
        const t = now();
        const out = {};
        for (const u of String(req.query.uuids || '').split(',').map(cleanUuid).filter((u) => UUID_RE.test(u)).slice(0, 200)) {
            const e = emotes.get(u);
            if (e && t - e.started < EMOTE_MS) out[u] = { id: e.id, age: t - e.started };
        }
        res.set('Cache-Control', 'no-store');
        res.json({ emotes: out });
    });

    /**
     * Polled by the mod about every 1.5 s with the players in its tab list: who uses Lux, when their
     * profile last changed (rev - the mod refetches only then) and which emote they are doing.
     * Answered from memory; the database is only asked about players never seen before.
     */
    router.post('/live', liveLimiter, wrap(async (req, res) => {
        const list = Array.isArray(req.body && req.body.uuids) ? req.body.uuids : [];
        const uuids = [...new Set(list.map(cleanUuid).filter((u) => UUID_RE.test(u)))].slice(0, 300);
        const t = now();
        // Cracked-/Proxy-Server: dort haben Spieler eine Offline-UUID - der Mod fragt dann per Name nach.
        const names = Array.isArray(req.body && req.body.names)
            ? [...new Set(req.body.names.filter((n) => typeof n === 'string' && /^[A-Za-z0-9_]{1,16}$/.test(n))
                .map((n) => n.toLowerCase()))].slice(0, 100)
            : [];
        const aliases = {};
        if (names.length) {
            const [rows] = await pool.query(
                `SELECT uuid, LOWER(name) AS lname, last_seen FROM lux_players WHERE LOWER(name) IN (${names.map(() => '?').join(',')}) ORDER BY last_seen DESC`,
                names
            );
            for (const r of rows) {
                if (!aliases[r.lname] && Number(r.last_seen) > t - ONLINE_MS) aliases[r.lname] = r.uuid;
            }
        }
        const unknown = uuids.filter((u) => !live.has(u) && !((missing.get(u) || 0) > t));
        if (unknown.length) {
            const [rows] = await pool.query(
                `SELECT uuid, rev, last_seen, partner FROM lux_players WHERE uuid IN (${unknown.map(() => '?').join(',')})`,
                unknown
            );
            const found = new Set();
            for (const r of rows) {
                if (Number(r.last_seen) > t - ONLINE_MS) {
                    live.set(r.uuid, { rev: Number(r.rev || 0), seen: Number(r.last_seen), partner: Boolean(r.partner) });
                    found.add(r.uuid);
                }
            }
            for (const u of unknown) if (!found.has(u)) missing.set(u, t + 20000);
        }
        const out = {};
        for (const u of uuids) {
            const e = live.get(u);
            if (!e || t - e.seen > ONLINE_MS) continue;
            const o = { rev: e.rev };
            // partner flag every poll: the purple Lux icon shows up right after the admin sets it
            if (e.partner !== undefined) o.partner = e.partner;
            const em = emotes.get(u);
            if (em && t - em.started < EMOTE_MS) o.emote = { id: em.id, age: t - em.started, partner: em.partner || null };
            out[u] = o;
        }
        // Playtime: newer mods say whether they are in a world; older ones only send other players there.
        const playing = req.body && (req.body.playing === true || (req.body.playing === undefined && uuids.length > 1));
        let welcome = null;
        if (playing) {
            const me = await liveUuid(req);
            if (me) {
                countPlaytime(me, t);
                welcome = await creators.welcomeLive(me); // free cosmetic after the first creator code
            }
        }
        await loadPrices();
        res.set('Cache-Control', 'no-store');
        // shop: changes with prices, rotation, limited windows, bundles and at 00:00 UTC (new daily shop)
        res.json({ players: out, now: t, shop: Math.max(prices.version, await store.version()), aliases, ...(welcome ? { welcome } : {}) });
    }));

    // ------------------------------------------------------------------ mod: Lux Credits shop

    // Settings the Lux team controls for every client (no login needed).
    router.get('/client-config', wrap(async (req, res) => {
        res.set('Cache-Control', 'public, max-age=300');
        res.json({ discordAppId: String(process.env.LUX_DISCORD_APP_ID || '').trim() });
    }));

    router.get('/shop', wrap(async (req, res) => {
        const p = await requireMod(req);
        await loadPrices();
        res.set('Cache-Control', 'no-store');
        const owned = await ownedSet(p.uuid);
        const extras = await store.shopExtras(owned);
        // not released yet: no NEW badge / banner / popular entry for it either (owners still see theirs)
        const hidden = new Set(extras.hidden.filter((i) => !owned.has(i)));
        extras.hidden = [...hidden];
        const st = await shopStats();
        const stats = { ...st, added: Object.fromEntries(Object.entries(st.added || {}).filter(([i]) => !hidden.has(i))),
            popular: (st.popular || []).filter((i) => !hidden.has(i)) };
        const active = await creators.activeUse(p.uuid);
        res.json({
            credits: Number(p.credits || 0) + Number(p.bound_credits || 0), bound: Number(p.bound_credits || 0),
            version: Math.max(prices.version, await store.version()), owned: [...owned],
            freeShop: Boolean(p.free_shop_at), ...stats, ...extras,
            wishlist: await wishlist(p.uuid),
            creatorCode: active ? { code: active.code, creator: active.name, expiresAt: Number(active.expires_at) } : null,
            welcome: await creators.welcomeView(p.uuid)
        });
    }));

    // ------------------------------------------------------------------ wishlist
    const MAX_WISHES = 100;

    async function wishlist(uuid) {
        const [rows] = await pool.query('SELECT item FROM lux_wishlist WHERE uuid = ? ORDER BY added_at, item', [uuid]);
        return rows.map((r) => r.item);
    }

    // The mod tells the player when something on this list is reduced in the daily shop.
    router.post('/shop/wish', writeLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const item = String((req.body && req.body.item) || '');
        const on = Boolean(req.body && req.body.on);
        await loadPrices();
        if (!on) {
            await pool.query('DELETE FROM lux_wishlist WHERE uuid = ? AND item = ?', [p.uuid, item]);
        } else {
            if (!shop.ITEM_RE.test(item) || shop.value(item) === null) throw new HttpError(404, 'This item does not exist.');
            if (owns(await ownedSet(p.uuid), item)) throw new HttpError(400, 'You already own this.');
            if ((await wishlist(p.uuid)).length >= MAX_WISHES) throw new HttpError(400, `Your wishlist is full (${MAX_WISHES} items).`);
            await pool.query(
                'INSERT INTO lux_wishlist (uuid, item, added_at) VALUES (?, ?, ?) ON CONFLICT (uuid, item) DO NOTHING RETURNING uuid',
                [p.uuid, item, now()]
            );
        }
        res.json({ ok: true, wishlist: await wishlist(p.uuid) });
    }));

    async function logCredits(uuid, delta, balance, reason, actor) {
        await pool.query(
            'INSERT INTO lux_credit_log (uuid, delta, balance, reason, actor, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            [uuid, delta, balance, reason ? String(reason).slice(0, 200) : null, actor || null, now()]
        );
    }

    // Gift an item to another Lux player: the sender pays, the receiver owns it and gets a pop-up.
    router.post('/shop/gift', writeLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const item = String((req.body && req.body.item) || '');
        const name = String((req.body && req.body.name) || '').trim();
        await loadPrices();
        const offer = shop.ITEM_RE.test(item) ? store.offer(item) : null;
        const pr = offer ? offer.price : null;
        if (pr === null) throw new HttpError(404, 'This is not for sale.');
        if (pr === 0) throw new HttpError(400, 'This is free for everybody - no need to gift it.');
        if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) throw new HttpError(400, 'Invalid Minecraft name.');
        const [found] = await pool.query(
            'SELECT uuid, name FROM lux_players WHERE LOWER(name) = ? AND last_seen > 0 ORDER BY last_seen DESC LIMIT 1',
            [name.toLowerCase()]
        );
        const to = found[0];
        if (!to) throw new HttpError(404, `${name} does not use Lux Client.`);
        if (to.uuid === p.uuid) throw new HttpError(400, 'You cannot gift something to yourself.');
        if ((await ownedSet(to.uuid)).has(item)) throw new HttpError(400, `${to.name} already has this.`);
        // gifts only with normal coins: bound daily-reward coins stay with the account that earned them
        const paid = await store.spend(p.uuid, pr, { allowBound: false });
        const credits = paid.credits + paid.bound;
        const [ins] = await pool.query(
            'INSERT INTO lux_owned (uuid, item, price, source, acquired_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (uuid, item) DO NOTHING RETURNING uuid',
            [to.uuid, item, pr, 'gift', now()]
        );
        if (!ins.rows || ins.rows.length === 0) {
            await store.refund(p.uuid, paid);
            throw new HttpError(400, `${to.name} already has this.`);
        }
        await pool.query(
            'INSERT INTO lux_gifts (from_uuid, from_name, to_uuid, item, price, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            [p.uuid, p.name, to.uuid, item, pr, now()]
        );
        await logCredits(p.uuid, -pr, credits, `gift ${item} to ${to.name}`, 'shop');
        await creators.onPurchase(p, item, paid.unbound);
        stats.at = 0;
        await bumpRev([to.uuid]);
        res.json({ ok: true, credits, to: to.name });
    }));

    router.post('/me/gifts/seen', wrap(async (req, res) => {
        const p = await requireMod(req);
        const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).filter((v) => isInt(v, 1, 2 ** 31 - 1)).slice(0, 50);
        for (const id of ids) {
            await pool.query('UPDATE lux_gifts SET seen = TRUE WHERE id = ? AND to_uuid = ?', [id, p.uuid]);
        }
        res.json({ ok: true });
    }));

    router.post('/shop/buy', writeLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const item = String((req.body && req.body.item) || '');
        await loadPrices();
        const offer = shop.ITEM_RE.test(item) ? store.offer(item) : null;
        const pr = offer ? offer.price : null;
        if (pr === null) throw new HttpError(404, 'This is not in the shop right now.');
        const owned = await ownedSet(p.uuid);
        if (owns(owned, item)) throw new HttpError(400, 'You already own this.');
        // Atomic: only takes the coins if there are enough (bound daily coins first).
        const paid = pr > 0 ? await store.spend(p.uuid, pr, { allowBound: true }) : null;
        const [ins] = await pool.query(
            'INSERT INTO lux_owned (uuid, item, price, source, acquired_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (uuid, item) DO NOTHING RETURNING uuid',
            [p.uuid, item, pr, 'shop', now()]
        );
        let bal = paid ? { credits: paid.credits, bound: paid.bound } : { credits: Number(p.credits || 0), bound: Number(p.bound_credits || 0) };
        if (!ins.rows || ins.rows.length === 0) {
            // bought twice at the same moment - give the coins back
            if (paid) bal = await store.refund(p.uuid, paid);
        } else if (paid) {
            await logCredits(p.uuid, -pr, bal.credits + bal.bound, `bought ${item}`, 'shop');
            await creators.onPurchase(p, item, paid.unbound);
            stats.at = 0;
        }
        owned.add(item);
        res.json({ ok: true, credits: bal.credits + bal.bound, bound: bal.bound, owned: [...owned] });
    }));

    // Pictures: approved ones for everybody, others only for the uploader and admins.
    router.get('/images/:file', wrap(async (req, res) => {
        const m = /^([0-9a-f]{64})\.png$/.exec(req.params.file);
        if (!m) throw new HttpError(404, 'Not found.');
        const img = await imageRow(m[1]);
        const file = path.join(imageDir, `${m[1]}.png`);
        if (!img || !fs.existsSync(file)) throw new HttpError(404, 'Not found.');
        if (img.status !== 'approved') {
            const user = webUser(req);
            let allowed = user && (user.role === 'admin' || user.id === img.owner_user_id);
            if (!allowed && user) {
                const [own] = await pool.query('SELECT id FROM lux_capes WHERE image_hash = ? AND user_id = ?', [img.hash, user.id]);
                allowed = own.length > 0;
            }
            if (!allowed) {
                const p = await modPlayer(req);
                allowed = p && (p.uuid === img.owner_uuid || (await uploadedBy(img.hash, p.uuid)));
            }
            if (!allowed) throw new HttpError(404, 'Not found.');
            res.set('Cache-Control', 'private, no-store');
        } else {
            res.set('Cache-Control', 'public, max-age=86400');
        }
        res.set('Content-Type', 'image/png');
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Content-Security-Policy', "default-src 'none'");
        res.sendFile(file);
    }));

    // ------------------------------------------------------------------ website: account link

    router.get('/account', wrap(async (req, res) => {
        const user = requireWeb(req);
        const [rows] = await pool.query(
            'SELECT uuid, name, cape, last_seen FROM lux_players WHERE user_id = ? ORDER BY name',
            [user.id]
        );
        res.json({
            players: rows.map((r) => ({ uuid: r.uuid, name: r.name, cape: parse(r.cape), lastSeen: Number(r.last_seen || 0) }))
        });
    }));

    router.post('/account/link', writeLimiter, wrap(async (req, res) => {
        const user = requireWeb(req);
        const code = String((req.body && req.body.code) || '').trim().toUpperCase();
        const entry = linkCodes.get(code);
        if (!entry || entry.expires < now()) {
            throw new HttpError(400, 'This link has expired - open it again from the game (Lux Account module).');
        }
        linkCodes.delete(code);
        await pool.query('UPDATE lux_players SET user_id = ? WHERE uuid = ?', [user.id, entry.uuid]);
        // Pictures uploaded from the game before linking now belong to this account too.
        await pool.query('UPDATE lux_cape_images SET owner_user_id = ? WHERE owner_uuid = ? AND owner_user_id IS NULL', [user.id, entry.uuid]);
        const [rows] = await pool.query('SELECT uuid, name FROM lux_players WHERE uuid = ?', [entry.uuid]);
        res.json({ ok: true, player: rows[0] });
    }));

    router.delete('/account/players/:uuid', writeLimiter, wrap(async (req, res) => {
        const user = requireWeb(req);
        await pool.query('UPDATE lux_players SET user_id = NULL WHERE uuid = ? AND user_id = ?', [cleanUuid(req.params.uuid), user.id]);
        res.json({ ok: true });
    }));

    // ------------------------------------------------------------------ website: marketplace

    router.get('/capes', wrap(async (req, res) => {
        const sort = req.query.sort === 'top' ? 'c.uses DESC, c.id DESC' : 'c.id DESC';
        const q = String(req.query.q || '').trim().slice(0, 40).toLowerCase();
        const page = Math.max(0, Math.min(1000, parseInt(req.query.page, 10) || 0));
        const args = [];
        let where = "c.status = 'approved'";
        if (q) {
            where += ' AND (LOWER(c.title) LIKE ? OR LOWER(u.username) LIKE ?)';
            args.push(`%${q}%`, `%${q}%`);
        }
        const [rows] = await pool.query(
            `SELECT c.*, u.username AS author FROM lux_capes c LEFT JOIN users u ON u.id = c.user_id
             WHERE ${where} ORDER BY ${sort} LIMIT ${PAGE_SIZE + 1} OFFSET ${page * PAGE_SIZE}`,
            args
        );
        res.json({ items: rows.slice(0, PAGE_SIZE).map(listing), page, more: rows.length > PAGE_SIZE });
    }));

    router.get('/capes/mine', wrap(async (req, res) => {
        const user = requireWeb(req);
        const [rows] = await pool.query(
            'SELECT c.*, u.username AS author FROM lux_capes c LEFT JOIN users u ON u.id = c.user_id WHERE c.user_id = ? ORDER BY c.id DESC',
            [user.id]
        );
        res.json({ items: rows.map((r) => ({ ...listing(r), status: r.status, reason: r.reject_reason || null })) });
    }));

    router.get('/capes/:id', wrap(async (req, res) => {
        const id = parseInt(req.params.id, 10);
        const [rows] = await pool.query(
            "SELECT c.*, u.username AS author, u.avatar AS author_avatar FROM lux_capes c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ? AND c.status = 'approved'",
            [Number.isFinite(id) && id > 0 ? id : 0]
        );
        const row = rows[0];
        if (!row) throw new HttpError(404, 'Not found.');
        const [[wearing]] = await pool.query('SELECT COUNT(*) AS n FROM lux_players WHERE cape LIKE ?', [`%${row.image_hash}%`]);
        const [others] = await pool.query(
            `SELECT c.*, u.username AS author FROM lux_capes c LEFT JOIN users u ON u.id = c.user_id
             WHERE c.user_id = ? AND c.id <> ? AND c.status = 'approved' ORDER BY c.uses DESC, c.id DESC LIMIT 6`,
            [row.user_id, row.id]
        );
        const [[authorStats]] = await pool.query(
            "SELECT COUNT(*) AS capes, COALESCE(SUM(uses), 0) AS uses FROM lux_capes WHERE user_id = ? AND status = 'approved'",
            [row.user_id]
        );
        res.json({
            ...listing(row),
            authorAvatar: row.author_avatar || null,
            wearing: Number(wearing.n || 0),
            authorCapes: Number(authorStats.capes || 0),
            authorUses: Number(authorStats.uses || 0),
            more: others.map(listing)
        });
    }));

    // Skin of a Minecraft player for the 3D preview (PNG, model in X-Skin-Model). Cached for an hour.
    router.get('/skin/:name', skinLimiter, wrap(async (req, res) => {
        const name = String(req.params.name || '');
        if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) throw new HttpError(400, 'Not a Minecraft name.');
        const key = name.toLowerCase();
        let hit = skins.get(key);
        if (!hit || now() - hit.at > 60 * 60 * 1000) {
            let skin = null;
            try {
                skin = await fetchSkin(name);
            } catch {
                skin = null;
            }
            hit = { at: now(), skin };
            if (skins.size > 2000) skins.delete(skins.keys().next().value);
            skins.set(key, hit);
        }
        if (!hit.skin) throw new HttpError(404, 'No such Minecraft player.');
        res.set('Content-Type', 'image/png');
        res.set('Cache-Control', 'public, max-age=3600');
        res.set('X-Skin-Model', hit.skin.slim ? 'slim' : 'classic');
        res.set('X-Skin-Name', hit.skin.name || name);
        res.set('Access-Control-Expose-Headers', 'X-Skin-Model, X-Skin-Name');
        res.send(hit.skin.png);
    }));

    // Upload: PNG as the request body, title as ?title=. Goes into the review queue.
    router.post('/capes', uploadLimiter, rawPng, wrap(async (req, res) => {
        const user = requireWeb(req);
        const title = String(req.query.title || '').trim().replace(/\s+/g, ' ').slice(0, 40);
        if (title.length < 2) throw new HttpError(400, 'Please give the cape a name (at least 2 characters).');
        const [[counts]] = await pool.query(
            "SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending FROM lux_capes WHERE user_id = ?",
            [user.id]
        );
        if (Number(counts.total || 0) >= MAX_CAPES_PER_USER) {
            throw new HttpError(400, `You already have ${MAX_CAPES_PER_USER} capes - delete one first.`);
        }
        if (Number(counts.pending || 0) >= MAX_PENDING_PER_USER) {
            throw new HttpError(400, `You already have ${MAX_PENDING_PER_USER} capes waiting for review - please wait until they are checked.`);
        }
        const img = await storeImage(req.body, { ownerUserId: user.id });
        if (img.status === 'rejected') throw new HttpError(400, 'This picture was rejected by the moderators.');
        const [result] = await pool.query(
            'INSERT INTO lux_capes (user_id, title, image_hash, status, created_at) VALUES (?, ?, ?, ?, ?)',
            [user.id, title, img.hash, 'pending', now()]
        );
        modNotify.notify('cape', { Name: title, From: user.username, Where: 'Cape marketplace' });
        res.status(201).json({
            ...listing({ id: result.insertId, title, image_hash: img.hash, author: user.username, uses: 0, created_at: now() }),
            status: 'pending'
        });
    }));

    // Put a marketplace cape on the linked Minecraft account(s).
    router.post('/capes/:id/use', writeLimiter, wrap(async (req, res) => {
        const user = requireWeb(req);
        const [rows] = await pool.query("SELECT * FROM lux_capes WHERE id = ? AND status = 'approved'", [parseInt(req.params.id, 10) || 0]);
        const cape = rows[0];
        if (!cape) throw new HttpError(404, 'Not found.');
        const [players] = await pool.query('SELECT uuid FROM lux_players WHERE user_id = ?', [user.id]);
        const wanted = cleanUuid(req.body && req.body.uuid);
        const targets = players.filter((p) => !wanted || p.uuid === wanted);
        if (targets.length === 0) {
            throw new HttpError(400, 'Link your Minecraft account first: in the game, Lux Account module -> "Link website account".');
        }
        // "at": the mod switches to this cape by itself when it sees a newer website choice.
        const value = JSON.stringify({ type: 'image', hash: cape.image_hash, market: cape.id, at: now() });
        // nur zählen, wenn mindestens ein Account es vorher noch nicht trug (kein Hochklicken)
        const [rows2] = await pool.query(`SELECT uuid, cape FROM lux_players WHERE uuid IN (${targets.map(() => '?').join(',')})`,
            targets.map((t) => t.uuid));
        const fresh = rows2.filter((r) => { const c = parse(r.cape); return !(c && Number(c.market) === Number(cape.id)); });
        wearThrottle(`web:${user.id}`);
        for (const p of targets) {
            await pool.query('UPDATE lux_players SET cape = ? WHERE uuid = ?', [value, p.uuid]);
        }
        await bumpRev(targets.map((p) => p.uuid));
        if (fresh.length > 0) await pool.query('UPDATE lux_capes SET uses = uses + 1 WHERE id = ?', [cape.id]);
        res.json({ ok: true, players: targets.length });
    }));

    // Höchstens ein Cape-Wechsel alle 3 Sekunden pro Spieler/Konto.
    const wearAt = new Map();
    function wearThrottle(key) {
        const t = now();
        if (t - (wearAt.get(key) || 0) < 3000) throw new HttpError(429, 'Slow down - wait a moment before changing your cape again.');
        wearAt.set(key, t);
        if (wearAt.size > 20000) wearAt.clear();
    }

    // Put a marketplace cape on from inside the game (Lux Client, "Capes" tab) - no website account needed.
    router.post('/capes/:id/wear', writeLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const [rows] = await pool.query("SELECT * FROM lux_capes WHERE id = ? AND status = 'approved'", [parseInt(req.params.id, 10) || 0]);
        const cape = rows[0];
        if (!cape) throw new HttpError(404, 'This cape is not in the marketplace (any more).');
        // Trägt man es schon, zählt es nicht nochmal (sonst ließe sich der Zähler hochklicken)
        const current = parse(p.cape);
        const already = !!(current && Number(current.market) === Number(cape.id));
        wearThrottle(p.uuid);
        // "at": the mod switches to this cape by itself (same as the website button)
        const value = JSON.stringify({ type: 'image', hash: cape.image_hash, market: cape.id, at: now() });
        await pool.query('UPDATE lux_players SET cape = ? WHERE uuid = ?', [value, p.uuid]);
        await bumpRev([p.uuid]);
        if (!already) await pool.query('UPDATE lux_capes SET uses = uses + 1 WHERE id = ?', [cape.id]);
        res.json({ ok: true, already, title: cape.title });
    }));

    router.delete('/capes/:id', writeLimiter, wrap(async (req, res) => {
        const user = webUser(req);
        if (!user) throw new HttpError(401, 'Please sign in first.');
        const [rows] = await pool.query('SELECT * FROM lux_capes WHERE id = ?', [parseInt(req.params.id, 10) || 0]);
        const cape = rows[0];
        if (!cape) throw new HttpError(404, 'Not found.');
        if (cape.user_id !== user.id && user.role !== 'admin') throw new HttpError(403, 'That is not your cape.');
        await pool.query('DELETE FROM lux_capes WHERE id = ?', [cape.id]);
        if (user.role === 'admin' && cape.user_id !== user.id) await audit(user, 'lux_cape.delete', 'lux_cape', cape.id, cape.title);
        res.json({ ok: true });
    }));

    // ------------------------------------------------------------------ admin: moderation

    router.get('/admin/queue', wrap(async (req, res) => {
        requireAdmin(req);
        const [capes] = await pool.query(
            `SELECT c.*, u.username AS author, i.width, i.height FROM lux_capes c
             LEFT JOIN users u ON u.id = c.user_id LEFT JOIN lux_cape_images i ON i.hash = c.image_hash
             WHERE c.status = 'pending' ORDER BY c.id`
        );
        // Pictures from the game that are not part of a pending marketplace upload.
        const [images] = await pool.query(
            `SELECT i.*, p.name AS player, u.username AS account FROM lux_cape_images i
             LEFT JOIN lux_players p ON p.uuid = i.owner_uuid LEFT JOIN users u ON u.id = i.owner_user_id
             WHERE i.status = 'pending' ORDER BY i.created_at`
        );
        const pendingMarketHashes = new Set(capes.map((c) => c.image_hash));
        res.json({
            capes: capes.map((c) => ({ ...listing(c), width: c.width, height: c.height })),
            images: images
                .filter((i) => !pendingMarketHashes.has(i.hash))
                .map((i) => ({
                    hash: i.hash,
                    width: i.width,
                    height: i.height,
                    player: i.player || null,
                    account: i.account || null,
                    created: Number(i.created_at || 0),
                    image: `/api/lux/images/${i.hash}.png`
                }))
        });
    }));

    router.get('/admin/capes', wrap(async (req, res) => {
        requireAdmin(req);
        const [rows] = await pool.query(
            `SELECT c.*, u.username AS author FROM lux_capes c LEFT JOIN users u ON u.id = c.user_id
             WHERE c.status = 'approved' ORDER BY c.id DESC LIMIT 500`
        );
        res.json({ items: rows.map(listing) });
    }));

    async function setImageStatus(hash, status, admin, reason) {
        await pool.query(
            'UPDATE lux_cape_images SET status = ?, reject_reason = ?, reviewed_by = ?, reviewed_at = ? WHERE hash = ?',
            [status, status === 'rejected' ? reason : null, admin.id, now(), hash]
        );
        await bumpWearers(hash);
    }

    router.post('/admin/capes/:id/:action', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const action = req.params.action;
        if (action !== 'approve' && action !== 'reject') throw new HttpError(400, 'Invalid action.');
        const [rows] = await pool.query('SELECT * FROM lux_capes WHERE id = ?', [parseInt(req.params.id, 10) || 0]);
        const cape = rows[0];
        if (!cape) throw new HttpError(404, 'Not found.');
        const reason = String((req.body && req.body.reason) || '').trim().slice(0, 500) || 'Does not follow the cape rules.';
        if (action === 'approve') {
            await pool.query("UPDATE lux_capes SET status = 'approved', reject_reason = NULL, reviewed_at = ? WHERE id = ?", [now(), cape.id]);
            await setImageStatus(cape.image_hash, 'approved', admin, null);
            await notify(cape.user_id, `Your cape "${cape.title}" was approved and is now in the marketplace.`, 'success');
        } else {
            await pool.query("UPDATE lux_capes SET status = 'rejected', reject_reason = ?, reviewed_at = ? WHERE id = ?", [reason, now(), cape.id]);
            // The picture goes too (so nobody keeps wearing it), unless another approved listing uses it.
            const [others] = await pool.query(
                "SELECT id FROM lux_capes WHERE image_hash = ? AND status = 'approved' AND id <> ?",
                [cape.image_hash, cape.id]
            );
            if (others.length === 0) await setImageStatus(cape.image_hash, 'rejected', admin, reason);
            await notify(cape.user_id, `Your cape "${cape.title}" was ${cape.status === 'approved' ? 'removed' : 'rejected'}. Reason: ${reason}`, 'warning');
        }
        await audit(admin, `lux_cape.${action}`, 'lux_cape', cape.id, action === 'reject' ? reason : cape.title);
        res.json({ success: true });
    }));

    router.post('/admin/images/:hash/:action', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const action = req.params.action;
        if (action !== 'approve' && action !== 'reject') throw new HttpError(400, 'Invalid action.');
        const img = HASH_RE.test(req.params.hash) ? await imageRow(req.params.hash) : null;
        if (!img) throw new HttpError(404, 'Not found.');
        const reason = String((req.body && req.body.reason) || '').trim().slice(0, 500) || 'Does not follow the cape rules.';
        await setImageStatus(img.hash, action === 'approve' ? 'approved' : 'rejected', admin, reason);
        if (action === 'reject') {
            await pool.query("UPDATE lux_capes SET status = 'rejected', reject_reason = ? WHERE image_hash = ?", [reason, img.hash]);
        }
        const [owners] = await pool.query('SELECT user_id FROM lux_players WHERE uuid = ?', [img.owner_uuid || '']);
        const ownerId = img.owner_user_id || (owners[0] && owners[0].user_id);
        await notify(ownerId, action === 'approve'
            ? 'Your in-game cape picture was approved - other Lux players can see it now.'
            : `Your in-game cape picture was rejected. Reason: ${reason}`, action === 'approve' ? 'success' : 'warning');
        await audit(admin, `lux_image.${action}`, 'lux_image', img.hash, action === 'reject' ? reason : null);
        res.json({ success: true });
    }));

    // ------------------------------------------------------------------ admin: Lux players & credits

    async function playerRow(uuid) {
        const [rows] = await pool.query('SELECT * FROM lux_players WHERE uuid = ?', [uuid]);
        return rows[0] || null;
    }

    /** By Minecraft name; unknown names are looked up at Mojang and added (credits for giveaways). */
    async function findPlayer(name) {
        const clean = String(name || '').trim();
        if (!/^[A-Za-z0-9_]{1,16}$/.test(clean)) throw new HttpError(400, 'Invalid Minecraft name.');
        const [rows] = await pool.query(
            'SELECT * FROM lux_players WHERE LOWER(name) = ? ORDER BY last_seen DESC LIMIT 1',
            [clean.toLowerCase()]
        );
        if (rows[0]) return rows[0];
        const profile = await lookupName(clean).catch(() => null);
        if (!profile) throw new HttpError(404, `No Minecraft account called ${clean}.`);
        const existing = await playerRow(profile.uuid);
        if (existing) return existing;
        await pool.query(
            'INSERT INTO lux_players (uuid, name, last_seen, created_at) VALUES (?, ?, ?, ?) RETURNING uuid',
            [profile.uuid, profile.name, 0, now()]
        );
        return playerRow(profile.uuid);
    }

    async function panel(uuid) {
        const p = await playerRow(uuid);
        if (!p) throw new HttpError(404, 'Not found.');
        const [owned] = await pool.query('SELECT item, price, source, acquired_at FROM lux_owned WHERE uuid = ? ORDER BY acquired_at DESC', [uuid]);
        const [log] = await pool.query('SELECT delta, balance, reason, actor, created_at FROM lux_credit_log WHERE uuid = ? ORDER BY id DESC LIMIT 25', [uuid]);
        const [acc] = p.user_id ? await pool.query('SELECT username FROM users WHERE id = ?', [p.user_id]) : [[]];
        const socialBan = await friends.socialBan(uuid);
        return {
            uuid: p.uuid,
            name: p.name,
            credits: Number(p.credits || 0),
            bound: Number(p.bound_credits || 0),
            partner: Boolean(p.partner),
            streak: Number(p.daily_streak || 0),
            online: Number(p.last_seen || 0) > now() - ONLINE_MS,
            lastSeen: Number(p.last_seen || 0),
            account: acc[0] ? acc[0].username : null,
            cosmetics: parse(p.cosmetics),
            nameStyle: parse(p.name_style),
            socialBan,
            playtime: Number(p.playtime_ms || 0),
            freeShopAt: p.free_shop_at ? Number(p.free_shop_at) : null,
            cape: parse(p.cape),
            owned: owned.map((o) => ({ item: o.item, price: Number(o.price), source: o.source, at: Number(o.acquired_at) })),
            log: log.map((l) => ({ delta: Number(l.delta), balance: Number(l.balance), reason: l.reason, actor: l.actor, at: Number(l.created_at) }))
        };
    }

    async function addCredits(uuid, delta, reason, admin) {
        const p = await playerRow(uuid);
        if (!p) throw new HttpError(404, 'Not found.');
        // One step in the database, so a purchase at the same moment is not overwritten.
        const [upd] = await pool.query(
            'UPDATE lux_players SET credits = CASE WHEN credits + ? < 0 THEN 0 ELSE credits + ? END WHERE uuid = ? RETURNING credits',
            [delta, delta, uuid]
        );
        const balance = Number(upd.rows[0].credits);
        await logCredits(uuid, delta < 0 ? Math.max(delta, -Number(p.credits || 0)) : delta, balance, reason || (delta > 0 ? 'Giveaway' : 'Removed by an admin'), admin.username);
        await audit(admin, delta >= 0 ? 'lux_credits.add' : 'lux_credits.remove', 'lux_player', p.name, `${delta} (${reason || '-'})`);
        return balance;
    }

    /** After taking something away: remove it from what the player currently wears. */
    async function restrip(uuid) {
        const p = await playerRow(uuid);
        const owned = await ownedSet(uuid);
        const cos = p.cosmetics ? cleanCosmetics(parse(p.cosmetics), owned) : null;
        const ns = p.name_style ? cleanNameStyle(parse(p.name_style), owned) : null;
        const rev = Math.max(now(), Number(p.rev || 0) + 1);
        await pool.query('UPDATE lux_players SET cosmetics = ?, name_style = ?, rev = ? WHERE uuid = ?',
            [cos ? JSON.stringify(cos) : null, ns ? JSON.stringify(ns) : null, rev, uuid]);
        if (live.has(uuid)) live.get(uuid).rev = rev;
    }

    router.get('/admin/players', wrap(async (req, res) => {
        requireAdmin(req);
        const p = await findPlayer(req.query.name);
        res.json(await panel(p.uuid));
    }));

    router.get('/admin/players/:uuid', wrap(async (req, res) => {
        requireAdmin(req);
        res.json(await panel(cleanUuid(req.params.uuid)));
    }));

    router.get('/admin/shop', wrap(async (req, res) => {
        requireAdmin(req);
        await loadPrices(true);
        res.json({ prices: priceList() });
    }));

    // Every item with its default and current price (admin -> Lux Shop).
    router.get('/admin/prices', wrap(async (req, res) => {
        requireAdmin(req);
        await loadPrices(true);
        const items = [...new Set([...Object.keys(shop.PRICES), ...Object.keys(shop.EXCLUSIVE), ...prices.overrides.keys()])].map((item) => ({
            item,
            name: shop.itemName(item),
            category: shop.category(item),
            default: shop.price(item),
            price: priceOf(item),
            overridden: prices.overrides.has(item),
        }));
        res.json({ items, version: prices.version });
    }));

    // Set a price (number >= 0), take it off sale (forSale: false) or reset to the default (price: null).
    router.put('/admin/prices', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const body = req.body || {};
        const item = String(body.item || '');
        if (!shop.ITEM_RE.test(item) || (shop.price(item) === null && !prices.overrides.has(item))) {
            throw new HttpError(400, 'Unknown item.');
        }
        let value;
        if (body.forSale === false) value = -1;
        else if (body.price === null || body.price === undefined) value = null;
        else if (isInt(body.price, 0, 1000000)) value = body.price;
        else throw new HttpError(400, 'Price must be a whole number from 0 to 1,000,000.');
        const t = Math.max(now(), prices.version + 1);
        await pool.query(
            `INSERT INTO lux_prices (item, price, updated_at, updated_by) VALUES (?, ?, ?, ?)
             ON CONFLICT (item) DO UPDATE SET price = EXCLUDED.price, updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by RETURNING item`,
            [item, value, t, admin.username || String(admin.id)]
        );
        await loadPrices(true);
        await audit(admin, 'lux_price.set', 'lux_price', item, value === null ? 'default' : value < 0 ? 'not for sale' : String(value));
        res.json({ success: true, item, price: priceOf(item), version: prices.version });
    }));

    router.post('/admin/players/:uuid/credits', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const delta = Number(req.body && req.body.delta);
        if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 10000000) throw new HttpError(400, 'Invalid amount.');
        const credits = await addCredits(cleanUuid(req.params.uuid), delta, req.body.reason, admin);
        // the mod sees its own rev change and reloads shop + profile right away
        await bumpRev([cleanUuid(req.params.uuid)]);
        res.json({ success: true, credits });
    }));

    router.post('/admin/players/:uuid/grant', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const uuid = cleanUuid(req.params.uuid);
        const item = String((req.body && req.body.item) || '');
        if (!shop.ITEM_RE.test(item) || (shop.price(item) === null && !shop.isExclusive(item) && !prices.overrides.has(item))) throw new HttpError(400, 'Unknown item.');
        if (!(await playerRow(uuid))) throw new HttpError(404, 'Not found.');
        await pool.query(
            'INSERT INTO lux_owned (uuid, item, price, source, acquired_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (uuid, item) DO NOTHING RETURNING uuid',
            [uuid, item, 0, 'admin', now()]
        );
        await audit(admin, 'lux_item.grant', 'lux_player', uuid, item);
        await bumpRev([uuid]);
        res.json({ success: true });
    }));

    router.post('/admin/players/:uuid/revoke', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const uuid = cleanUuid(req.params.uuid);
        const item = String((req.body && req.body.item) || '');
        await pool.query('DELETE FROM lux_owned WHERE uuid = ? AND item = ?', [uuid, item]);
        await restrip(uuid);
        await audit(admin, 'lux_item.revoke', 'lux_player', uuid, item);
        await bumpRev([uuid]);
        res.json({ success: true });
    }));

    router.post('/admin/players/:uuid/reset-line', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const uuid = cleanUuid(req.params.uuid);
        const p = await playerRow(uuid);
        if (!p) throw new HttpError(404, 'Not found.');
        const ns = parse(p.name_style);
        if (ns) { delete ns.line; delete ns.lineStyle; }
        const rev = Math.max(now(), Number(p.rev || 0) + 1);
        await pool.query('UPDATE lux_players SET name_style = ?, rev = ? WHERE uuid = ?', [ns ? JSON.stringify(ns) : null, rev, uuid]);
        if (live.has(uuid)) live.get(uuid).rev = rev;
        await audit(admin, 'lux_name.reset_line', 'lux_player', p.name, ns ? null : 'no style');
        res.json({ success: true });
    }));

    router.post('/admin/players/:uuid/reset-cosmetics', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const uuid = cleanUuid(req.params.uuid);
        const p = await playerRow(uuid);
        if (!p) throw new HttpError(404, 'Not found.');
        const rev = Math.max(now(), Number(p.rev || 0) + 1);
        await pool.query('UPDATE lux_players SET cosmetics = NULL, rev = ? WHERE uuid = ?', [rev, uuid]);
        if (live.has(uuid)) live.get(uuid).rev = rev;
        await audit(admin, 'lux_cosmetics.reset', 'lux_player', p.name, null);
        res.json({ success: true });
    }));

    // Quick giveaway: Minecraft name + amount.
    router.post('/admin/credits/give', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const amount = Number(req.body && req.body.amount);
        if (!Number.isInteger(amount) || amount <= 0 || amount > 10000000) throw new HttpError(400, 'Invalid amount.');
        const p = await findPlayer(req.body.name);
        const credits = await addCredits(p.uuid, amount, req.body.reason || 'Giveaway', admin);
        await bumpRev([p.uuid]);
        res.json({ success: true, name: p.name, uuid: p.uuid, credits });
    }));

    // ------------------------------------------------------------------ friends, chat, invites

    const friends = attachFriends(router, { requireMod, requireAdmin, audit, wrap, HttpError,
        hostInfo: (name) => (router.luxHost ? router.luxHost.info(name) : null),
        hostOnline: (name) => !!(router.luxHost && router.luxHost.worlds().some((w) => w.name.toLowerCase() === name)) });
    router.luxFriends = friends; // for tests (picture clean-up)

    // ------------------------------------------------------------------ redeem codes

    attachRedeem(router, {
        requireMod, requireWeb, requireAdmin, audit, wrap, HttpError, bumpRev,
        ownedSet: async (uuid) => { await loadPrices(); return ownedSet(uuid); },
        knownItem: (item) => shop.ITEM_RE.test(item) && (shop.price(item) !== null || shop.isExclusive(item) || prices.overrides.has(item)),
        unlockFreeShop,
        resetStats: () => { stats.at = 0; },
        addCredits: async (uuid, amount, reason) => {
            const [upd] = await pool.query('UPDATE lux_players SET credits = credits + ? WHERE uuid = ? RETURNING credits', [amount, uuid]);
            const balance = Number(upd.rows[0].credits);
            await logCredits(uuid, amount, balance, reason, 'code');
            return balance;
        },
    });

    // ------------------------------------------------------------------ daily shop, bundles, daily rewards, creators

    const resetStats = () => { stats.at = 0; };
    let creators = null;
    const store = attachStore(router, {
        priceOf, priceList, loadPrices, requireMod, requireAdmin, audit, wrap, HttpError, logCredits, resetStats,
        ownedSet: async (uuid) => { await loadPrices(); return ownedSet(uuid); },
        onPurchase: (player, item, unbound) => creators.onPurchase(player, item, unbound),
        bumpRev
    });
    /** The approved cape these players are wearing right now: { image, id, name }. */
    async function capesOf(uuids) {
        const out = new Map();
        if (!uuids.length) return out;
        const [rows] = await pool.query(`SELECT uuid, cape FROM lux_players WHERE uuid IN (${uuids.map(() => '?').join(',')})`, uuids);
        const capes = rows.map((r) => parse(r.cape));
        const approved = await approvedHashes(capes.filter((c) => c && (c.type === 'image' || c.type === 'painted') && c.hash).map((c) => c.hash));
        for (let i = 0; i < rows.length; i++) {
            const cape = publicCape(capes[i], approved);
            if (!cape || !cape.hash || !approved.has(cape.hash)) continue;
            // a cape from the marketplace has a name and a page of its own
            const [market] = cape.market ? await pool.query("SELECT id, title FROM lux_capes WHERE id = ? AND status = 'approved'", [cape.market]) : [[]];
            out.set(rows[i].uuid, { image: `/api/lux/images/${cape.hash}.png`, id: market[0] ? Number(market[0].id) : null, name: market[0] ? market[0].title : null });
        }
        return out;
    }
    creators = attachCreators(router, {
        capesOf,
        requireMod, requireWeb, requireAdmin, audit, wrap, HttpError, store, logCredits, resetStats,
        bumpRev: (uuid) => bumpRev([uuid]),
        ownedSet: async (uuid) => { await loadPrices(); return ownedSet(uuid); },
        pendingPlay: (uuid) => (playtime.get(uuid) || { pending: 0 }).pending
    });
    const daily = attachDaily(router, {
        requireMod, requireWeb, requireAdmin, audit, wrap, HttpError, store, logCredits, resetStats,
        ownedSet: async (uuid) => { await loadPrices(); return ownedSet(uuid); },
        pendingPlay: (uuid) => (playtime.get(uuid) || { pending: 0 }).pending
    });
    // "Host World" relay (TCP, started from server.js) + its admin page
    router.luxHost = attachHost(router, { requireAdmin, wrap, HttpError, tokenPlayer });
    router.luxStore = store;
    router.luxDaily = daily;
    router.luxCreators = creators;

    // ------------------------------------------------------------------ errors

    router.use((req, res) => res.status(404).json({ error: 'Unknown address.' }));

    // eslint-disable-next-line no-unused-vars
    router.use((err, req, res, next) => {
        if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
        if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'The picture may be at most 12 MB.' });
        console.error('[LuxCosmetics]', err);
        res.status(500).json({ error: 'Server error.' });
    });

    const cleanup = setInterval(async () => {
        const t = now();
        for (const [k, v] of challenges) if (v.expires < t) challenges.delete(k);
        for (const [k, v] of linkCodes) if (v.expires < t) linkCodes.delete(k);
        for (const [k, v] of emotes) if (t - v.started > EMOTE_MS) emotes.delete(k);
        for (const [k, v] of live) if (t - v.seen > ONLINE_MS) live.delete(k);
        for (const [k, v] of missing) if (v < t) missing.delete(k);
        for (const [k, v] of liveTokens) if (v.until < t) liveTokens.delete(k);
        try {
            await pool.query('DELETE FROM lux_tokens WHERE expires < ?', [t]);
        } catch {
            // next round
        }
    }, 10 * 60 * 1000);
    cleanup.unref();

    router.flushPlaytime = flushPlaytime; // tests
    return router;
}

module.exports = createLuxRouter;
module.exports.HttpError = HttpError;
module.exports.mojangSkin = mojangSkin;
