/* Lux Client mod: friends, direct messages and server invites (like Discord, without voice).

   - Friends are Minecraft accounts that signed in with the Lux mod. A request goes out by
     Minecraft name; the other side accepts, declines or blocks.
   - Blocking ends the friendship, removes open requests and stops further requests and
     messages from that player. Muting only silences notifications (the mod reads the flag).
   - Online status lives in memory: the mod sends a heartbeat every few seconds with what it
     is doing (menu, singleplayer or the server's public name) and gets new messages back.
   - Invites: "come to my server" - only valid while the sender is still on that server.
   - Admins can ban a player from the whole social feature (lux_social_bans).
   - Friend cap: MAX_FRIENDS per player, checked on both sides before a friendship starts.
   - Pictures in chat (up to 4 per message): uploaded one by one to /friends/images, then sent
     with the message. The server never keeps or serves the uploaded bytes: it checks the magic
     bytes (PNG, JPEG, WebP only), lets sharp/libvips decode them with a pixel limit, and stores a
     fresh WebP (full size + thumbnail) without any metadata. Pictures are only served to the
     two players of the chat, as image/webp with nosniff and a sandbox CSP.
   - Which server a friend is on (luxServers.js): big public servers always by name + icon; other
     servers only if the player shares them (account setting share_server, default on) and joined
     by a domain. Raw IPs always show as "on a private server". The server decides this from the
     real address, so old mods follow the same rules. */

const crypto = require('crypto');
const express = require('express');
const sharp = require('sharp');
const { rateLimit } = require('express-rate-limit');
const pool = require('./database');
const { getStorage } = require('./storage');
const servers = require('./luxServers');

const ONLINE_MS = 45 * 1000;
// Friend cap (both sides). 200 keeps lists and the online poll cheap; change it here.
const MAX_FRIENDS = 200;
const MAX_OUTGOING = 50;
const MAX_TEXT = 500;
const PAGE = 50;
const KEEP_MESSAGES_MS = 180 * 86400000;
const UUID_RE = /^[0-9a-f]{32}$/;

// Pictures in chat
const MAX_IMAGES_PER_MESSAGE = 4;
const MAX_IMAGE_UPLOAD = 10 * 1024 * 1024;       // raw upload
const MAX_INPUT_PIXELS = 50 * 1000 * 1000;       // decoded size the server will even try
const MAX_INPUT_SIDE = 12000;
const FULL_SIDE = 2048;                          // what is stored and served
const THUMB_SIDE = 480;
const IMAGES_PER_DAY = 150;
const UNSENT_IMAGE_MS = 2 * 3600 * 1000;         // uploaded but never sent -> deleted
const IMAGE_ID_RE = /^[0-9a-f]{32}$/;
const imageKey = (id, size) => `chatimages/${id.slice(0, 2)}/${id}${size === 'thumb' ? '-t' : ''}.webp`;

/** Which picture format the bytes really are (by magic bytes), or null. */
function sniffImage(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
    if (buf[0] === 0x89 && buf.slice(1, 8).equals(Buffer.from([0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
    return null;
}

/**
 * Checks an uploaded picture and re-encodes it. Throws { status, message } on anything odd.
 * Returns { full, thumb } (WebP buffers without metadata) and their sizes.
 */
async function reencodeImage(buf) {
    const fail = (message) => Object.assign(new Error(message), { status: 400 });
    const kind = sniffImage(buf);
    if (!kind) throw fail('Only PNG, JPEG or WebP pictures are allowed.');
    const opts = { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'error', pages: 1 };
    let meta;
    try {
        meta = await sharp(buf, opts).metadata();
    } catch {
        throw fail('This picture could not be read.');
    }
    if (meta.format !== kind) throw fail('The picture does not match its file type.');
    const w = Number(meta.width) || 0;
    const h = Number(meta.pageHeight || meta.height) || 0;
    if (!w || !h || w > MAX_INPUT_SIDE || h > MAX_INPUT_SIDE || w * h > MAX_INPUT_PIXELS) {
        throw fail(`The picture is too large (at most ${MAX_INPUT_SIDE} pixels per side).`);
    }
    const render = async (side, quality) => {
        const { data, info } = await sharp(buf, opts)
            .rotate() // apply EXIF orientation, then all metadata is dropped
            .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
            .toColourspace('srgb')
            .webp({ quality, effort: 4 })
            .toBuffer({ resolveWithObject: true });
        return { data, w: info.width, h: info.height };
    };
    try {
        const full = await render(FULL_SIDE, 82);
        const thumb = await render(THUMB_SIDE, 75);
        return { full, thumb };
    } catch {
        throw fail('This picture could not be read.');
    }
}

const now = () => Date.now();
const cleanUuid = (v) => (typeof v === 'string' ? v.replace(/-/g, '').toLowerCase() : '');

async function createFriendTables(connection) {
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_friends (
            a_uuid VARCHAR(32) NOT NULL,
            b_uuid VARCHAR(32) NOT NULL,
            created_at BIGINT NOT NULL DEFAULT 0,
            PRIMARY KEY (a_uuid, b_uuid)
        )
    `);
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_friends_b ON lux_friends(b_uuid)');
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_friend_requests (
            from_uuid VARCHAR(32) NOT NULL,
            to_uuid VARCHAR(32) NOT NULL,
            created_at BIGINT NOT NULL DEFAULT 0,
            PRIMARY KEY (from_uuid, to_uuid)
        )
    `);
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_friend_requests_to ON lux_friend_requests(to_uuid)');
    // uuid blocked blocked_uuid / uuid muted muted_uuid
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_blocks (
            uuid VARCHAR(32) NOT NULL,
            blocked_uuid VARCHAR(32) NOT NULL,
            created_at BIGINT NOT NULL DEFAULT 0,
            PRIMARY KEY (uuid, blocked_uuid)
        )
    `);
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_mutes (
            uuid VARCHAR(32) NOT NULL,
            muted_uuid VARCHAR(32) NOT NULL,
            PRIMARY KEY (uuid, muted_uuid)
        )
    `);
    // kind: 'text' or 'invite' (body is then JSON {server, address})
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_messages (
            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            from_uuid VARCHAR(32) NOT NULL,
            to_uuid VARCHAR(32) NOT NULL,
            kind VARCHAR(10) NOT NULL DEFAULT 'text',
            body TEXT NOT NULL,
            read BOOLEAN NOT NULL DEFAULT FALSE,
            created_at BIGINT NOT NULL DEFAULT 0
        )
    `);
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_messages_to ON lux_messages(to_uuid, id)');
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_messages_pair ON lux_messages(from_uuid, to_uuid)');
    // Pictures: [{ id, w, h, tw, th }] as JSON, null for plain messages.
    await connection.query('ALTER TABLE lux_messages ADD COLUMN IF NOT EXISTS images TEXT');
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_chat_images (
            id VARCHAR(32) PRIMARY KEY,
            owner_uuid VARCHAR(32) NOT NULL,
            peer_uuid VARCHAR(32),
            message_id INTEGER,
            width INTEGER NOT NULL DEFAULT 0,
            height INTEGER NOT NULL DEFAULT 0,
            thumb_width INTEGER NOT NULL DEFAULT 0,
            thumb_height INTEGER NOT NULL DEFAULT 0,
            bytes INTEGER NOT NULL DEFAULT 0,
            created_at BIGINT NOT NULL DEFAULT 0
        )
    `);
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_chat_images_owner ON lux_chat_images(owner_uuid, created_at)');
    // Banned from friends, chat and invites (by an admin).
    // Per-account friends settings (shared by mod and launcher).
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_friend_settings (
            uuid VARCHAR(32) PRIMARY KEY,
            share_server BOOLEAN NOT NULL DEFAULT TRUE,
            updated_at BIGINT NOT NULL DEFAULT 0
        )
    `);
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_social_bans (
            uuid VARCHAR(32) PRIMARY KEY,
            reason VARCHAR(200),
            banned_by VARCHAR(100),
            created_at BIGINT NOT NULL DEFAULT 0
        )
    `);
}

