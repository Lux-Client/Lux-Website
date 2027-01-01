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
     real address, so old mods follow the same rules.
   - Chat extras (Dec 2026): edit own messages (marked "edited"), delete own messages (gone for
     both), voice messages (max 5 min, IMA ADPCM, see voice format below), read ticks, "typing...",
     own status (online / away / do not disturb / invisible), who may send requests (everyone,
     friends of friends, nobody), at most MAX_INCOMING open requests per player, spam checks and
     reports (admin inbox under /admin/friend-reports).
   - Reactions (fixed set REACTIONS, both players can react to every message) and replies
     (replyTo = message id; the quote is looked up when a message is read, so an edited or deleted
     original changes in the quote too). Old mods ignore both fields. */

const modNotify = require('../services/modNotify');
const crypto = require('crypto');
const express = require('express');
const sharp = require('sharp');
const { rateLimit } = require('express-rate-limit');
const pool = require('../database/database');
const { getStorage } = require('../storage');
const servers = require('./luxServers');

const T = require('./luxTime');
const ONLINE_MS = 45 * 1000;
// Friend cap (both sides). 200 keeps lists and the online poll cheap; change it here.
const MAX_FRIENDS = 200;
const MAX_OUTGOING = 50;
// Open (unanswered) requests a player can have at most - protects popular players from floods.
const MAX_INCOMING = 2500;
const STATUSES = ['online', 'away', 'dnd', 'invisible'];
const REQUEST_MODES = ['everyone', 'friends_of_friends', 'nobody'];
const REPORT_REASONS = ['spam', 'harassment', 'inappropriate', 'scam', 'other'];
const REPORTS_PER_DAY = 10;
const TYPING_MS = 6000;
const MAX_TEXT = 500;
// Same ids as the pictures in the mod (textures/gui/emoji) and the launcher (assets/reactions).
const REACTIONS = ['up', 'down', 'heart', 'laugh', 'wow', 'sad', 'angry', 'party',
    'fire', 'eyes', 'check', 'cross', 'pray', 'skull', 'cool', 'wave'];
const QUOTE_TEXT = 160;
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

// Voice messages. Format "LUXV" (same in mod and launcher):
//   0  'LUXV'   4  version (1)   5..7 reserved (0)   8 sample rate u32 LE (16000)   12 sample count u32 LE
//   16 IMA ADPCM, mono, 2 samples per byte (low nibble first), predictor 0 / step index 0 at the start.
// Every byte sequence decodes to some sound, so there is nothing to exploit; the server only checks
// the header and the exact length and computes the waveform for the bubble.
const VOICE_RATE = 16000;
const VOICE_MAX_MS = 5 * 60 * 1000;
const VOICE_MAX_SAMPLES = VOICE_RATE * (VOICE_MAX_MS / 1000) + VOICE_RATE / 2; // + 0.5 s slack
const VOICE_MAX_BYTES = 16 + Math.ceil(VOICE_MAX_SAMPLES / 2);
const VOICE_PER_DAY = 100;
const VOICE_BARS = 40;
const voiceKey = (id) => `chatvoice/${id.slice(0, 2)}/${id}.luxv`;
const imageKey = (id, size) => `chatimages/${id.slice(0, 2)}/${id}${size === 'thumb' ? '-t' : ''}.webp`;