/**
 * Adds the friend routes to the Lux router. ctx brings what luxCosmetics.js already has:
 * requireMod (mod token -> lux_players row), requireAdmin, audit, wrap, HttpError.
 */
function attachFriends(router, ctx) {
    const { requireMod, requireAdmin, audit, wrap, HttpError } = ctx;

    /** uuid -> { kind, version, server, address, at } */
    const presence = new Map();
    /** uuid -> { share, until } */
    const settingsCache = new Map();
    const serverIcon = servers.iconCache();
    /** social ban cache: uuid -> { banned, until } */
    const banCache = new Map();

    const limiter = (limit) => rateLimit({
        windowMs: 60 * 1000,
        limit,
        standardHeaders: true,
        legacyHeaders: false,
        handler: (req, res) => res.status(429).json({ error: 'Too many requests - please wait a moment.' })
    });
    // Pro Spieler (nicht pro IP): Spam-Schutz für Nachrichten und Einladungen.
    const recent = new Map(); // key -> [timestamps]
    function throttle(key, windowMs, max, message) {
        const t = Date.now();
        const list = (recent.get(key) || []).filter((x) => t - x < windowMs);
        if (list.length >= max) {
            const wait = Math.ceil((windowMs - (t - list[0])) / 1000);
            throw new HttpError(429, `${message} (${wait}s)`);
        }
        list.push(t);
        recent.set(key, list);
        if (recent.size > 20000) recent.clear();
    }
    const pollLimiter = limiter(150);
    const actionLimiter = limiter(40);
    const messageLimiter = limiter(30);

    const pair = (x, y) => (x < y ? [x, y] : [y, x]);

    async function banOf(uuid) {
        const c = banCache.get(uuid);
        if (c && c.until > now()) return c.ban;
        const [rows] = await pool.query('SELECT reason, created_at FROM lux_social_bans WHERE uuid = ?', [uuid]);
        const ban = rows[0] ? { reason: rows[0].reason || null, at: Number(rows[0].created_at) } : null;
        banCache.set(uuid, { ban, until: now() + 30000 });
        return ban;
    }

    async function requireSocial(req) {
        const p = await requireMod(req);
        const ban = await banOf(p.uuid);
        if (ban) throw new HttpError(403, ban.reason ? `You are banned from friends and chat: ${ban.reason}` : 'You are banned from friends and chat.');
        return p;
    }

    async function areFriends(x, y) {
        const [a, b] = pair(x, y);
        const [rows] = await pool.query('SELECT 1 AS ok FROM lux_friends WHERE a_uuid = ? AND b_uuid = ?', [a, b]);
        return rows.length > 0;
    }

    async function blocked(by, who) {
        const [rows] = await pool.query('SELECT 1 AS ok FROM lux_blocks WHERE uuid = ? AND blocked_uuid = ?', [by, who]);
        return rows.length > 0;
    }

    async function player(uuid) {
        const [rows] = await pool.query('SELECT uuid, name FROM lux_players WHERE uuid = ?', [uuid]);
        return rows[0] || null;
    }

    function target(req) {
        const uuid = cleanUuid((req.params && req.params.uuid) || (req.body && req.body.uuid));
        if (!UUID_RE.test(uuid)) throw new HttpError(400, 'Invalid player.');
        return uuid;
    }

    async function online(uuid) {
        const p = presence.get(uuid);
        if (!p || p.at < now() - ONLINE_MS) return null;
        if (await banOf(uuid)) return null;
        return p;
    }

    async function settingsOf(uuid) {
        const c = settingsCache.get(uuid);
        if (c && c.until > now()) return c.settings;
        const [rows] = await pool.query('SELECT share_server FROM lux_friend_settings WHERE uuid = ?', [uuid]);
        const settings = { shareServer: rows[0] ? !!rows[0].share_server : true };
        if (settingsCache.size > 20000) settingsCache.clear();
        settingsCache.set(uuid, { settings, until: now() + 60000 });
        return settings;
    }

    async function saveSettings(uuid, patch) {
        const cur = await settingsOf(uuid);
        const next = { ...cur };
        if (typeof patch.shareServer === 'boolean') next.shareServer = patch.shareServer;
        await pool.query(
            `INSERT INTO lux_friend_settings (uuid, share_server, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (uuid) DO UPDATE SET share_server = EXCLUDED.share_server, updated_at = EXCLUDED.updated_at RETURNING uuid`,
            [uuid, next.shareServer, now()]
        );
        settingsCache.set(uuid, { settings: next, until: now() + 60000 });
        // Takes effect right away for what friends see.
        const p = presence.get(uuid);
        if (p && p.kind === 'server') Object.assign(p, visibleServer(p.address, next.shareServer));
        return next;
    }

    /** What friends may see of an address: { server, publicAddress, icon } (all null = private). */
    function visibleServer(address, share) {
        const v = servers.publicServer(address, share);
        if (v.private) return { server: null, publicAddress: null, icon: null };
        return { server: v.server, publicAddress: v.address, icon: v.icon };
    }

    function activity(p) {
        if (!p) return null;
        const out = { kind: p.kind, version: p.version, server: p.kind === 'server' ? p.server : null };
        if (p.kind === 'server') {
            out.private = !p.server;
            // Only for servers friends may see; only then the launcher offers "Join".
            if (p.server && p.publicAddress) out.address = p.publicAddress;
            if (p.icon) out.icon = `/api/lux/servers/icon/${encodeURIComponent(p.icon)}`;
        }
        return out;
    }

    async function friendList(me) {
        // Plain queries (no CASE in JOIN/GROUP BY): the in-memory test database cannot run those.
        const [links] = await pool.query('SELECT a_uuid, b_uuid, created_at FROM lux_friends WHERE a_uuid = ? OR b_uuid = ?', [me, me]);
        const since = new Map(links.map((l) => [l.a_uuid === me ? l.b_uuid : l.a_uuid, Number(l.created_at)]));
        const ids = [...since.keys()];
        let rows = [];
        if (ids.length) {
            const [players] = await pool.query(`SELECT uuid, name FROM lux_players WHERE uuid IN (${ids.map(() => '?').join(',')})`, ids);
            rows = players.map((p) => ({ uuid: p.uuid, name: p.name, created_at: since.get(p.uuid) }));
        }
        const [mutes] = await pool.query('SELECT muted_uuid FROM lux_mutes WHERE uuid = ?', [me]);
        const muted = new Set(mutes.map((m) => m.muted_uuid));
        const [unread] = await pool.query(
            'SELECT from_uuid, COUNT(*) AS n FROM lux_messages WHERE to_uuid = ? AND read = FALSE GROUP BY from_uuid',
            [me]
        );
        const unreadBy = new Map(unread.map((u) => [u.from_uuid, Number(u.n)]));
        const [sent] = await pool.query('SELECT to_uuid AS other, MAX(created_at) AS at FROM lux_messages WHERE from_uuid = ? GROUP BY to_uuid', [me]);
        const [got] = await pool.query('SELECT from_uuid AS other, MAX(created_at) AS at FROM lux_messages WHERE to_uuid = ? GROUP BY from_uuid', [me]);
        const lastAt = new Map();
        for (const r of [...sent, ...got]) lastAt.set(r.other, Math.max(lastAt.get(r.other) || 0, Number(r.at) || 0));
        const out = [];
        for (const r of rows) {
            const p = await online(r.uuid);
            out.push({
                uuid: r.uuid,
                name: r.name,
                online: !!p,
                activity: activity(p),
                muted: muted.has(r.uuid),
                unread: unreadBy.get(r.uuid) || 0,
                lastMessageAt: lastAt.get(r.uuid) || 0,
                since: Number(r.created_at),
            });
        }
        out.sort((x, y) => (y.online - x.online) || (y.lastMessageAt - x.lastMessageAt) || x.name.localeCompare(y.name));
        return out;
    }

    async function requestLists(me) {
        const [incoming] = await pool.query(
            'SELECT r.from_uuid AS uuid, p.name, r.created_at FROM lux_friend_requests r JOIN lux_players p ON p.uuid = r.from_uuid WHERE r.to_uuid = ? ORDER BY r.created_at DESC',
            [me]
        );
        const [outgoing] = await pool.query(
            'SELECT r.to_uuid AS uuid, p.name, r.created_at FROM lux_friend_requests r JOIN lux_players p ON p.uuid = r.to_uuid WHERE r.from_uuid = ? ORDER BY r.created_at DESC',
            [me]
        );
        const [blocks] = await pool.query(
            'SELECT b.blocked_uuid AS uuid, p.name FROM lux_blocks b JOIN lux_players p ON p.uuid = b.blocked_uuid WHERE b.uuid = ? ORDER BY p.name',
            [me]
        );
        const map = (r) => ({ uuid: r.uuid, name: r.name, at: Number(r.created_at || 0) });
        return { incoming: incoming.map(map), outgoing: outgoing.map(map), blocked: blocks.map((b) => ({ uuid: b.uuid, name: b.name })) };
    }

    async function friendCount(uuid) {
        const [[row]] = await pool.query('SELECT COUNT(*) AS n FROM lux_friends WHERE a_uuid = ? OR b_uuid = ?', [uuid, uuid]);
        return Number(row ? row.n : 0);
    }

    /** Friend cap on both sides; name = the other player's name (for the message). */
    async function checkCap(me, other, name) {
        if (await friendCount(me) >= MAX_FRIENDS) {
            throw new HttpError(409, `You already have ${MAX_FRIENDS} friends (the maximum). Remove someone first.`);
        }
        if (await friendCount(other) >= MAX_FRIENDS) {
            throw new HttpError(409, `${name || 'This player'} already has the maximum of ${MAX_FRIENDS} friends.`);
        }
    }

    async function makeFriends(x, y) {
        const [a, b] = pair(x, y);
        await pool.query('INSERT INTO lux_friends (a_uuid, b_uuid, created_at) VALUES (?, ?, ?) ON CONFLICT (a_uuid, b_uuid) DO NOTHING RETURNING a_uuid',
            [a, b, now()]);
        await pool.query('DELETE FROM lux_friend_requests WHERE (from_uuid = ? AND to_uuid = ?) OR (from_uuid = ? AND to_uuid = ?)', [x, y, y, x]);
    }

    async function unfriend(x, y) {
        const [a, b] = pair(x, y);
        await pool.query('DELETE FROM lux_friends WHERE a_uuid = ? AND b_uuid = ?', [a, b]);
    }

    function parseImages(raw) {
        if (!raw) return [];
        try {
            const list = JSON.parse(raw);
            return Array.isArray(list)
                ? list.filter((i) => i && IMAGE_ID_RE.test(i.id)).slice(0, MAX_IMAGES_PER_MESSAGE)
                    .map((i) => ({ id: i.id, w: Number(i.w) || 0, h: Number(i.h) || 0, tw: Number(i.tw) || 0, th: Number(i.th) || 0 }))
                : [];
        } catch {
            return [];
        }
    }

    function messageOut(m, me) {
        const out = {
            id: Number(m.id),
            from: m.from_uuid,
            to: m.to_uuid,
            mine: m.from_uuid === me,
            kind: m.kind,
            at: Number(m.created_at),
            read: !!m.read,
        };
        if (m.kind === 'invite') {
            let inv = {};
            try {
                inv = JSON.parse(m.body);
            } catch {
                inv = {};
            }
            out.server = inv.server || null;
            out.address = inv.address || null;
            const p = presence.get(m.from_uuid);
            // Valid while the sender is still on that server (and online).
            out.active = !!(p && p.at >= now() - ONLINE_MS && p.kind === 'server' && p.address && p.address === inv.address
                && Number(m.created_at) >= (p.joined || 0));
        } else {
            const images = parseImages(m.images);
            if (images.length) {
                out.images = images;
                out.caption = m.body || '';
                // Older mods only know text: they show this instead of the pictures.
                out.text = m.body || (images.length === 1 ? '[Bild]' : `[${images.length} Bilder]`);
            } else {
                out.text = m.body;
            }
        }
        return out;
    }

    // ------------------------------------------------------------------ overview + heartbeat

    router.get('/friends', wrap(async (req, res) => {
        const p = await requireMod(req);
        const ban = await banOf(p.uuid);
        if (ban) return res.json({ banned: true, reason: ban.reason, limit: MAX_FRIENDS, friends: [], incoming: [], outgoing: [], blocked: [] });
        res.json({
            banned: false,
            limit: MAX_FRIENDS,
            maxImages: MAX_IMAGES_PER_MESSAGE,
            settings: await settingsOf(p.uuid),
            friends: await friendList(p.uuid),
            ...(await requestLists(p.uuid)),
        });
    }));

    // ------------------------------------------------------------------ settings + server icons

    router.get('/friends/settings', wrap(async (req, res) => {
        const p = await requireMod(req);
        res.json(await settingsOf(p.uuid));
    }));

    router.post('/friends/settings', actionLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const b = req.body || {};
        if (b.shareServer !== undefined && typeof b.shareServer !== 'boolean') throw new HttpError(400, 'shareServer must be true or false.');
        res.json(await saveSettings(p.uuid, b));
    }));

    const iconLimiter = limiter(120);
    /**
     * Server icon (64x64 PNG) for a big public server or a server someone is sharing right now.
     * Public (an <img> cannot send a token), but limited to those hosts, so it cannot be used to
     * make this server ping arbitrary addresses.
     */
    router.get('/servers/icon/:host', iconLimiter, wrap(async (req, res) => {
        const key = String(req.params.host || '').toLowerCase().slice(0, 260);
        let ping = null;
        const known = servers.KNOWN_BY_DOMAIN.get(key);
        if (known) {
            ping = known.ping;
        } else {
            const cutoff = now() - ONLINE_MS;
            for (const p of presence.values()) {
                if (p.icon === key && p.server && p.at >= cutoff) {
                    ping = key;
                    break;
                }
            }
        }
        if (!ping) throw new HttpError(404, 'Unknown server.');
        const png = await serverIcon(key, ping);
        if (!png) throw new HttpError(404, 'This server has no icon.');
        res.set({
            'Content-Type': 'image/png',
            'Cache-Control': 'public, max-age=21600',
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox",
            'Cross-Origin-Resource-Policy': 'cross-origin',
        });
        res.send(png);
    }));

    /**
     * Heartbeat (every few seconds while the game runs): what the player is doing right now.
     * Body: { kind: 'menu'|'single'|'server', version, server (public name or null), address, since (last message id seen) }
     * Answer: new incoming messages since `since`, open request count, unread total.
     */
    router.post('/friends/poll', pollLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const ban = await banOf(p.uuid);
        if (ban) return res.json({ banned: true, reason: ban.reason, messages: [], requests: 0, unread: 0 });
        const b = req.body || {};
        const kind = ['menu', 'single', 'server'].includes(b.kind) ? b.kind : 'menu';
        const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
        const address = kind === 'server' ? str(b.address, 100) : null;
        const prev = presence.get(p.uuid);
        const joined = prev && prev.address === address && prev.at >= now() - ONLINE_MS ? prev.joined : now();
        // Newer mods send the toggle when the player changed it in the game.
        let settings = typeof b.shareServer === 'boolean' && b.shareServer !== (await settingsOf(p.uuid)).shareServer
            ? await saveSettings(p.uuid, { shareServer: b.shareServer })
            : await settingsOf(p.uuid);
        presence.set(p.uuid, {
            kind,
            version: str(b.version, 20),
            ...(kind === 'server' ? visibleServer(address, settings.shareServer) : { server: null, publicAddress: null, icon: null }),
            address,
            joined,
            at: now(),
        });
        const since = Number.isInteger(b.since) && b.since >= 0 ? b.since : null;
        let messages = [];
        if (since !== null) {
            const [rows] = await pool.query(
                'SELECT * FROM lux_messages WHERE to_uuid = ? AND id > ? ORDER BY id ASC LIMIT 50', [p.uuid, since]
            );
            messages = rows.map((m) => messageOut(m, p.uuid));
        }
        const [[reqCount]] = await pool.query('SELECT COUNT(*) AS n FROM lux_friend_requests WHERE to_uuid = ?', [p.uuid]);
        const [[unread]] = await pool.query('SELECT COUNT(*) AS n FROM lux_messages WHERE to_uuid = ? AND read = FALSE', [p.uuid]);
        const [[last]] = await pool.query('SELECT MAX(id) AS id FROM lux_messages WHERE to_uuid = ?', [p.uuid]);
        res.json({
            banned: false,
            messages,
            requests: Number(reqCount ? reqCount.n : 0),
            unread: Number(unread ? unread.n : 0),
            lastId: Number((last && last.id) || 0),
            shareServer: settings.shareServer,
        });
    }));

    // ------------------------------------------------------------------ requests

    router.post('/friends/request', actionLimiter, wrap(async (req, res) => {
        const me = await requireSocial(req);
        const name = String((req.body && req.body.name) || '').trim();
        if (!/^[A-Za-z0-9_]{1,16}$/.test(name)) throw new HttpError(400, 'Invalid Minecraft name.');
        const [rows] = await pool.query('SELECT uuid, name FROM lux_players WHERE LOWER(name) = ? ORDER BY last_seen DESC LIMIT 1', [name.toLowerCase()]);
        const other = rows[0];
        if (!other) throw new HttpError(404, `${name} does not use Lux Client (yet).`);
        if (other.uuid === me.uuid) throw new HttpError(400, 'You cannot add yourself.');
        if (await areFriends(me.uuid, other.uuid)) throw new HttpError(409, `You are already friends with ${other.name}.`);
        if (await blocked(me.uuid, other.uuid)) throw new HttpError(409, `You blocked ${other.name} - unblock them first.`);
        if (await blocked(other.uuid, me.uuid) || await banOf(other.uuid)) {
            throw new HttpError(403, `You cannot send ${other.name} a friend request.`);
        }
        // They already asked me: that's a yes.
        const [theirs] = await pool.query('SELECT 1 AS ok FROM lux_friend_requests WHERE from_uuid = ? AND to_uuid = ?', [other.uuid, me.uuid]);
        if (theirs.length) {
            await checkCap(me.uuid, other.uuid, other.name);
            await makeFriends(me.uuid, other.uuid);
            return res.json({ success: true, friends: true, uuid: other.uuid, name: other.name });
        }
        await checkCap(me.uuid, other.uuid, other.name);
        const [[count]] = await pool.query('SELECT COUNT(*) AS n FROM lux_friend_requests WHERE from_uuid = ?', [me.uuid]);
        if (Number(count.n) >= MAX_OUTGOING) throw new HttpError(429, 'Too many open requests - wait until some are answered.');
        await pool.query(
            'INSERT INTO lux_friend_requests (from_uuid, to_uuid, created_at) VALUES (?, ?, ?) ON CONFLICT (from_uuid, to_uuid) DO NOTHING RETURNING from_uuid',
            [me.uuid, other.uuid, now()]
        );
        res.json({ success: true, friends: false, uuid: other.uuid, name: other.name });
    }));

    router.post('/friends/accept', actionLimiter, wrap(async (req, res) => {
        const me = await requireSocial(req);
        const other = target(req);
        const [rows] = await pool.query('SELECT 1 AS ok FROM lux_friend_requests WHERE from_uuid = ? AND to_uuid = ?', [other, me.uuid]);
        if (!rows.length) throw new HttpError(404, 'No such request.');
        const op = await player(other);
        await checkCap(me.uuid, other, op && op.name);
        await makeFriends(me.uuid, other);
        res.json({ success: true });
    }));

    router.post('/friends/decline', actionLimiter, wrap(async (req, res) => {
        const me = await requireMod(req);
        const other = target(req);
        await pool.query('DELETE FROM lux_friend_requests WHERE from_uuid = ? AND to_uuid = ?', [other, me.uuid]);
        res.json({ success: true });
    }));

    router.post('/friends/cancel', actionLimiter, wrap(async (req, res) => {
        const me = await requireMod(req);
        const other = target(req);
        await pool.query('DELETE FROM lux_friend_requests WHERE from_uuid = ? AND to_uuid = ?', [me.uuid, other]);
        res.json({ success: true });
    }));

    router.post('/friends/remove', actionLimiter, wrap(async (req, res) => {
        const me = await requireMod(req);
        await unfriend(me.uuid, target(req));
        res.json({ success: true });
    }));

    router.post('/friends/block', actionLimiter, wrap(async (req, res) => {
        const me = await requireMod(req);
        const other = target(req);
        if (other === me.uuid) throw new HttpError(400, 'You cannot block yourself.');
        if (!(await player(other))) throw new HttpError(404, 'Unknown player.');
        await unfriend(me.uuid, other);
        await pool.query('DELETE FROM lux_friend_requests WHERE (from_uuid = ? AND to_uuid = ?) OR (from_uuid = ? AND to_uuid = ?)', [me.uuid, other, other, me.uuid]);
        await pool.query(
            'INSERT INTO lux_blocks (uuid, blocked_uuid, created_at) VALUES (?, ?, ?) ON CONFLICT (uuid, blocked_uuid) DO NOTHING RETURNING uuid',
            [me.uuid, other, now()]
        );
        res.json({ success: true });
    }));

    router.post('/friends/unblock', actionLimiter, wrap(async (req, res) => {
        const me = await requireMod(req);
        await pool.query('DELETE FROM lux_blocks WHERE uuid = ? AND blocked_uuid = ?', [me.uuid, target(req)]);
        res.json({ success: true });
    }));

    router.post('/friends/mute', actionLimiter, wrap(async (req, res) => {
        const me = await requireMod(req);
        const other = target(req);
        if (req.body && req.body.muted === false) {
            await pool.query('DELETE FROM lux_mutes WHERE uuid = ? AND muted_uuid = ?', [me.uuid, other]);
        } else {
            await pool.query('INSERT INTO lux_mutes (uuid, muted_uuid) VALUES (?, ?) ON CONFLICT (uuid, muted_uuid) DO NOTHING RETURNING uuid', [me.uuid, other]);
        }
        res.json({ success: true });
    }));

    // ------------------------------------------------------------------ messages + invites

    async function requireChat(req) {
        const me = await requireSocial(req);
        const other = target(req);
        if (!(await areFriends(me.uuid, other))) throw new HttpError(403, 'You can only write to friends.');
        if (await blocked(other, me.uuid) || await blocked(me.uuid, other)) throw new HttpError(403, 'You cannot write to this player.');
        if (await banOf(other)) throw new HttpError(403, 'This player cannot receive messages right now.');
        return { me, other };
    }

    router.get('/friends/messages/:uuid', wrap(async (req, res) => {
        const me = await requireSocial(req);
        const other = target(req);
        if (!(await areFriends(me.uuid, other))) throw new HttpError(403, 'You can only read chats with friends.');
        const before = Number(req.query.before);
        const params = [me.uuid, other, other, me.uuid];
        let sql = 'SELECT * FROM lux_messages WHERE ((from_uuid = ? AND to_uuid = ?) OR (from_uuid = ? AND to_uuid = ?))';
        if (Number.isInteger(before) && before > 0) {
            sql += ' AND id < ?';
            params.push(before);
        }
        sql += ` ORDER BY id DESC LIMIT ${PAGE}`;
        const [rows] = await pool.query(sql, params);
        await pool.query('UPDATE lux_messages SET read = TRUE WHERE to_uuid = ? AND from_uuid = ? AND read = FALSE', [me.uuid, other]);
        res.json({ messages: rows.reverse().map((m) => messageOut(m, me.uuid)), more: rows.length === PAGE });
    }));

    router.post('/friends/messages/:uuid', messageLimiter, wrap(async (req, res) => {
        const { me, other } = await requireChat(req);
        // eslint-disable-next-line no-control-regex
        const text = String((req.body && req.body.text) || '').replace(/§./g, '').replace(/[\u0000-\u001f\u007f§]/g, ' ').trim();
        const rawIds = req.body && req.body.images;
        if (rawIds !== undefined && rawIds !== null && !Array.isArray(rawIds)) throw new HttpError(400, 'Invalid pictures.');
        const ids = [...new Set((rawIds || []).map((x) => String(x || '').toLowerCase()))];
        if (ids.length > MAX_IMAGES_PER_MESSAGE) throw new HttpError(400, `At most ${MAX_IMAGES_PER_MESSAGE} pictures per message.`);
        if (ids.some((id) => !IMAGE_ID_RE.test(id))) throw new HttpError(400, 'Invalid pictures.');
        if (!text && !ids.length) throw new HttpError(400, 'Empty message.');
        if (text.length > MAX_TEXT) throw new HttpError(400, `At most ${MAX_TEXT} characters.`);
        let images = [];
        if (ids.length) {
            const [rows] = await pool.query(
                `SELECT id, width, height, thumb_width, thumb_height FROM lux_chat_images
                 WHERE owner_uuid = ? AND message_id IS NULL AND id IN (${ids.map(() => '?').join(',')})`,
                [me.uuid, ...ids]
            );
            const byId = new Map(rows.map((r) => [r.id, r]));
            if (byId.size !== ids.length) throw new HttpError(400, 'A picture is missing or was already sent - please add it again.');
            images = ids.map((id) => {
                const r = byId.get(id);
                return { id, w: Number(r.width), h: Number(r.height), tw: Number(r.thumb_width), th: Number(r.thumb_height) };
            });
        }
        throttle(`msg1:${me.uuid}`, 1000, 1, 'Slow down - one message per second.');
        throttle(`msg:${me.uuid}`, 10 * 1000, 5, 'Too many messages - please wait a moment.');
        throttle(`msgmin:${me.uuid}`, 60 * 1000, 20, 'Too many messages - please wait a moment.');
        const [ins] = await pool.query(
            'INSERT INTO lux_messages (from_uuid, to_uuid, kind, body, images, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *',
            [me.uuid, other, 'text', text, images.length ? JSON.stringify(images) : null, now()]
        );
        const msg = ins.rows[0];
        if (ids.length) {
            await pool.query(
                `UPDATE lux_chat_images SET message_id = ?, peer_uuid = ? WHERE owner_uuid = ? AND id IN (${ids.map(() => '?').join(',')})`,
                [Number(msg.id), other, me.uuid, ...ids]
            );
        }
        res.json({ success: true, message: messageOut(msg, me.uuid) });
    }));

    // ------------------------------------------------------------------ pictures

    const rawImage = express.raw({ type: () => true, limit: MAX_IMAGE_UPLOAD });
    const imageLimiter = limiter(20);
    const imageGetLimiter = limiter(600);

    /** Upload one picture (raw bytes as the body). Answer: { id, w, h, tw, th }. Send it with a message within 2 hours. */
    router.post('/friends/images', imageLimiter, rawImage, wrap(async (req, res) => {
        const me = await requireSocial(req);
        if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'No picture.');
        throttle(`img:${me.uuid}`, 60 * 1000, 12, 'Too many pictures - please wait a moment.');
        const [[day]] = await pool.query('SELECT COUNT(*) AS n FROM lux_chat_images WHERE owner_uuid = ? AND created_at > ?', [me.uuid, now() - 86400000]);
        if (Number(day ? day.n : 0) >= IMAGES_PER_DAY) throw new HttpError(429, `At most ${IMAGES_PER_DAY} pictures per day.`);
        let out;
        try {
            out = await reencodeImage(req.body);
        } catch (e) {
            throw new HttpError(e.status || 400, e.status ? e.message : 'This picture could not be read.');
        }
        const id = crypto.randomBytes(16).toString('hex');
        const storage = getStorage();
        await storage.put(imageKey(id, 'full'), out.full.data, {});
        await storage.put(imageKey(id, 'thumb'), out.thumb.data, {});
        await pool.query(
            `INSERT INTO lux_chat_images (id, owner_uuid, width, height, thumb_width, thumb_height, bytes, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
            [id, me.uuid, out.full.w, out.full.h, out.thumb.w, out.thumb.h, out.full.data.length + out.thumb.data.length, now()]
        );
        res.json({ success: true, id, w: out.full.w, h: out.full.h, tw: out.thumb.w, th: out.thumb.h });
    }));

    /** A picture from a chat, only for the two players of that chat. ?size=thumb for the small one. */
    router.get('/friends/images/:id', imageGetLimiter, wrap(async (req, res) => {
        const me = await requireMod(req);
        const id = String(req.params.id || '').toLowerCase().replace(/\.webp$/, '');
        if (!IMAGE_ID_RE.test(id)) throw new HttpError(404, 'Not found.');
        const [rows] = await pool.query('SELECT owner_uuid, peer_uuid FROM lux_chat_images WHERE id = ?', [id]);
        const row = rows[0];
        if (!row || (row.owner_uuid !== me.uuid && row.peer_uuid !== me.uuid)) throw new HttpError(404, 'Not found.');
        const size = req.query.size === 'thumb' ? 'thumb' : 'full';
        let file;
        try {
            file = await getStorage().get(imageKey(id, size));
        } catch {
            throw new HttpError(404, 'Not found.');
        }
        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
        res.setHeader('Content-Disposition', `inline; filename="${id}.webp"`);
        res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
        if (file.size) res.setHeader('Content-Length', String(file.size));
        file.stream.on('error', () => res.destroy());
        file.stream.pipe(res);
    }));

    // ------------------------------------------------------------------ profile

    router.get('/friends/profile/:uuid', wrap(async (req, res) => {
        const me = await requireSocial(req);
        const other = target(req);
        if (other !== me.uuid && !(await areFriends(me.uuid, other))) throw new HttpError(403, 'Only for friends.');
        const [rows] = await pool.query('SELECT uuid, name, last_seen, created_at FROM lux_players WHERE uuid = ?', [other]);
        if (!rows[0]) throw new HttpError(404, 'Unknown player.');
        const [a, b] = pair(me.uuid, other);
        const [link] = await pool.query('SELECT created_at FROM lux_friends WHERE a_uuid = ? AND b_uuid = ?', [a, b]);
        const friendsOf = async (u) => {
            const [l] = await pool.query('SELECT a_uuid, b_uuid FROM lux_friends WHERE a_uuid = ? OR b_uuid = ?', [u, u]);
            return new Set(l.map((x) => (x.a_uuid === u ? x.b_uuid : x.a_uuid)));
        };
        const mine = await friendsOf(me.uuid);
        const theirs = await friendsOf(other);
        let mutual = 0;
        for (const u of theirs) if (mine.has(u)) mutual++;
        const [mutes] = await pool.query('SELECT 1 AS ok FROM lux_mutes WHERE uuid = ? AND muted_uuid = ?', [me.uuid, other]);
        const [[count]] = await pool.query(
            'SELECT COUNT(*) AS n FROM lux_messages WHERE (from_uuid = ? AND to_uuid = ?) OR (from_uuid = ? AND to_uuid = ?)',
            [me.uuid, other, other, me.uuid]
        );
        const p = await online(other);
        res.json({
            uuid: rows[0].uuid,
            name: rows[0].name,
            online: !!p,
            activity: activity(p),
            lastSeen: Number(rows[0].last_seen) || 0,
            luxSince: Number(rows[0].created_at) || 0,
            friendsSince: link[0] ? Number(link[0].created_at) : 0,
            friendCount: theirs.size,
            mutualFriends: mutual,
            messages: Number(count ? count.n : 0),
            muted: mutes.length > 0,
        });
    }));

    router.post('/friends/invite/:uuid', messageLimiter, wrap(async (req, res) => {
        const { me, other } = await requireChat(req);
        const p = presence.get(me.uuid);
        if (!p || p.kind !== 'server' || !p.address || p.at < now() - ONLINE_MS) {
            throw new HttpError(400, 'You can only invite while you are on a multiplayer server.');
        }
        throttle(`inv:${me.uuid}:${other}`, 30 * 1000, 1, 'You already invited this friend - wait a bit.');
        throttle(`invall:${me.uuid}`, 5 * 60 * 1000, 5, 'Too many invites - please wait a moment.');
        const body = JSON.stringify({ server: p.server || p.address, address: p.address });
        const [ins] = await pool.query(
            'INSERT INTO lux_messages (from_uuid, to_uuid, kind, body, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *',
            [me.uuid, other, 'invite', body, now()]
        );
        res.json({ success: true, message: messageOut(ins.rows[0], me.uuid) });
    }));

    // ------------------------------------------------------------------ admin

    router.get('/admin/social-bans', wrap(async (req, res) => {
        requireAdmin(req);
        const [rows] = await pool.query(
            'SELECT b.uuid, p.name, b.reason, b.banned_by, b.created_at FROM lux_social_bans b LEFT JOIN lux_players p ON p.uuid = b.uuid ORDER BY b.created_at DESC',
            []
        );
        res.json({ bans: rows.map((r) => ({ uuid: r.uuid, name: r.name, reason: r.reason, by: r.banned_by, at: Number(r.created_at) })) });
    }));

    router.post('/admin/players/:uuid/social-ban', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const uuid = target(req);
        const p = await player(uuid);
        if (!p) throw new HttpError(404, 'Not found.');
        const reason = String((req.body && req.body.reason) || '').trim().slice(0, 200) || null;
        await pool.query(
            `INSERT INTO lux_social_bans (uuid, reason, banned_by, created_at) VALUES (?, ?, ?, ?)
             ON CONFLICT (uuid) DO UPDATE SET reason = EXCLUDED.reason, banned_by = EXCLUDED.banned_by, created_at = EXCLUDED.created_at RETURNING uuid`,
            [uuid, reason, admin.username || String(admin.id), now()]
        );
        banCache.delete(uuid);
        await audit(admin, 'lux_social.ban', 'lux_player', p.name, reason);
        res.json({ success: true });
    }));

    router.delete('/admin/players/:uuid/social-ban', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const uuid = target(req);
        await pool.query('DELETE FROM lux_social_bans WHERE uuid = ?', [uuid]);
        banCache.delete(uuid);
        const p = await player(uuid);
        await audit(admin, 'lux_social.unban', 'lux_player', p ? p.name : uuid, null);
        res.json({ success: true });
    }));

    /** Pictures never sent (2 h) or older than their messages go away, files first. */
    async function cleanImages(t) {
        const [rows] = await pool.query(
            'SELECT id FROM lux_chat_images WHERE (message_id IS NULL AND created_at < ?) OR created_at < ? LIMIT 500',
            [t - UNSENT_IMAGE_MS, t - KEEP_MESSAGES_MS - 86400000]
        );
        if (!rows.length) return 0;
        const ids = rows.map((r) => r.id);
        await getStorage().remove(ids.flatMap((id) => [imageKey(id, 'full'), imageKey(id, 'thumb')])).catch(() => {});
        await pool.query(`DELETE FROM lux_chat_images WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
        return ids.length;
    }

    const cleanup = setInterval(async () => {
        const t = now();
        for (const [k, v] of presence) if (v.at < t - 10 * 60 * 1000) presence.delete(k);
        for (const [k, v] of banCache) if (v.until < t) banCache.delete(k);
        try {
            await pool.query('DELETE FROM lux_messages WHERE created_at < ?', [t - KEEP_MESSAGES_MS]);
        } catch {
            // next round
        }
        await cleanImages(t).catch(() => {});
    }, 10 * 60 * 1000);
    cleanup.unref();

    return {
        /** For the admin player panel. */
        async socialBan(uuid) {
            return banOf(uuid);
        },
        cleanImages,
    };
}

module.exports = { createFriendTables, attachFriends, sniffImage, reencodeImage, MAX_FRIENDS, MAX_IMAGES_PER_MESSAGE };