/** Which picture format the bytes really are (by magic bytes), or null. */
function sniffImage(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 16) return null;
    if (buf[0] === 0x89 && buf.slice(1, 8).equals(Buffer.from([0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
    if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
    return null;
}

const ADPCM_STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97,
    107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963,
    1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484,
    7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
const ADPCM_INDEX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];

/**
 * Checks a voice message ("LUXV", see above). Throws { status, message } when it is not one.
 * Returns { ms, wave } - wave = VOICE_BARS loudness values 0..100 for the bubble.
 */
function checkVoice(buf) {
    const fail = (message) => Object.assign(new Error(message), { status: 400 });
    if (!Buffer.isBuffer(buf) || buf.length < 17 || buf.toString('latin1', 0, 4) !== 'LUXV' || buf[4] !== 1) {
        throw fail('This is not a Lux voice message.');
    }
    const rate = buf.readUInt32LE(8);
    const samples = buf.readUInt32LE(12);
    if (rate !== VOICE_RATE) throw fail('Unsupported sample rate.');
    if (samples < VOICE_RATE / 4) throw fail('The voice message is too short.');
    if (samples > VOICE_MAX_SAMPLES) throw fail('Voice messages can be at most 5 minutes long.');
    if (buf.length !== 16 + Math.ceil(samples / 2)) throw fail('The voice message is damaged.');
    // decode once for the waveform (peak per bar)
    const per = Math.max(1, Math.floor(samples / VOICE_BARS));
    const peaks = new Array(VOICE_BARS).fill(0);
    let pred = 0;
    let index = 0;
    for (let n = 0; n < samples; n++) {
        const byte = buf[16 + (n >> 1)];
        const code = n & 1 ? byte >> 4 : byte & 15;
        const step = ADPCM_STEPS[index];
        let diff = step >> 3;
        if (code & 4) diff += step;
        if (code & 2) diff += step >> 1;
        if (code & 1) diff += step >> 2;
        pred += code & 8 ? -diff : diff;
        if (pred > 32767) pred = 32767;
        else if (pred < -32768) pred = -32768;
        index += ADPCM_INDEX[code];
        if (index < 0) index = 0;
        else if (index > 88) index = 88;
        const bar = Math.min(VOICE_BARS - 1, Math.floor(n / per));
        const a = pred < 0 ? -pred : pred;
        if (a > peaks[bar]) peaks[bar] = a;
    }
    const max = Math.max(1, ...peaks);
    const wave = peaks.map((p) => Math.round(Math.sqrt(p / max) * 100));
    return { ms: Math.round((samples * 1000) / VOICE_RATE), wave };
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
    // Edited messages carry the time of the last edit (0 = never), voice messages their file.
    await connection.query('ALTER TABLE lux_messages ADD COLUMN IF NOT EXISTS edited_at BIGINT NOT NULL DEFAULT 0');
    await connection.query('ALTER TABLE lux_messages ADD COLUMN IF NOT EXISTS voice TEXT');
    // Replies, and the last change that is not an edit (reaction, quoted message edited or deleted).
    await connection.query('ALTER TABLE lux_messages ADD COLUMN IF NOT EXISTS reply_to INTEGER');
    await connection.query('ALTER TABLE lux_messages ADD COLUMN IF NOT EXISTS changed_at BIGINT NOT NULL DEFAULT 0');
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_messages_reply ON lux_messages(reply_to)');
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_message_reactions (
            message_id INTEGER NOT NULL,
            uuid VARCHAR(32) NOT NULL,
            emoji VARCHAR(12) NOT NULL,
            created_at BIGINT NOT NULL DEFAULT 0,
            PRIMARY KEY (message_id, uuid, emoji)
        )
    `);
    // Deleted messages: only the id stays (a few days), so the other side removes it too.
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_message_deletes (
            message_id INTEGER PRIMARY KEY,
            a_uuid VARCHAR(32) NOT NULL,
            b_uuid VARCHAR(32) NOT NULL,
            created_at BIGINT NOT NULL DEFAULT 0
        )
    `);
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_message_deletes_pair ON lux_message_deletes(a_uuid, b_uuid, created_at)');
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_chat_voice (
            id VARCHAR(32) PRIMARY KEY,
            owner_uuid VARCHAR(32) NOT NULL,
            peer_uuid VARCHAR(32),
            message_id INTEGER,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            wave TEXT,
            bytes INTEGER NOT NULL DEFAULT 0,
            created_at BIGINT NOT NULL DEFAULT 0
        )
    `);
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_chat_voice_owner ON lux_chat_voice(owner_uuid, created_at)');
    // Reports (admin inbox). messages = JSON snapshot of the chat when the report was made.
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_reports (
            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            reporter_uuid VARCHAR(32) NOT NULL,
            reported_uuid VARCHAR(32) NOT NULL,
            reason VARCHAR(20) NOT NULL,
            details TEXT,
            messages TEXT,
            status VARCHAR(12) NOT NULL DEFAULT 'open',
            handled_by VARCHAR(100),
            handled_at BIGINT NOT NULL DEFAULT 0,
            note TEXT,
            created_at BIGINT NOT NULL DEFAULT 0
        )
    `);
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_reports_status ON lux_reports(status, created_at)');
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_reports_reporter ON lux_reports(reporter_uuid, created_at)');
    // Banned from friends, chat and invites (by an admin).
    // Per-account friends settings (shared by mod and launcher).
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_friend_settings (
            uuid VARCHAR(32) PRIMARY KEY,
            share_server BOOLEAN NOT NULL DEFAULT TRUE,
            updated_at BIGINT NOT NULL DEFAULT 0
        )
    `);
    // requests: everyone | friends_of_friends | nobody; status: online | away | dnd | invisible
    await connection.query("ALTER TABLE lux_friend_settings ADD COLUMN IF NOT EXISTS requests VARCHAR(20) NOT NULL DEFAULT 'everyone'");
    await connection.query("ALTER TABLE lux_friend_settings ADD COLUMN IF NOT EXISTS status VARCHAR(12) NOT NULL DEFAULT 'online'");
    // "Share anonymous usage data" in the launcher: off = the player is not counted in the mod either.
    await connection.query('ALTER TABLE lux_friend_settings ADD COLUMN IF NOT EXISTS launcher_stats BOOLEAN NOT NULL DEFAULT TRUE');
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
    /** uuid -> { name, version, mod, since, at }: players with the game open who are counted in the online number of the admin panel */
    const counted = new Map();
    /** uuid -> usage statistics switched on in the launcher? (cache of lux_friend_settings.launcher_stats) */
    const launcherStats = new Map();
    /** uuid -> time of the last Lux Launcher heartbeat (launcher open; the game does not have to run) */
    const launcherSeen = new Map();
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
    /** "from>to" -> last time `from` was typing to `to` */
    const typing = new Map();
    /** uuid -> last texts [{ text, at }] (same message again and again = spam) */
    const lastTexts = new Map();
    function noRepeats(uuid, text) {
        const t = Date.now();
        const key = text.toLowerCase().replace(/\s+/g, ' ');
        const list = (lastTexts.get(uuid) || []).filter((x) => t - x.at < 60 * 1000);
        if (list.filter((x) => x.text === key).length >= 2) {
            throw new HttpError(429, 'Please do not send the same message again and again.');
        }
        list.push({ text: key, at: t });
        lastTexts.set(uuid, list.slice(-10));
        if (lastTexts.size > 20000) lastTexts.clear();
    }
    // eslint-disable-next-line no-control-regex
    const cleanText = (v) => String(v || '').replace(/§./g, '').replace(/[\u0000-\u001f\u007f§]/g, ' ').trim();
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

    /** Presence as friends see it: null when offline, banned or set to invisible. */
    async function online(uuid) {
        let p = presence.get(uuid);
        if (!p || p.at < now() - ONLINE_MS) {
            // Game not running (or no mod): online "in the Lux Launcher" while the launcher is open.
            const seen = launcherSeen.get(uuid);
            if (!seen || seen < now() - ONLINE_MS) return null;
            p = { kind: 'launcher', version: null, server: null, publicAddress: null, icon: null, address: null, at: seen };
        }
        if (await banOf(uuid)) return null;
        if ((await settingsOf(uuid)).status === 'invisible') return null;
        return p;
    }

    async function launcherStatsOn(uuid) {
        if (launcherStats.has(uuid)) return launcherStats.get(uuid);
        const [rows] = await pool.query('SELECT launcher_stats FROM lux_friend_settings WHERE uuid = ?', [uuid]);
        const on = rows[0] ? rows[0].launcher_stats !== false : true;
        if (launcherStats.size > 20000) launcherStats.clear();
        launcherStats.set(uuid, on);
        return on;
    }

    /** The launcher tells its "Share anonymous usage data" switch with every heartbeat; kept for the account. */
    async function setLauncherStats(uuid, on) {
        if (await launcherStatsOn(uuid) === on) return;
        await pool.query(
            `INSERT INTO lux_friend_settings (uuid, launcher_stats, updated_at) VALUES (?, ?, ?)
             ON CONFLICT (uuid) DO UPDATE SET launcher_stats = EXCLUDED.launcher_stats RETURNING uuid`,
            [uuid, on, now()]
        );
        launcherStats.set(uuid, on);
        if (!on) counted.delete(uuid);
    }

    /**
     * Counts a player for the online number. Only mods that have the switch ("stats" in the
     * heartbeat) are counted, and only while it is on here and in the launcher.
     */
    async function countOnline(player, stats, version, mod) {
        const { uuid, name } = player;
        if (stats === true && await launcherStatsOn(uuid)) counted.set(uuid, { name, version, mod, since: Number(player.created_at) || null, at: now() });
        else counted.delete(uuid);
    }

    async function settingsOf(uuid) {
        const c = settingsCache.get(uuid);
        if (c && c.until > now()) return c.settings;
        const [rows] = await pool.query('SELECT share_server, requests, status FROM lux_friend_settings WHERE uuid = ?', [uuid]);
        const r = rows[0];
        const settings = {
            shareServer: r ? !!r.share_server : true,
            requests: r && REQUEST_MODES.includes(r.requests) ? r.requests : 'everyone',
            status: r && STATUSES.includes(r.status) ? r.status : 'online',
        };
        if (settingsCache.size > 20000) settingsCache.clear();
        settingsCache.set(uuid, { settings, until: now() + 60000 });
        return settings;
    }

    /**
     * Saves only the fields in the patch. Launcher and mod can change settings at the same moment
     * (e.g. status in the launcher, server sharing in the game): each write touches only its own
     * column, so neither overwrites the other with an old value. Last write wins per field.
     */
    async function saveSettings(uuid, patch) {
        const cur = await settingsOf(uuid);
        const next = { ...cur };
        const cols = [];
        if (typeof patch.shareServer === 'boolean') {
            next.shareServer = patch.shareServer;
            cols.push('share_server');
        }
        if (REQUEST_MODES.includes(patch.requests)) {
            next.requests = patch.requests;
            cols.push('requests');
        }
        if (STATUSES.includes(patch.status)) {
            next.status = patch.status;
            cols.push('status');
        }
        if (!cols.length) return cur;
        const set = [...cols.map((c) => `${c} = EXCLUDED.${c}`), 'updated_at = EXCLUDED.updated_at'].join(', ');
        await pool.query(
            `INSERT INTO lux_friend_settings (uuid, share_server, requests, status, updated_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT (uuid) DO UPDATE SET ${set} RETURNING uuid`,
            [uuid, next.shareServer, next.requests, next.status, now()]
        );
        // read back: another field may have been changed by the other client meanwhile
        settingsCache.delete(uuid);
        Object.assign(next, await settingsOf(uuid));
        // Takes effect right away for what friends see.
        const p = presence.get(uuid);
        if (p && p.kind === 'server') Object.assign(p, visibleServer(p.address, next.shareServer));
        return next;
    }

    /** Only valid values from a settings patch; throws 400 on wrong types. */
    function cleanSettingsPatch(b) {
        const patch = {};
        if (b.shareServer !== undefined) {
            if (typeof b.shareServer !== 'boolean') throw new HttpError(400, 'shareServer must be true or false.');
            patch.shareServer = b.shareServer;
        }
        if (b.requests !== undefined) {
            if (!REQUEST_MODES.includes(b.requests)) throw new HttpError(400, `requests must be one of ${REQUEST_MODES.join(', ')}.`);
            patch.requests = b.requests;
        }
        if (b.status !== undefined) {
            if (!STATUSES.includes(b.status)) throw new HttpError(400, `status must be one of ${STATUSES.join(', ')}.`);
            patch.status = b.status;
        }
        return patch;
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
                // online | away | dnd (invisible players are simply offline)
                status: p ? (await settingsOf(r.uuid)).status : 'offline',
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

    async function friendsOf(u) {
        const [l] = await pool.query('SELECT a_uuid, b_uuid FROM lux_friends WHERE a_uuid = ? OR b_uuid = ?', [u, u]);
        return new Set(l.map((x) => (x.a_uuid === u ? x.b_uuid : x.a_uuid)));
    }

    async function haveMutualFriend(x, y) {
        const a = await friendsOf(x);
        if (!a.size) return false;
        for (const u of await friendsOf(y)) if (a.has(u)) return true;
        return false;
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

    function parseVoice(raw) {
        try {
            const v = JSON.parse(raw);
            if (!v || !IMAGE_ID_RE.test(v.id)) return null;
            const wave = Array.isArray(v.wave) ? v.wave.slice(0, VOICE_BARS).map((x) => Math.max(0, Math.min(100, Number(x) || 0))) : [];
            return { id: v.id, ms: Math.max(0, Number(v.ms) || 0), wave };
        } catch {
            return null;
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
            edited: Number(m.edited_at) || 0,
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
            if (inv.host) {
                // Host World invite: valid while the world is online.
                out.host = true;
                out.active = typeof ctx.hostOnline === 'function' && ctx.hostOnline(String(inv.host));
                // Which Minecraft version the world runs on, so the mod can help when it differs.
                const info = out.active && typeof ctx.hostInfo === 'function' ? ctx.hostInfo(String(inv.host)) : null;
                if (info) {
                    out.hostVersion = info.version;
                    out.hostProtocol = info.protocol;
                    out.hostAny = info.any;
                }
            } else out.active = !!(p && p.at >= now() - ONLINE_MS && p.kind === 'server' && p.address && p.address === inv.address
                && Number(m.created_at) >= (p.joined || 0));
        } else if (m.voice) {
            const v = parseVoice(m.voice);
            if (v) {
                out.voice = v;
                // Older mods only know text.
                out.text = '[Voice message]';
            } else {
                out.text = m.body || '';
            }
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

    /** What a reply shows of the message it answers. */
    function quoteOut(m, me) {
        const o = messageOut(m, me);
        const out = { id: o.id, from: o.from, mine: o.mine, kind: o.kind, text: '' };
        if (o.kind === 'invite') out.text = o.server || '';
        else if (o.voice) {
            out.kind = 'voice';
            out.ms = o.voice.ms;
        } else if (o.images) {
            out.kind = 'image';
            out.text = o.caption;
            out.images = o.images.length;
            out.image = o.images[0].id;
        } else out.text = o.text || '';
        out.text = out.text.slice(0, QUOTE_TEXT);
        return out;
    }

    /** Messages as the clients get them, with quotes and reactions. */
    async function messagesOut(rows, me) {
        if (!rows.length) return [];
        const list = rows.map((m) => messageOut(m, me));
        const ids = list.map((m) => m.id);
        const [reactions] = await pool.query(
            `SELECT message_id, uuid, emoji FROM lux_message_reactions WHERE message_id IN (${ids.map(() => '?').join(',')}) ORDER BY created_at ASC`, ids
        );
        const byMessage = new Map();
        for (const r of reactions) {
            const id = Number(r.message_id);
            if (!byMessage.has(id)) byMessage.set(id, new Map());
            const emojis = byMessage.get(id);
            const e = emojis.get(r.emoji) || { emoji: r.emoji, count: 0, mine: false };
            e.count++;
            if (r.uuid === me) e.mine = true;
            emojis.set(r.emoji, e);
        }
        const replyIds = [...new Set(rows.map((m) => Number(m.reply_to) || 0).filter((id) => id > 0))];
        const quoted = new Map();
        if (replyIds.length) {
            const [found] = await pool.query(`SELECT * FROM lux_messages WHERE id IN (${replyIds.map(() => '?').join(',')})`, replyIds);
            for (const m of found) quoted.set(Number(m.id), m);
        }
        rows.forEach((m, i) => {
            const emojis = byMessage.get(list[i].id);
            if (emojis) list[i].reactions = [...emojis.values()];
            const replyTo = Number(m.reply_to) || 0;
            if (replyTo) {
                const q = quoted.get(replyTo);
                list[i].reply = q ? quoteOut(q, me) : { id: replyTo, deleted: true };
            }
        });
        return list;
    }

    const oneOut = async (m, me) => (await messagesOut([m], me))[0];

    // ------------------------------------------------------------------ overview + heartbeat

    router.get('/friends', wrap(async (req, res) => {
        const p = await requireMod(req);
        const ban = await banOf(p.uuid);
        if (ban) return res.json({ banned: true, reason: ban.reason, limit: MAX_FRIENDS, friends: [], incoming: [], outgoing: [], blocked: [] });
        res.json({
            banned: false,
            limit: MAX_FRIENDS,
            maxImages: MAX_IMAGES_PER_MESSAGE,
            maxRequests: MAX_INCOMING,
            maxVoiceMs: VOICE_MAX_MS,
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
        res.json(await saveSettings(p.uuid, cleanSettingsPatch(req.body || {})));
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
     * Launcher heartbeat (every ~20 s while the Lux Launcher is open): friends see you online
     * "in the Lux Launcher" when the game is not running. The game's own heartbeat always wins.
     * Body: { analytics } = the "Share anonymous usage data" switch (missing in older launchers).
     * Answer: the account settings (status etc.), so a change made in the game shows up in the launcher.
     */
    router.post('/friends/presence', pollLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        if (req.body && typeof req.body.analytics === 'boolean') await setLauncherStats(p.uuid, req.body.analytics);
        const ban = await banOf(p.uuid);
        if (ban) return res.json({ banned: true, reason: ban.reason });
        launcherSeen.set(p.uuid, now());
        if (launcherSeen.size > 50000) launcherSeen.clear();
        res.json({ banned: false, settings: await settingsOf(p.uuid) });
    }));

    /**
     * Heartbeat (every few seconds while the game runs): what the player is doing right now.
     * Body: { kind: 'menu'|'single'|'server', version, server (public name or null), address, since (last message id seen),
     *         stats (count me in the online statistics), mod (version of Lux Client, newer mods only) }
     * Answer: new incoming messages since `since`, open request count, unread total.
     */
    router.post('/friends/poll', pollLimiter, wrap(async (req, res) => {
        const p = await requireMod(req);
        const b = req.body || {};
        const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
        await countOnline(p, b.stats, str(b.version, 20), str(b.mod, 20));
        const ban = await banOf(p.uuid);
        if (ban) return res.json({ banned: true, reason: ban.reason, messages: [], requests: 0, unread: 0 });
        const kind = ['menu', 'single', 'server'].includes(b.kind) ? b.kind : 'menu';
        const address = kind === 'server' ? str(b.address, 100) : null;
        const prev = presence.get(p.uuid);
        const joined = prev && prev.address === address && prev.at >= now() - ONLINE_MS ? prev.joined : now();
        // Newer mods send a setting when the player changed it in the game (bad values are ignored here).
        let settings = await settingsOf(p.uuid);
        const patch = {};
        if (typeof b.shareServer === 'boolean' && b.shareServer !== settings.shareServer) patch.shareServer = b.shareServer;
        if (REQUEST_MODES.includes(b.requests) && b.requests !== settings.requests) patch.requests = b.requests;
        if (STATUSES.includes(b.status) && b.status !== settings.status) patch.status = b.status;
        if (Object.keys(patch).length) settings = await saveSettings(p.uuid, patch);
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
            messages = await messagesOut(rows, p.uuid);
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
            requestMode: settings.requests,
            status: settings.status,
        });
    }));

    // ------------------------------------------------------------------ requests

    // Profile card in the mod (look at a Lux player + key): public stats and the friendship state.
    // The streak only shows while it is running and when the player did not hide it from the leaderboard.
    // For friends (and oneself) the answer also has activity, friendsSince, messages ... (friendDetails).
    router.get('/friends/profile/:uuid', limiter(60), wrap(async (req, res) => {
        const me = await requireMod(req);
        const uuid = String(req.params.uuid || '').replace(/-/g, '').toLowerCase();
        if (!/^[0-9a-f]{32}$/.test(uuid)) throw new HttpError(400, 'Invalid player.');
        const [rows] = await pool.query(
            'SELECT uuid, name, created_at, last_seen, playtime_ms, daily_streak, daily_best, daily_last, lb_hidden, partner FROM lux_players WHERE uuid = ?',
            [uuid]
        );
        const p = rows[0];
        if (!p) throw new HttpError(404, 'This player does not use Lux Client.');
        const [[own]] = await pool.query('SELECT COUNT(*) AS n FROM lux_owned WHERE uuid = ?', [uuid]);
        const today = T.day(now());
        const running = p.daily_last && p.daily_last >= T.addDays(today, -1);
        let friend = 'none';
        if (uuid === me.uuid) friend = 'self';
        else if (await areFriends(me.uuid, uuid)) friend = 'friend';
        else if (await blocked(me.uuid, uuid)) friend = 'blocked';
        else {
            const [out] = await pool.query('SELECT 1 AS ok FROM lux_friend_requests WHERE from_uuid = ? AND to_uuid = ?', [me.uuid, uuid]);
            const [inc] = await pool.query('SELECT 1 AS ok FROM lux_friend_requests WHERE from_uuid = ? AND to_uuid = ?', [uuid, me.uuid]);
            friend = out.length ? 'outgoing' : inc.length ? 'incoming' : 'none';
        }
        res.set('Cache-Control', 'no-store');
        res.json({
            uuid,
            name: p.name,
            partner: Boolean(p.partner),
            since: Number(p.created_at) || null,
            playtimeMs: Number(p.playtime_ms) || 0,
            streak: p.lb_hidden ? null : (running ? Number(p.daily_streak) || 0 : 0),
            bestStreak: p.lb_hidden ? null : Number(p.daily_best) || 0,
            cosmetics: Number(own ? own.n : 0),
            friend,
            ...(friend === 'self' || friend === 'friend' ? await friendDetails(me, uuid) : {})
        });
    }));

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
        // The other player decides who may ask (gear in the friends menu).
        const mode = (await settingsOf(other.uuid)).requests;
        if (mode === 'nobody') throw new HttpError(403, `${other.name} does not accept friend requests.`);
        if (mode === 'friends_of_friends' && !(await haveMutualFriend(me.uuid, other.uuid))) {
            throw new HttpError(403, `${other.name} only accepts friend requests from friends of friends.`);
        }
        await checkCap(me.uuid, other.uuid, other.name);
        const [[inbox]] = await pool.query('SELECT COUNT(*) AS n FROM lux_friend_requests WHERE to_uuid = ?', [other.uuid]);
        if (Number(inbox ? inbox.n : 0) >= MAX_INCOMING) {
            throw new HttpError(429, `${other.name} has too many open friend requests right now - try again later.`);
        }
        throttle(`req:${me.uuid}`, 10 * 60 * 1000, 15, 'Too many friend requests - please wait a moment.');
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
        res.json({ messages: await messagesOut(rows.reverse(), me.uuid), more: rows.length === PAGE });
    }));

    /** The message a new one answers (must be from the same chat), or null. */
    async function replyTarget(raw, me, other) {
        if (raw === undefined || raw === null) return null;
        const id = Number(raw);
        if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new HttpError(400, 'Invalid reply.');
        const [rows] = await pool.query(
            'SELECT id FROM lux_messages WHERE id = ? AND ((from_uuid = ? AND to_uuid = ?) OR (from_uuid = ? AND to_uuid = ?))',
            [id, me, other, other, me]
        );
        if (!rows[0]) throw new HttpError(400, 'The message you are replying to no longer exists.');
        return id;
    }

    router.post('/friends/messages/:uuid', messageLimiter, wrap(async (req, res) => {
        const { me, other } = await requireChat(req);
        const text = cleanText(req.body && req.body.text);
        const rawIds = req.body && req.body.images;
        if (rawIds !== undefined && rawIds !== null && !Array.isArray(rawIds)) throw new HttpError(400, 'Invalid pictures.');
        const ids = [...new Set((rawIds || []).map((x) => String(x || '').toLowerCase()))];
        if (ids.length > MAX_IMAGES_PER_MESSAGE) throw new HttpError(400, `At most ${MAX_IMAGES_PER_MESSAGE} pictures per message.`);
        if (ids.some((id) => !IMAGE_ID_RE.test(id))) throw new HttpError(400, 'Invalid pictures.');
        const voiceId = req.body && req.body.voice != null ? String(req.body.voice).toLowerCase() : null;
        if (voiceId !== null && !IMAGE_ID_RE.test(voiceId)) throw new HttpError(400, 'Invalid voice message.');
        if (voiceId && (ids.length || text)) throw new HttpError(400, 'A voice message is sent on its own.');
        if (!text && !ids.length && !voiceId) throw new HttpError(400, 'Empty message.');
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
        let voice = null;
        if (voiceId) {
            const [rows] = await pool.query(
                'SELECT id, duration_ms, wave FROM lux_chat_voice WHERE owner_uuid = ? AND message_id IS NULL AND id = ?', [me.uuid, voiceId]
            );
            if (!rows[0]) throw new HttpError(400, 'The voice message is missing or was already sent - please record it again.');
            let wave = [];
            try {
                wave = JSON.parse(rows[0].wave || '[]');
            } catch {
                wave = [];
            }
            voice = { id: voiceId, ms: Number(rows[0].duration_ms), wave };
        }
        const replyTo = await replyTarget(req.body && req.body.replyTo, me.uuid, other);
        throttle(`msg1:${me.uuid}`, 1000, 1, 'Slow down - one message per second.');
        throttle(`msg:${me.uuid}`, 10 * 1000, 5, 'Too many messages - please wait a moment.');
        throttle(`msgmin:${me.uuid}`, 60 * 1000, 20, 'Too many messages - please wait a moment.');
        if (text) noRepeats(me.uuid, text);
        const [ins] = await pool.query(
            'INSERT INTO lux_messages (from_uuid, to_uuid, kind, body, images, voice, reply_to, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *',
            [me.uuid, other, 'text', text, images.length ? JSON.stringify(images) : null, voice ? JSON.stringify(voice) : null, replyTo, now()]
        );
        const msg = ins.rows[0];
        typing.delete(`${me.uuid}>${other}`);
        if (voice) {
            await pool.query('UPDATE lux_chat_voice SET message_id = ?, peer_uuid = ? WHERE owner_uuid = ? AND id = ?', [Number(msg.id), other, me.uuid, voiceId]);
        }
        if (ids.length) {
            await pool.query(
                `UPDATE lux_chat_images SET message_id = ?, peer_uuid = ? WHERE owner_uuid = ? AND id IN (${ids.map(() => '?').join(',')})`,
                [Number(msg.id), other, me.uuid, ...ids]
            );
        }
        res.json({ success: true, message: await oneOut(msg, me.uuid) });
    }));

    // ------------------------------------------------------------------ edit, delete, typing, read state

    /** Own message in a chat with a friend (only text / picture / voice messages, no invites). */
    async function ownMessage(req) {
        const me = await requireSocial(req);
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid message.');
        const [rows] = await pool.query('SELECT * FROM lux_messages WHERE id = ?', [id]);
        const m = rows[0];
        if (!m || m.from_uuid !== me.uuid) throw new HttpError(404, 'Message not found.');
        if (m.kind !== 'text') throw new HttpError(400, 'Invites cannot be changed.');
        return { me, m };
    }

    router.post('/friends/message/:id/edit', messageLimiter, wrap(async (req, res) => {
        const { me, m } = await ownMessage(req);
        if (m.voice) throw new HttpError(400, 'Voice messages cannot be edited.');
        if (!(await areFriends(me.uuid, m.to_uuid))) throw new HttpError(403, 'You can only write to friends.');
        const text = cleanText(req.body && req.body.text);
        if (text.length > MAX_TEXT) throw new HttpError(400, `At most ${MAX_TEXT} characters.`);
        if (!text && !parseImages(m.images).length) throw new HttpError(400, 'Empty message - delete it instead.');
        if (text === (m.body || '')) return res.json({ success: true, message: await oneOut(m, me.uuid) });
        throttle(`edit:${me.uuid}`, 60 * 1000, 15, 'Too many edits - please wait a moment.');
        await pool.query('UPDATE lux_messages SET body = ?, edited_at = ? WHERE id = ?', [text, now(), Number(m.id)]);
        await touchReplies([Number(m.id)]);
        const [rows] = await pool.query('SELECT * FROM lux_messages WHERE id = ?', [Number(m.id)]);
        res.json({ success: true, message: await oneOut(rows[0], me.uuid) });
    }));

    /** Replies quote these messages: both sides load the replies again. */
    async function touchReplies(ids) {
        await pool.query(`UPDATE lux_messages SET changed_at = ? WHERE reply_to IN (${ids.map(() => '?').join(',')})`, [now(), ...ids]);
    }

    /** Adds (on: true) or removes (on: false) one own reaction to a message of the chat. */
    router.post('/friends/message/:id/react', limiter(90), wrap(async (req, res) => {
        const me = await requireSocial(req);
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0 || id > 2147483647) throw new HttpError(400, 'Invalid message.');
        const emoji = req.body && req.body.emoji;
        if (!REACTIONS.includes(emoji)) throw new HttpError(400, 'Unknown reaction.');
        if (typeof req.body.on !== 'boolean') throw new HttpError(400, 'on must be true or false.');
        const [rows] = await pool.query('SELECT * FROM lux_messages WHERE id = ?', [id]);
        const m = rows[0];
        if (!m || (m.from_uuid !== me.uuid && m.to_uuid !== me.uuid)) throw new HttpError(404, 'Message not found.');
        const other = m.from_uuid === me.uuid ? m.to_uuid : m.from_uuid;
        if (!(await areFriends(me.uuid, other))) throw new HttpError(403, 'You can only write to friends.');
        throttle(`react:${me.uuid}`, 60 * 1000, 40, 'Too many reactions - please wait a moment.');
        if (req.body.on) {
            await pool.query(
                `INSERT INTO lux_message_reactions (message_id, uuid, emoji, created_at) VALUES (?, ?, ?, ?)
                 ON CONFLICT (message_id, uuid, emoji) DO NOTHING RETURNING message_id`,
                [id, me.uuid, emoji, now()]
            );
        } else {
            await pool.query('DELETE FROM lux_message_reactions WHERE message_id = ? AND uuid = ? AND emoji = ?', [id, me.uuid, emoji]);
        }
        await pool.query('UPDATE lux_messages SET changed_at = ? WHERE id = ?', [now(), id]);
        res.json({ success: true, message: await oneOut(m, me.uuid) });
    }));

    router.post('/friends/message/:id/delete', messageLimiter, wrap(async (req, res) => {
        const { me, m } = await ownMessage(req);
        await deleteMessages([m]);
        res.json({ success: true, id: Number(m.id) });
    }));

    /** Removes messages for both sides (with their pictures and voice files). */
    async function deleteMessages(list) {
        if (!list.length) return;
        const ids = list.map((m) => Number(m.id));
        const marks = ids.map(() => '?').join(',');
        const [imgs] = await pool.query(`SELECT id FROM lux_chat_images WHERE message_id IN (${marks})`, ids);
        const [voices] = await pool.query(`SELECT id FROM lux_chat_voice WHERE message_id IN (${marks})`, ids);
        const keys = [...imgs.flatMap((r) => [imageKey(r.id, 'full'), imageKey(r.id, 'thumb')]), ...voices.map((r) => voiceKey(r.id))];
        if (keys.length) await getStorage().remove(keys).catch(() => {});
        if (imgs.length) await pool.query(`DELETE FROM lux_chat_images WHERE message_id IN (${marks})`, ids);
        if (voices.length) await pool.query(`DELETE FROM lux_chat_voice WHERE message_id IN (${marks})`, ids);
        await pool.query(`DELETE FROM lux_message_reactions WHERE message_id IN (${marks})`, ids);
        await pool.query(`DELETE FROM lux_messages WHERE id IN (${marks})`, ids);
        await touchReplies(ids);
        for (const m of list) {
            const [a, b] = pair(m.from_uuid, m.to_uuid);
            await pool.query(
                'INSERT INTO lux_message_deletes (message_id, a_uuid, b_uuid, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (message_id) DO NOTHING RETURNING message_id',
                [Number(m.id), a, b, now()]
            );
        }
    }

    /** "typing..." - sent every few seconds while the player types; expires after TYPING_MS. */
    router.post('/friends/typing/:uuid', limiter(60), wrap(async (req, res) => {
        const { me, other } = await requireChat(req);
        typing.set(`${me.uuid}>${other}`, now());
        if (typing.size > 50000) typing.clear();
        res.json({ success: true });
    }));

    /**
     * What changed in an open chat (both clients ask every few seconds while a chat is open):
     *   ?after=<newest message id the client has>&changes=<"now" of the last answer>&seen=1
     * Answer: new messages (both directions), edited messages (also new reactions) and deleted ids since `changes`,
     * whether the friend is typing, up to which of my messages the friend has read, and `now`.
     * seen=1 marks the friend's messages as read (the chat is on screen).
     */
    router.get('/friends/chat/:uuid', limiter(150), wrap(async (req, res) => {
        const me = await requireSocial(req);
        const other = target(req);
        if (!(await areFriends(me.uuid, other))) throw new HttpError(403, 'You can only read chats with friends.');
        const t = now();
        const after = Number(req.query.after);
        const since = Number(req.query.changes);
        const pairArgs = [me.uuid, other, other, me.uuid];
        const pairSql = '((from_uuid = ? AND to_uuid = ?) OR (from_uuid = ? AND to_uuid = ?))';
        if (req.query.seen === '1') {
            await pool.query('UPDATE lux_messages SET read = TRUE WHERE to_uuid = ? AND from_uuid = ? AND read = FALSE', [me.uuid, other]);
        }
        let messages = [];
        if (Number.isInteger(after) && after >= 0) {
            const [rows] = await pool.query(`SELECT * FROM lux_messages WHERE ${pairSql} AND id > ? ORDER BY id ASC LIMIT ${PAGE}`, [...pairArgs, after]);
            messages = await messagesOut(rows, me.uuid);
        }
        let edited = [];
        let deleted = [];
        if (Number.isFinite(since) && since > 0) {
            // 3 s overlap: an edit in the same millisecond as the last answer is not lost (applying twice is harmless).
            const from = since - 3000;
            const [rows] = await pool.query(`SELECT * FROM lux_messages WHERE ${pairSql} AND (edited_at > ? OR changed_at > ?) ORDER BY id ASC LIMIT 100`, [...pairArgs, from, from]);
            edited = await messagesOut(rows, me.uuid);
            const [a, b] = pair(me.uuid, other);
            const [dels] = await pool.query('SELECT message_id FROM lux_message_deletes WHERE a_uuid = ? AND b_uuid = ? AND created_at > ?', [a, b, from]);
            deleted = dels.map((d) => Number(d.message_id));
        }
        const [[read]] = await pool.query(
            'SELECT MAX(id) AS id FROM lux_messages WHERE from_uuid = ? AND to_uuid = ? AND read = TRUE', [me.uuid, other]
        );
        const typedAt = typing.get(`${other}>${me.uuid}`) || 0;
        const p = await online(other);
        res.json({
            now: t,
            messages,
            edited,
            deleted,
            typing: !!p && t - typedAt < TYPING_MS,
            readUpTo: Number((read && read.id) || 0),
        });
    }));

    // ------------------------------------------------------------------ voice messages

    const rawVoice = express.raw({ type: () => true, limit: VOICE_MAX_BYTES + 1024 });

    /** Upload one voice message ("LUXV", raw body). Answer: { id, ms, wave }. Send it with a message within 2 hours. */
    router.post('/friends/voice', limiter(20), rawVoice, wrap(async (req, res) => {
        const me = await requireSocial(req);
        if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'No voice message.');
        throttle(`voice:${me.uuid}`, 60 * 1000, 8, 'Too many voice messages - please wait a moment.');
        const [[day]] = await pool.query('SELECT COUNT(*) AS n FROM lux_chat_voice WHERE owner_uuid = ? AND created_at > ?', [me.uuid, now() - 86400000]);
        if (Number(day ? day.n : 0) >= VOICE_PER_DAY) throw new HttpError(429, `At most ${VOICE_PER_DAY} voice messages per day.`);
        let info;
        try {
            info = checkVoice(req.body);
        } catch (e) {
            throw new HttpError(e.status || 400, e.status ? e.message : 'This voice message could not be read.');
        }
        const id = crypto.randomBytes(16).toString('hex');
        await getStorage().put(voiceKey(id), req.body, {});
        await pool.query(
            'INSERT INTO lux_chat_voice (id, owner_uuid, duration_ms, wave, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
            [id, me.uuid, info.ms, JSON.stringify(info.wave), req.body.length, now()]
        );
        res.json({ success: true, id, ms: info.ms, wave: info.wave });
    }));

    /** A voice message, only for the two players of that chat. */
    router.get('/friends/voice/:id', limiter(600), wrap(async (req, res) => {
        const me = await requireMod(req);
        const id = String(req.params.id || '').toLowerCase();
        if (!IMAGE_ID_RE.test(id)) throw new HttpError(404, 'Not found.');
        const [rows] = await pool.query('SELECT owner_uuid, peer_uuid FROM lux_chat_voice WHERE id = ?', [id]);
        const row = rows[0];
        if (!row || (row.owner_uuid !== me.uuid && row.peer_uuid !== me.uuid)) throw new HttpError(404, 'Not found.');
        let file;
        try {
            file = await getStorage().get(voiceKey(id));
        } catch {
            throw new HttpError(404, 'Not found.');
        }
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Content-Disposition', `attachment; filename="${id}.luxv"`);
        res.setHeader('Cache-Control', 'private, max-age=604800, immutable');
        if (file.size) res.setHeader('Content-Length', String(file.size));
        file.stream.on('error', () => res.destroy());
        file.stream.pipe(res);
    }));

    // ------------------------------------------------------------------ reports

    /**
     * Report a player (friend, someone who sent a request, or someone blocked). The last 30
     * messages between both are copied into the report so admins see what happened even if
     * messages get deleted later. block=true blocks the player at the same time.
     */
    router.post('/friends/report', limiter(10), wrap(async (req, res) => {
        const me = await requireMod(req);
        const other = target(req);
        if (other === me.uuid) throw new HttpError(400, 'You cannot report yourself.');
        const op = await player(other);
        if (!op) throw new HttpError(404, 'Unknown player.');
        const b = req.body || {};
        const reason = REPORT_REASONS.includes(b.reason) ? b.reason : null;
        if (!reason) throw new HttpError(400, `reason must be one of ${REPORT_REASONS.join(', ')}.`);
        const details = cleanText(b.details).slice(0, 1000);
        const [known] = await pool.query(
            'SELECT 1 AS ok FROM lux_friend_requests WHERE from_uuid = ? AND to_uuid = ?', [other, me.uuid]
        );
        const related = (await areFriends(me.uuid, other)) || known.length > 0 || (await blocked(me.uuid, other))
            || (await pool.query('SELECT 1 AS ok FROM lux_messages WHERE from_uuid = ? AND to_uuid = ? LIMIT 1', [other, me.uuid]))[0].length > 0;
        if (!related) throw new HttpError(403, 'You can only report players you are in contact with.');
        const [open] = await pool.query(
            "SELECT id FROM lux_reports WHERE reporter_uuid = ? AND reported_uuid = ? AND status = 'open'", [me.uuid, other]
        );
        if (open.length) throw new HttpError(409, `You already reported ${op.name} - the team is looking at it.`);
        const [[day]] = await pool.query('SELECT COUNT(*) AS n FROM lux_reports WHERE reporter_uuid = ? AND created_at > ?', [me.uuid, now() - 86400000]);
        if (Number(day ? day.n : 0) >= REPORTS_PER_DAY) throw new HttpError(429, 'You sent a lot of reports today - please try again tomorrow.');
        const [msgs] = await pool.query(
            `SELECT * FROM lux_messages WHERE ((from_uuid = ? AND to_uuid = ?) OR (from_uuid = ? AND to_uuid = ?)) ORDER BY id DESC LIMIT 30`,
            [me.uuid, other, other, me.uuid]
        );
        const snapshot = msgs.reverse().map((m) => {
            const o = messageOut(m, me.uuid);
            return {
                id: o.id, from: o.from, at: o.at, kind: o.kind, edited: o.edited,
                text: o.kind === 'invite' ? `Invite: ${o.server || ''}` : (o.images ? o.caption : o.voice ? null : o.text) || '',
                images: o.images ? o.images.map((i) => i.id) : undefined,
                voice: o.voice ? o.voice.id : undefined,
            };
        });
        const [ins] = await pool.query(
            'INSERT INTO lux_reports (reporter_uuid, reported_uuid, reason, details, messages, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id',
            [me.uuid, other, reason, details || null, JSON.stringify(snapshot), now()]
        );
        // Without the chat itself: that stays in the admin panel.
        modNotify.notify('chat_report', { Player: op.name, 'Reported by': me.name, Reason: reason, Details: details });
        if (b.block === true) {
            await unfriend(me.uuid, other);
            await pool.query('DELETE FROM lux_friend_requests WHERE (from_uuid = ? AND to_uuid = ?) OR (from_uuid = ? AND to_uuid = ?)', [me.uuid, other, other, me.uuid]);
            await pool.query(
                'INSERT INTO lux_blocks (uuid, blocked_uuid, created_at) VALUES (?, ?, ?) ON CONFLICT (uuid, blocked_uuid) DO NOTHING RETURNING uuid',
                [me.uuid, other, now()]
            );
        }
        res.json({ success: true, id: Number(ins.rows[0].id) });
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

    /** What only friends see in GET /friends/profile/:uuid (launcher and friends menu of the mod). */
    async function friendDetails(me, other) {
        const [rows] = await pool.query('SELECT uuid, name, last_seen, created_at FROM lux_players WHERE uuid = ?', [other]);
        if (!rows[0]) throw new HttpError(404, 'Unknown player.');
        const [a, b] = pair(me.uuid, other);
        const [link] = await pool.query('SELECT created_at FROM lux_friends WHERE a_uuid = ? AND b_uuid = ?', [a, b]);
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
        return {
            uuid: rows[0].uuid,
            name: rows[0].name,
            online: !!p,
            status: p ? (await settingsOf(other)).status : 'offline',
            activity: activity(p),
            lastSeen: Number(rows[0].last_seen) || 0,
            luxSince: Number(rows[0].created_at) || 0,
            friendsSince: link[0] ? Number(link[0].created_at) : 0,
            friendCount: theirs.size,
            mutualFriends: mutual,
            messages: Number(count ? count.n : 0),
            muted: mutes.length > 0,
        };
    }

    router.post('/friends/invite/:uuid', messageLimiter, wrap(async (req, res) => {
        const { me, other } = await requireChat(req);
        // Host World: invite to the own fixed address <name>.host.pluginhub.de (only while it is online).
        const hostAddr = req.body && typeof req.body.hostAddress === 'string' ? req.body.hostAddress : null;
        let p = presence.get(me.uuid);
        if (hostAddr) {
            const { nameFromAddress } = require('./luxHost');
            const name = nameFromAddress(hostAddr);
            if (!name || !me.name || name !== String(me.name).toLowerCase()) {
                throw new HttpError(400, 'You can only invite to your own Host World address.');
            }
            if (typeof ctx.hostOnline === 'function' && !ctx.hostOnline(name)) {
                throw new HttpError(400, 'Your Host World is not online.');
            }
            p = { kind: 'server', server: 'Host World', address: `${name}.${require('./luxHost').DOMAIN}`, at: now() };
        }
        if (!p || p.kind !== 'server' || !p.address || p.at < now() - ONLINE_MS) {
            throw new HttpError(400, 'You can only invite while you are on a multiplayer server.');
        }
        throttle(`inv:${me.uuid}:${other}`, 30 * 1000, 1, 'You already invited this friend - wait a bit.');
        throttle(`invall:${me.uuid}`, 5 * 60 * 1000, 5, 'Too many invites - please wait a moment.');
        const body = JSON.stringify(hostAddr
            ? { server: p.server, address: p.address, host: p.address.split('.')[0] }
            : { server: p.server || p.address, address: p.address });
        const [ins] = await pool.query(
            'INSERT INTO lux_messages (from_uuid, to_uuid, kind, body, created_at) VALUES (?, ?, ?, ?, ?) RETURNING *',
            [me.uuid, other, 'invite', body, now()]
        );
        res.json({ success: true, message: await oneOut(ins.rows[0], me.uuid) });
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

    // ------------------------------------------------------------------ admin: report inbox

    const parseJson = (raw, fallback) => {
        try {
            return raw ? JSON.parse(raw) : fallback;
        } catch {
            return fallback;
        }
    };

    router.get('/admin/friend-reports', wrap(async (req, res) => {
        requireAdmin(req);
        const status = ['open', 'resolved', 'dismissed', 'all'].includes(req.query.status) ? req.query.status : 'open';
        const [rows] = status === 'all'
            ? await pool.query('SELECT * FROM lux_reports ORDER BY id DESC LIMIT 200', [])
            : await pool.query('SELECT * FROM lux_reports WHERE status = ? ORDER BY id DESC LIMIT 200', [status]);
        const ids = [...new Set(rows.flatMap((r) => [r.reporter_uuid, r.reported_uuid]))];
        const names = new Map();
        if (ids.length) {
            const [players] = await pool.query(`SELECT uuid, name FROM lux_players WHERE uuid IN (${ids.map(() => '?').join(',')})`, ids);
            for (const p of players) names.set(p.uuid, p.name);
        }
        const [[open]] = await pool.query("SELECT COUNT(*) AS n FROM lux_reports WHERE status = 'open'", []);
        const reports = [];
        for (const r of rows) {
            const [[count]] = await pool.query('SELECT COUNT(*) AS n FROM lux_reports WHERE reported_uuid = ?', [r.reported_uuid]);
            reports.push({
                id: Number(r.id),
                reporter: { uuid: r.reporter_uuid, name: names.get(r.reporter_uuid) || null },
                reported: { uuid: r.reported_uuid, name: names.get(r.reported_uuid) || null, reports: Number(count ? count.n : 0), banned: !!(await banOf(r.reported_uuid)) },
                reason: r.reason,
                details: r.details || '',
                messages: parseJson(r.messages, []),
                status: r.status,
                handledBy: r.handled_by || null,
                handledAt: Number(r.handled_at) || 0,
                note: r.note || '',
                at: Number(r.created_at),
            });
        }
        res.json({ open: Number(open ? open.n : 0), reports });
    }));

    router.post('/admin/friend-reports/:id', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid report.');
        const b = req.body || {};
        const status = ['open', 'resolved', 'dismissed'].includes(b.status) ? b.status : null;
        if (!status) throw new HttpError(400, 'status must be open, resolved or dismissed.');
        const note = String(b.note || '').trim().slice(0, 500) || null;
        const [rows] = await pool.query('SELECT reported_uuid FROM lux_reports WHERE id = ?', [id]);
        if (!rows[0]) throw new HttpError(404, 'Not found.');
        await pool.query('UPDATE lux_reports SET status = ?, note = ?, handled_by = ?, handled_at = ? WHERE id = ?',
            [status, note, status === 'open' ? null : admin.username || String(admin.id), status === 'open' ? 0 : now(), id]);
        const p = await player(rows[0].reported_uuid);
        await audit(admin, `lux_report.${status}`, 'lux_player', p ? p.name : rows[0].reported_uuid, note);
        res.json({ success: true });
    }));

    /** A picture from a reported chat (admins only; the report keeps the ids). */
    router.get('/admin/friend-reports/:id/image/:image', wrap(async (req, res) => {
        requireAdmin(req);
        const id = String(req.params.image || '').toLowerCase();
        if (!IMAGE_ID_RE.test(id)) throw new HttpError(404, 'Not found.');
        const [rows] = await pool.query('SELECT messages FROM lux_reports WHERE id = ?', [Number(req.params.id)]);
        const snap = rows[0] ? parseJson(rows[0].messages, []) : [];
        if (!snap.some((m) => Array.isArray(m.images) && m.images.includes(id))) throw new HttpError(404, 'Not found.');
        let file;
        try {
            file = await getStorage().get(imageKey(id, 'thumb'));
        } catch {
            throw new HttpError(404, 'Picture no longer exists.');
        }
        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        res.setHeader('Cache-Control', 'private, max-age=3600');
        file.stream.on('error', () => res.destroy());
        file.stream.pipe(res);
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

    /** Voice messages never sent (2 h) or older than their messages go away, files first. */
    async function cleanVoice(t) {
        const [rows] = await pool.query(
            'SELECT id FROM lux_chat_voice WHERE (message_id IS NULL AND created_at < ?) OR created_at < ? LIMIT 500',
            [t - UNSENT_IMAGE_MS, t - KEEP_MESSAGES_MS - 86400000]
        );
        if (!rows.length) return 0;
        const ids = rows.map((r) => r.id);
        await getStorage().remove(ids.map((id) => voiceKey(id))).catch(() => {});
        await pool.query(`DELETE FROM lux_chat_voice WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
        return ids.length;
    }

    const cleanup = setInterval(async () => {
        const t = now();
        for (const [k, v] of presence) if (v.at < t - 10 * 60 * 1000) presence.delete(k);
        for (const [k, v] of launcherSeen) if (v < t - 10 * 60 * 1000) launcherSeen.delete(k);
        for (const [k, v] of banCache) if (v.until < t) banCache.delete(k);
        for (const [k, v] of counted) if (v.at < t - ONLINE_MS) counted.delete(k);
        try {
            await pool.query('DELETE FROM lux_messages WHERE created_at < ?', [t - KEEP_MESSAGES_MS]);
            await pool.query('DELETE FROM lux_message_reactions WHERE message_id NOT IN (SELECT id FROM lux_messages)');
        } catch {
            // next round
        }
        await cleanImages(t).catch(() => {});
        await cleanVoice(t).catch(() => {});
        for (const [k, v] of typing) if (t - v > TYPING_MS) typing.delete(k);
        try {
            await pool.query('DELETE FROM lux_message_deletes WHERE created_at < ?', [t - 7 * 86400000]);
        } catch {
            // next round
        }
    }, 10 * 60 * 1000);
    cleanup.unref();

    return {
        /** For the admin player panel. */
        async socialBan(uuid) {
            return banOf(uuid);
        },
        /** Players with the game open right now (for the online number in the admin panel). */
        onlineClients() {
            const t = now() - ONLINE_MS;
            return [...counted].filter(([, v]) => v.at >= t).map(([uuid, v]) => ({ uuid, name: v.name, version: v.version, mod: v.mod, since: v.since }));
        },
        cleanImages,
        cleanVoice,
    };
}

module.exports = {
    createFriendTables, attachFriends, sniffImage, reencodeImage, checkVoice,
    MAX_FRIENDS, MAX_IMAGES_PER_MESSAGE, MAX_INCOMING, VOICE_MAX_MS,
};
