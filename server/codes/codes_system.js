const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const BASE_DATA_DIR = process.env.DATA_DIR
    ? path.resolve(process.env.DATA_DIR)
    : path.join(__dirname, '..', '..', 'data');
const CODES_DIR = path.join(BASE_DATA_DIR, 'codes');
if (!fs.existsSync(CODES_DIR)) {
    console.log(`[CodesSystem] Creating codes directory: ${CODES_DIR}`);
    fs.mkdirSync(CODES_DIR, { recursive: true });
}
function cleanupOldCodes(pool) {
    console.log('[CodesSystem] Running cleanup for old codes...');
    const now = Date.now();
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    const FIVE_DAYS_MS = 5 * 24 * 60 * 60 * 1000;

    fs.readdir(CODES_DIR, async (err, files) => {
        if (err) {
            console.error('[CodesSystem] Failed to read codes directory for cleanup:', err);
            return;
        }

        for (const file of files) {
            if (!file.endsWith('.json')) continue;

            const filePath = path.join(CODES_DIR, file);
            try {
                const stats = fs.statSync(filePath);
                const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));

                // Guests (Website) = 5 days, Accounts (Launcher) = 7 days.
                // Admins can override that per code (fixed date or never, see parseExpiry).
                const expiry = data.owner_uuid ? SEVEN_DAYS_MS : FIVE_DAYS_MS;
                const expired = data.expiryMode === 'never'
                    ? false
                    : data.expiryMode === 'custom'
                        ? Number(data.expires) > 0 && now > Number(data.expires)
                        : now - stats.mtimeMs > expiry;

                if (expired) {
                    fs.unlinkSync(filePath);
                    if (pool) {
                        try {
                            await pool.query('DELETE FROM modpack_codes WHERE code = ?', [file.replace('.json', '')]);
                            await codeFiles.releaseCode(file.replace('.json', ''), pool);
                        } catch (dbErr) {
                            console.error(`[CodesSystem] DB cleanup error for ${file}:`, dbErr);
                        }
                    }
                    console.log(`[CodesSystem] Deleted expired code: ${file}`);
                }
            } catch (e) {
                console.error(`[CodesSystem] Cleanup error for ${file}:`, e);
            }
        }

        if (pool) {
            try {
                await releaseOrphanedCodeFiles(pool);
                const rescans = await scanQueue.enqueueRescans();
                if (rescans > 0) console.log(`[CodesSystem] Queued ${rescans} stored file(s) for a new virus check.`);
                await scanQueue.pruneHistory();
                const pruned = await codeFiles.pruneStaleUploads(pool);
                if (pruned.removed > 0) console.log(`[CodesSystem] Removed ${pruned.removed} unused uploaded file(s).`);
            } catch (e) {
                console.error('[CodesSystem] Cleanup of uploaded files failed:', e.message);
            }
        }
    });
}

// Dateien, deren Code-Datei es nicht mehr gibt (z.B. von Hand geloescht), freigeben.
async function releaseOrphanedCodeFiles(pool) {
    const [rows] = await pool.query('SELECT DISTINCT code FROM modpack_code_files');
    for (const row of rows) {
        if (!fs.existsSync(path.join(CODES_DIR, `${row.code}.json`))) {
            await codeFiles.releaseCode(row.code, pool);
        }
    }
}

function generateCode() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let code;
    do {
        code = '';
        for (let i = 0; i < 8; i++) {
            code += chars.charAt(Math.floor(Math.random() * chars.length));
        }
    } while (fs.existsSync(path.join(CODES_DIR, `${code}.json`)));
    return code;
}

// Modpack icons arrive as arbitrary user-submitted bytes (base64 data URIs) and get
// redistributed to whoever imports the code, so they can't be trusted as-is — a
// crafted "image" could smuggle a polyglot payload. Decoding and re-encoding through
// sharp/libvips only ever serializes genuine pixel data it understood, which drops any
// non-image bytes appended or hidden in the original file, and rejects anything that
// isn't a real image outright. Any failure here just means "no icon", not a failed export.
const ICON_MAX_INPUT_BYTES = 6 * 1024 * 1024;
const ICON_MAX_OUTPUT_BYTES = 1 * 1024 * 1024;
const ICON_MAX_DIMENSION = 256;

async function sanitizeIcon(iconValue) {
    if (!iconValue || typeof iconValue !== 'string') return null;
    const match = /^data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=]+)$/.exec(iconValue.trim());
    if (!match) return null;

    const base64Payload = match[1];
    // Rough pre-check on the encoded string length before paying for a full decode.
    if (base64Payload.length > ICON_MAX_INPUT_BYTES * 1.4) return null;

    try {
        const inputBuffer = Buffer.from(base64Payload, 'base64');
        if (inputBuffer.length === 0 || inputBuffer.length > ICON_MAX_INPUT_BYTES) return null;

        const outputBuffer = await sharp(inputBuffer, { limitInputPixels: 50_000_000, failOn: 'error' })
            .rotate()
            .resize(ICON_MAX_DIMENSION, ICON_MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true })
            .png({ compressionLevel: 8 })
            .toBuffer();

        if (outputBuffer.length === 0 || outputBuffer.length > ICON_MAX_OUTPUT_BYTES) return null;

        return `data:image/png;base64,${outputBuffer.toString('base64')}`;
    } catch (e) {
        console.warn('[CodesSystem] Rejected modpack icon (not a valid image):', e.message);
        return null;
    }
}

// Codes are generated from [A-Za-z0-9]{8}. Anything else never names a real code and
// must not reach path.join (a decoded "../" in the URL would otherwise leave CODES_DIR).
const CODE_PATTERN = /^[A-Za-z0-9]{8}$/;

function isValidCode(code) {
    return typeof code === 'string' && CODE_PATTERN.test(code);
}

function codeFilePath(code) {
    return path.join(CODES_DIR, `${code}.json`);
}

// A code with an admin-set expiry date is gone the moment that date passes, not only
// once the hourly cleanup has run.
function isExpired(data) {
    return Boolean(data && data.expiryMode === 'custom' && Number(data.expires) > 0 && Date.now() > Number(data.expires));
}

function readCodeFile(code) {
    if (!isValidCode(code)) return null;
    const filePath = codeFilePath(code);
    if (!fs.existsSync(filePath)) return null;
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return isExpired(data) ? null : data;
}

function writeCodeFile(code, data) {
    const filePath = codeFilePath(code);
    const temp = `${filePath}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2));
    fs.renameSync(temp, filePath);
}

const MAX_EXPIRY_DAYS = 365;
const DAY_MS = 24 * 60 * 60 * 1000;

// Only admins may pick how long a code lives: a number of days (1-365) or 'never'.
// Returns null for "not given", { error } for an invalid value.
function parseExpiry(value) {
    if (value === undefined || value === null || value === '') return null;
    if (value === 'never') return { expiryMode: 'never', expires: null };
    const days = Number(value);
    if (!Number.isInteger(days) || days < 1 || days > MAX_EXPIRY_DAYS) {
        return { error: `Expiry must be 'never' or a whole number of days between 1 and ${MAX_EXPIRY_DAYS}.` };
    }
    return { expiryMode: 'custom', expires: Date.now() + days * DAY_MS };
}

function contentFromBody(body) {
    const list = (value) => (Array.isArray(value) ? value : []);
    return {
        mods: list(body.mods),
        resourcePacks: list(body.resourcePacks),
        shaders: list(body.shaders)
    };
}

function liveInfo(data) {
    return {
        live: Boolean(data.live),
        revision: Number(data.revision) || 1,
        updated: data.updated || data.created || null,
        expiryMode: data.expiryMode || 'default'
    };
}

// What a launcher that installed a live code needs to bring itself up to date.
// No owner data, no options.txt (players keep their own settings after the first import).
function buildLivePayload(data) {
    return {
        code: data.code,
        name: data.name || 'Exported Modpack',
        version: data.version || null,
        loader: data.loader || null,
        mods: Array.isArray(data.mods) ? data.mods : [],
        resourcePacks: Array.isArray(data.resourcePacks) ? data.resourcePacks : [],
        shaders: Array.isArray(data.shaders) ? data.shaders : [],
        uploads: publicUploads(data),
        ...liveInfo(data)
    };
}

// Eigene Dateien, die der Ersteller in seinen Cloud-Speicher geladen hat (siehe codeFiles.js).
// Geladen werden sie ueber /api/modpack/:code/files/:sha256.
function publicUploads(data) {
    return (Array.isArray(data.uploads) ? data.uploads : []).map((file) => ({
        sha256: file.sha256,
        size: Number(file.size) || 0,
        fileName: file.fileName,
        kind: file.kind,
        title: file.title || file.fileName
    }));
}

function previewContentItem(item) {
    if (typeof item === 'string') {
        return { projectId: item, versionId: null, title: item, icon: null, fileName: item };
    }
    const source = item || {};
    return {
        projectId: typeof source.projectId === 'string' ? source.projectId : null,
        versionId: typeof source.versionId === 'string' ? source.versionId : null,
        title: String(source.title || source.fileName || source.projectId || 'Unknown'),
        icon: typeof source.icon === 'string' && /^https:\/\//.test(source.icon) ? source.icon : null,
        fileName: typeof source.fileName === 'string' ? source.fileName : null
    };
}

// Public, read-only view of a code for the website preview page (/code/:code).
// Leaves out who created it and the raw options.txt -- only whether settings are included.
function buildCodePreview(data) {
    return {
        code: data.code,
        name: data.name || 'Exported Modpack',
        version: data.version || null,
        loader: data.loader || null,
        icon: data.icon || null,
        created: data.created || null,
        expires: data.expires || null,
        uses: data.uses || 0,
        live: Boolean(data.live),
        revision: Number(data.revision) || 1,
        updated: data.updated || data.created || null,
        hasSettings: Boolean(data.keybinds),
        mods: (Array.isArray(data.mods) ? data.mods : []).map(previewContentItem),
        resourcePacks: (Array.isArray(data.resourcePacks) ? data.resourcePacks : []).map(previewContentItem),
        shaders: (Array.isArray(data.shaders) ? data.shaders : []).map(previewContentItem),
        uploads: publicUploads(data).map(({ fileName, kind, title, size }) => ({ fileName, kind, title, size }))
    };
}

function readCodePreview(code) {
    try {
        const data = readCodeFile(code);
        return data ? buildCodePreview(data) : null;
    } catch (e) {
        return null;
    }
}

const createAdminAuth = require('../middleware/adminAuth');
const { ensureDeviceAuth, ensureCloudUser } = require('../middleware/deviceAuth');
const codeFiles = require('./codeFiles');
const scanQueue = require('./scanQueue');

// Who is calling: the launcher sends its Lux account token (Bearer), the website has its
// session. Both are optional -- without them a code is created exactly as before.
function optionalCodeUser(req, res, next) {
    const header = req.headers.authorization || '';
    if (header.startsWith('Bearer ')) {
        return ensureDeviceAuth(req, res, next);
    }
    if (typeof req.isAuthenticated === 'function' && req.isAuthenticated() && req.user && !req.user.banned) {
        req.cloudUser = req.user;
        req.cloudUserId = req.user.id;
    }
    return next();
}

function isCodeAdmin(req) {
    return Boolean(req.cloudUser && req.cloudUser.role === 'admin');
}

// ---- Who owns an anonymous code ----
// A Minecraft UUID is public (anyone can look it up by name), and so is the
// X-Forwarded-For header a client sends, so neither proves anything. Ownership of a
// code without a Lux account is shown with one of:
//   - the owner token handed out once when the code was created, or
//   - a Lux player token (X-Lux-Player-Token) from /api/lux/auth, which Mojang confirmed.
const crypto = require('crypto');
const sha256Hex = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const normUuid = (value) => String(value || '').replace(/-/g, '').toLowerCase();

function newOwnerToken() {
    return crypto.randomBytes(24).toString('hex');
}

function ownerTokenMatches(data, token) {
    if (!data || typeof data.owner_token_hash !== 'string' || typeof token !== 'string' || !/^[0-9a-f]{48}$/.test(token)) return false;
    const a = Buffer.from(sha256Hex(token), 'hex');
    const b = Buffer.from(data.owner_token_hash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// The Minecraft UUID behind a Lux player token, or null.
async function verifiedPlayerUuid(req, pool) {
    const token = String(req.get('x-lux-player-token') || '').trim();
    if (!pool || !/^[0-9a-f]{64}$/.test(token)) return null;
    try {
        const [rows] = await pool.query('SELECT uuid FROM lux_tokens WHERE token_hash = ? AND expires > ?', [sha256Hex(token), Date.now()]);
        return rows[0] ? normUuid(rows[0].uuid) : null;
    } catch (err) {
        return null;
    }
}

// What anyone holding the code may see: no owner IP, UUID, account id or token hash.
function publicCodeData(data) {
    const { owner_ip, owner_uuid, owner_user_id, owner_token_hash, ...rest } = data || {};
    return rest;
}

function requireCodeAdmin(req, res, next) {
    if (!req.cloudUser) {
        return res.status(401).json({ success: false, error: 'Sign in with your Lux account first.' });
    }
    if (!isCodeAdmin(req)) {
        return res.status(403).json({ success: false, error: 'Only admins can manage live codes.' });
    }
    return next();
}

module.exports = function (app, ADMIN_PASSWORD, pool) {
    // Same rules as the rest of the admin surface: never from the query string,
    // constant-time compare, and a rate limit on the guessable path.
    const adminAuth = createAdminAuth(ADMIN_PASSWORD);

    console.log('[CodesSystem] Initializing routes...');

    setInterval(() => cleanupOldCodes(pool), 60 * 60 * 1000);
    cleanupOldCodes(pool);

    // Virenpruefung: Warteschlange starten (holt auch Auftraege nach, die beim letzten
    // Absturz liefen).
    scanQueue.usePool(pool);
    if (pool && process.env.LUX_SCAN_WORKER !== 'off') {
        scanQueue.start(pool).catch((err) => console.error('[CodesSystem] Scan queue did not start:', err.message));
    }

    // Kleiner Cooldown, damit niemand im Sekundentakt Codes erzeugt. Gilt pro Konto,
    // Minecraft-UUID (Gaeste: IP); Admins sind ausgenommen.
    const cooldownMs = () => {
        const value = Number(process.env.LUX_CODE_COOLDOWN_SECONDS);
        return (Number.isFinite(value) && value >= 0 ? value : 30) * 1000;
    };
    const lastCreated = new Map();
    function cooldownLeft(keys) {
        const now = Date.now();
        const COOLDOWN_MS = cooldownMs();
        let left = 0;
        for (const key of keys) {
            const at = lastCreated.get(key);
            if (at && now - at < COOLDOWN_MS) left = Math.max(left, COOLDOWN_MS - (now - at));
        }
        return left;
    }
    function rememberCreated(keys) {
        const now = Date.now();
        const COOLDOWN_MS = cooldownMs();
        for (const key of keys) lastCreated.set(key, now);
        if (lastCreated.size > 5000) {
            for (const [key, at] of lastCreated) {
                if (now - at >= COOLDOWN_MS) lastCreated.delete(key);
            }
        }
    }

    // Ob ein Code gerade benutzt werden darf: alle eigenen Dateien muessen auf dem Server
    // auf Viren geprueft und sauber sein. Sonst gibt es eine verstaendliche Meldung.
    async function codeGate(code) {
        if (!pool) return null;
        const state = await codeFiles.codeScanState(code);
        if (state.status === 'clean') return null;
        if (state.status === 'infected') {
            const names = state.infected.map((file) => file.fileName).join(', ');
            return {
                status: 451,
                body: {
                    success: false,
                    reason: 'file_blocked',
                    error: `This code can't be used: our virus check blocked ${state.infected.length === 1 ? 'a file' : 'files'} in it (${names}).`,
                    files: state.infected.map((file) => ({ fileName: file.fileName, reason: file.scan.reason }))
                }
            };
        }
        const waiting = [...state.pending, ...state.failed];
        const scanState = await scanQueue.readState().catch(() => ({ paused: false }));
        const info = await scanQueue.queueInfo(state.pending.map((file) => file.sha256)).catch(() => ({ position: null }));
        let error;
        if (scanState.paused) {
            error = `Some files in this code could not be checked for viruses on our server yet, because the virus check is down for maintenance. The code will work again as soon as the check is back.`;
        } else if (state.failed.length > 0) {
            error = `Some files in this code could not be checked for viruses on our server. The code won't work until the check succeeds. Please try again later.`;
        } else {
            error = `Some files in this code are still being checked for viruses on our server${info.position ? ` (queue position ${info.position})` : ''}. The code will work as soon as the check is done, usually within a few minutes.`;
        }
        return {
            status: 423,
            body: {
                success: false,
                reason: scanState.paused ? 'scan_maintenance' : state.failed.length > 0 ? 'scan_failed' : 'scan_pending',
                error,
                queuePosition: info.position || null,
                files: waiting.map((file) => ({ fileName: file.fileName, status: file.scan.status }))
            }
        };
    }

    async function handleSave(req, res) {
        try {
            const { name, mods, resourcePacks, shaders, instanceVersion, instanceLoader, keybinds, icon } = req.body;
            await ensureCodeSchema();
            const uploadCheck = await codeFiles.validateUploads(req.cloudUser ? req.cloudUser.id : null, req.body.uploads);
            if (uploadCheck.error) {
                return res.status(uploadCheck.status || 400).json({ success: false, error: uploadCheck.error });
            }
            const wantsLive = req.body.live === true;
            const expiry = parseExpiry(req.body.expiry);
            if ((wantsLive || expiry) && !isCodeAdmin(req)) {
                return res.status(403).json({ success: false, error: 'Only admins can create live codes or change how long a code lasts.' });
            }
            if (expiry && expiry.error) {
                return res.status(400).json({ success: false, error: expiry.error });
            }
            // req.ip honours 'trust proxy'; the raw X-Forwarded-For header is whatever the client wrote.
            const ip = req.ip || req.socket.remoteAddress;
            // A claimed Minecraft UUID only counts when Mojang confirmed it (Lux player token).
            const playerUuid = await verifiedPlayerUuid(req, pool);
            const ownerUuid = playerUuid && normUuid(req.body.ownerUuid) === playerUuid ? playerUuid : null;

            // Mit Konto oder Minecraft-UUID zaehlt die Person, sonst die IP (Gaeste).
            const cooldownKeys = [
                req.cloudUser ? `user:${req.cloudUser.id}` : null,
                ownerUuid ? `uuid:${ownerUuid}` : null
            ].filter(Boolean);
            if (cooldownKeys.length === 0 && ip) cooldownKeys.push(`ip:${ip}`);
            if (!isCodeAdmin(req) && cooldownMs() > 0) {
                const left = cooldownLeft(cooldownKeys);
                if (left > 0) {
                    const seconds = Math.ceil(left / 1000);
                    res.setHeader('Retry-After', String(seconds));
                    return res.status(429).json({
                        success: false,
                        reason: 'cooldown',
                        retryAfter: seconds,
                        error: `You just created a code. Please wait ${seconds} second${seconds === 1 ? '' : 's'} before creating the next one.`
                    });
                }
            }

            // Check Rate Limiting
            if (pool) {
                if (ownerUuid) {
                    // Launcher: Max 10
                    const [rows] = await pool.query('SELECT COUNT(*) as count FROM modpack_codes WHERE owner_uuid = ?', [ownerUuid]);
                    if (rows[0].count >= 10) {
                        return res.status(429).json({ success: false, error: 'Maximum limit reached (10 codes per account). Delete old codes to create new ones.' });
                    }
                } else {
                    // Website Guest: Max 5
                    const [rows] = await pool.query('SELECT COUNT(*) as count FROM modpack_codes WHERE owner_ip = ?', [ip]);
                    if (rows[0].count >= 5) {
                        return res.status(429).json({ success: false, error: 'Maximum limit reached (5 codes per IP). Codes expire after 5 days.' });
                    }
                }
            }

            const code = generateCode();
            const ownerToken = newOwnerToken();
            const expiryDays = ownerUuid ? 7 : 5;
            const safeIcon = await sanitizeIcon(icon);

            const now = Date.now();
            const data = {
                code,
                name: name || 'Exported Modpack',
                version: instanceVersion,
                loader: instanceLoader,
                mods: mods || [],
                resourcePacks: resourcePacks || [],
                shaders: shaders || [],
                keybinds: keybinds || null,
                icon: safeIcon,
                uploads: uploadCheck.files,
                created: now,
                updated: now,
                expires: expiry ? expiry.expires : now + (expiryDays * DAY_MS),
                expiryMode: expiry ? expiry.expiryMode : 'default',
                live: wantsLive,
                revision: 1,
                uses: 0,
                owner_uuid: ownerUuid || null,
                owner_user_id: req.cloudUser ? req.cloudUser.id : null,
                owner_ip: ip,
                owner_token_hash: sha256Hex(ownerToken)
            };

            writeCodeFile(code, data);

            if (pool) {
                try {
                    await pool.query(
                        'INSERT INTO modpack_codes (code, owner_uuid, owner_ip, owner_user_id) VALUES (?, ?, ?, ?)',
                        [code, ownerUuid || null, ip, data.owner_user_id]
                    );
                } catch (insertErr) {
                    // Spalte fehlt noch (Schema nicht aktualisiert): Code trotzdem anlegen.
                    if (!/owner_user_id/.test(String(insertErr && insertErr.message))) throw insertErr;
                    await pool.query('INSERT INTO modpack_codes (code, owner_uuid, owner_ip) VALUES (?, ?, ?)', [code, ownerUuid || null, ip]);
                }
                if (uploadCheck.files.length > 0) {
                    await codeFiles.attachToCode(code, data.owner_user_id, uploadCheck.files, pool);
                }
            }

            rememberCreated(cooldownKeys);
            let scan = null;
            if (pool && uploadCheck.files.length > 0) {
                const state = await codeFiles.codeScanState(code);
                scan = { status: state.status, pending: state.pending.length + state.failed.length };
            }
            console.log(`[CodesSystem] Saved modpack ${code} (${name}) for ${ownerUuid || ip}${wantsLive ? ' [live]' : ''}`);
            res.json({ success: true, code, ownerToken, ...liveInfo(data), expires: data.expires, uploads: uploadCheck.files.length, scan });
        } catch (error) {
            console.error('[CodesSystem] Save error:', error);
            res.status(500).json({ success: false, error: 'Failed to save code' });
        }
    }

    // ---- Eigene Dateien (Mods, die Modrinth und CurseForge nicht kennen) ----

    let schemaReady = null;
    function ensureCodeSchema() {
        if (!pool) return Promise.resolve();
        if (!schemaReady) {
            schemaReady = pool.query('ALTER TABLE modpack_codes ADD COLUMN IF NOT EXISTS owner_user_id INTEGER')
                .catch((err) => {
                    schemaReady = null;
                    console.error('[CodesSystem] Could not add owner_user_id:', err.message);
                });
        }
        return schemaReady;
    }
    ensureCodeSchema();

    function sendCodeFileError(res, err, fallback) {
        if (err instanceof codeFiles.CodeFileError) {
            return res.status(err.status).json({ success: false, error: err.code, message: err.message, details: err.details });
        }
        console.error(`[CodesSystem] ${fallback}:`, err);
        return res.status(500).json({ success: false, error: 'server_error', message: fallback });
    }

    // Vor dem Export: passt das noch in den Speicher, und was muss hochgeladen werden?
    app.post('/api/modpack/files/check', ensureCloudUser, async (req, res) => {
        try {
            const files = Array.isArray(req.body && req.body.files) ? req.body.files : null;
            if (!files) return res.status(400).json({ success: false, error: 'invalid_request', message: 'files must be an array' });
            if (files.length > codeFiles.MAX_FILES_PER_CODE) {
                return res.status(400).json({ success: false, error: 'too_many_files', message: `A code can carry at most ${codeFiles.MAX_FILES_PER_CODE} own files.` });
            }
            const result = await codeFiles.checkFiles(req.cloudUserId, files);
            if (result.error) {
                return res.status(400).json({ success: false, error: result.tooLarge ? 'file_too_large' : 'invalid_request', message: result.error });
            }
            return res.json({
                success: true,
                fits: result.fits,
                neededBytes: result.neededBytes,
                missing: result.missing,
                maxFileBytes: codeFiles.MAX_CODE_FILE_BYTES,
                quota: result.usage
            });
        } catch (err) {
            return sendCodeFileError(res, err, 'Could not check the files');
        }
    });

    app.put('/api/modpack/files/:sha256', ensureCloudUser, async (req, res) => {
        try {
            const result = await codeFiles.receiveUpload(req, req.cloudUserId, String(req.params.sha256 || '').toLowerCase());
            return res.status(result.existing ? 200 : 201).json({ success: true, ...result });
        } catch (err) {
            return sendCodeFileError(res, err, 'Upload failed');
        }
    });

    // Fuer das Dashboard (Launcher und Website): eigene Codes, ihre Dateien, Speicher.
    app.get('/api/modpack/my-uploads', ensureCloudUser, async (req, res) => {
        try {
            await ensureCodeSchema();
            const [rows] = await pool.query(
                'SELECT code FROM modpack_codes WHERE owner_user_id = ? ORDER BY created_at DESC',
                [req.cloudUserId]
            );
            const codes = [];
            for (const row of rows) {
                let data = null;
                try {
                    data = readCodeFile(row.code);
                } catch (_) {
                    data = null;
                }
                if (!data) continue;
                const files = await codeFiles.filesOfCode(row.code);
                codes.push({
                    code: data.code,
                    name: data.name,
                    version: data.version || null,
                    loader: data.loader || null,
                    created: data.created || null,
                    expires: data.expires || null,
                    uses: data.uses || 0,
                    ...liveInfo(data),
                    files: files.map(({ fileName, kind, size, scan }) => ({ fileName, kind, size, scan: { status: scan.status, reason: scan.reason } })),
                    scanStatus: files.some((f) => f.scan.status === 'infected') ? 'infected'
                        : files.some((f) => f.scan.status === 'error') ? 'error'
                            : files.some((f) => f.scan.status === 'pending') ? 'pending' : 'clean',
                    filesBytes: files.reduce((sum, file) => sum + file.size, 0)
                });
            }
            const usage = await codeFiles.storageUsage(req.cloudUserId);
            const scanState = await scanQueue.readState().catch(() => ({ paused: false }));
            return res.json({ success: true, codes, quota: usage, scanPaused: Boolean(scanState.paused) });
        } catch (err) {
            return sendCodeFileError(res, err, 'Could not load your codes');
        }
    });

    // Code des eigenen Lux-Kontos loeschen; die hochgeladenen Dateien gehen mit.
    app.delete('/api/modpack/my-codes/:code', ensureCloudUser, async (req, res) => {
        try {
            const { code } = req.params;
            const data = isValidCode(code) && fs.existsSync(codeFilePath(code))
                ? JSON.parse(fs.readFileSync(codeFilePath(code), 'utf8'))
                : null;
            if (!data) return res.status(404).json({ success: false, error: 'not_found', message: 'Code not found' });
            if (Number(data.owner_user_id) !== Number(req.cloudUserId) && req.cloudUser.role !== 'admin') {
                return res.status(403).json({ success: false, error: 'forbidden', message: 'This code belongs to another account.' });
            }
            fs.unlinkSync(codeFilePath(code));
            await pool.query('DELETE FROM modpack_codes WHERE code = ?', [code]);
            await codeFiles.releaseCode(code, pool);
            const usage = await codeFiles.storageUsage(req.cloudUserId);
            console.log(`[CodesSystem] Deleted code ${code} by account ${req.cloudUserId}`);
            return res.json({ success: true, quota: usage });
        } catch (err) {
            return sendCodeFileError(res, err, 'Could not delete the code');
        }
    });

    // Download einer eigenen Datei fuer alle, die den Code haben.
    app.get('/api/modpack/:code/files/:sha256', async (req, res) => {
        try {
            const { code } = req.params;
            const hash = String(req.params.sha256 || '').toLowerCase();
            if (!isValidCode(code) || !codeFiles.isHash(hash) || !readCodeFile(code)) {
                return res.status(404).json({ success: false, error: 'Not found' });
            }
            const entry = await codeFiles.codeHasFile(code, hash);
            if (!entry) return res.status(404).json({ success: false, error: 'Not found' });
            if (entry.scan_status === 'infected' || await codeFiles.isBlocked(hash)) {
                return res.status(451).json({ success: false, error: 'blocked', message: 'This file was blocked by the virus check.' });
            }
            if (entry.scan_status !== 'clean') {
                return res.status(423).json({ success: false, error: 'scan_pending', message: 'This file has not been checked for viruses yet.' });
            }

            const stored = await codeFiles.openStoredFile(hash);
            res.setHeader('Content-Type', 'application/octet-stream');
            res.setHeader('Content-Length', String(stored.size));
            res.setHeader('X-Content-SHA256', hash);
            res.setHeader('Content-Disposition', `attachment; filename="${String(entry.file_name).replace(/["\\]/g, '_')}"`);
            res.setHeader('Cache-Control', 'no-store');
            stored.stream.on('error', (err) => {
                console.error('[CodesSystem] File stream failed:', err.message);
                res.destroy(err);
            });
            stored.stream.pipe(res);
        } catch (err) {
            if (err && (err.code === 'ENOENT' || err.name === 'NoSuchKey')) {
                return res.status(404).json({ success: false, error: 'File is no longer stored' });
            }
            return sendCodeFileError(res, err, 'Download failed');
        }
    });

    app.post('/api/codes/save', optionalCodeUser, handleSave);
    app.post('/api/modpack/save', optionalCodeUser, handleSave);

    // Lets the launcher decide whether to show the admin options at all.
    app.get('/api/modpack/admin/status', optionalCodeUser, (req, res) => {
        res.json({ success: true, isAdmin: isCodeAdmin(req) });
    });

    // Replaces what a live code installs. The code itself stays the same, launchers that
    // installed it pick the new revision up on their next start.
    app.put('/api/modpack/:code/content', optionalCodeUser, requireCodeAdmin, async (req, res) => {
        try {
            const { code } = req.params;
            const data = readCodeFile(code);
            if (!data) {
                return res.status(404).json({ success: false, error: 'Code not found' });
            }
            if (!data.live) {
                return res.status(409).json({ success: false, error: 'This code is not a live code.' });
            }

            const body = req.body || {};
            let uploadFiles = null;
            if (Object.prototype.hasOwnProperty.call(body, 'uploads')) {
                await ensureCodeSchema();
                const uploadCheck = await codeFiles.validateUploads(req.cloudUser.id, body.uploads);
                if (uploadCheck.error) {
                    return res.status(uploadCheck.status || 400).json({ success: false, error: uploadCheck.error });
                }
                uploadFiles = uploadCheck.files;
            }
            Object.assign(data, contentFromBody(body));
            if (uploadFiles) data.uploads = uploadFiles;
            if (typeof body.name === 'string' && body.name.trim()) data.name = body.name.trim().slice(0, 100);
            if (body.instanceVersion) data.version = body.instanceVersion;
            if (body.instanceLoader) data.loader = body.instanceLoader;
            if (Object.prototype.hasOwnProperty.call(body, 'keybinds')) data.keybinds = body.keybinds || null;
            if (body.icon) {
                const safeIcon = await sanitizeIcon(body.icon);
                if (safeIcon) data.icon = safeIcon;
            }
            data.revision = (Number(data.revision) || 1) + 1;
            data.updated = Date.now();

            writeCodeFile(code, data);
            if (uploadFiles && pool) {
                await codeFiles.attachToCode(code, req.cloudUser.id, uploadFiles, pool);
            }
            console.log(`[CodesSystem] Live code ${code} updated to revision ${data.revision} by ${req.cloudUser.username || req.cloudUser.id}`);
            res.json({ success: true, code, ...liveInfo(data), expires: data.expires });
        } catch (error) {
            console.error('[CodesSystem] Live update error:', error);
            res.status(500).json({ success: false, error: 'Failed to update code' });
        }
    });

    // Turn live mode on/off and set how long the code lasts ('never' or 1-365 days).
    app.patch('/api/modpack/:code/settings', optionalCodeUser, requireCodeAdmin, (req, res) => {
        try {
            const { code } = req.params;
            const data = readCodeFile(code);
            if (!data) {
                return res.status(404).json({ success: false, error: 'Code not found' });
            }

            const body = req.body || {};
            const expiry = parseExpiry(body.expiry);
            if (expiry && expiry.error) {
                return res.status(400).json({ success: false, error: expiry.error });
            }
            if (expiry) {
                data.expiryMode = expiry.expiryMode;
                data.expires = expiry.expires;
            }
            if (typeof body.live === 'boolean') {
                data.live = body.live;
                data.revision = Number(data.revision) || 1;
            }

            writeCodeFile(code, data);
            res.json({ success: true, code, ...liveInfo(data), expires: data.expires });
        } catch (error) {
            console.error('[CodesSystem] Settings error:', error);
            res.status(500).json({ success: false, error: 'Failed to update code' });
        }
    });

    // Polled by launchers before starting an instance installed from a live code.
    // Does not count as a use.
    app.get('/api/modpack/:code/live', (req, res) => {
        try {
            const { code } = req.params;
            if (!isValidCode(code)) {
                return res.status(400).json({ success: false, error: 'Invalid code format' });
            }
            const data = readCodeFile(code);
            if (!data) {
                return res.status(404).json({ success: false, error: 'Code not found' });
            }
            res.setHeader('Cache-Control', 'no-store');
            res.json({ success: true, data: buildLivePayload(data) });
        } catch (error) {
            console.error('[CodesSystem] Live check error:', error);
            res.status(500).json({ success: false, error: 'Failed to load code' });
        }
    });

    // Codes of a Minecraft player, for launchers without a Lux account. Needs the Lux
    // player token: a UUID alone is public, and listing by IP leaked codes to anyone
    // behind the same address (or anyone who set X-Forwarded-For).
    app.get('/api/modpack/my-codes', async (req, res) => {
        try {
            const playerUuid = await verifiedPlayerUuid(req, pool);
            if (!playerUuid) {
                return res.status(401).json({ success: false, error: 'Sign in with Minecraft again to see your codes.' });
            }
            // Older launchers may have stored the UUID with dashes.
            const dashed = playerUuid.length === 32
                ? `${playerUuid.slice(0, 8)}-${playerUuid.slice(8, 12)}-${playerUuid.slice(12, 16)}-${playerUuid.slice(16, 20)}-${playerUuid.slice(20)}`
                : playerUuid;
            const [rows] = await pool.query(
                'SELECT code FROM modpack_codes WHERE owner_uuid = ? OR owner_uuid = ? OR LOWER(owner_uuid) = ?',
                [playerUuid, dashed, dashed]
            );

            const codes = [];
            for (const row of rows) {
                let content = null;
                try { content = readCodeFile(row.code); } catch (e) { content = null; }
                if (!content) continue;
                codes.push({
                    code: content.code,
                    name: content.name,
                    created: content.created,
                    expires: content.expires,
                    uses: content.uses || 0,
                    hasIcon: !!content.icon,
                    ...liveInfo(content)
                });
            }
            res.json({ success: true, codes });
        } catch (error) {
            console.error('[CodesSystem] List user codes error:', error);
            res.status(500).json({ success: false, error: 'Failed to list codes' });
        }
    });

    // Delete without a Lux account: owner token from creation, or a Mojang-confirmed
    // player token for the code's UUID. Admins (website session) may delete anything.
    app.delete('/api/modpack/delete/:code', optionalCodeUser, async (req, res) => {
        try {
            const { code } = req.params;
            const data = readCodeFile(code);
            if (!data) {
                return res.status(404).json({ success: false, error: 'Code not found' });
            }

            const playerUuid = await verifiedPlayerUuid(req, pool);
            const isOwner = ownerTokenMatches(data, String(req.get('x-code-owner-token') || '').trim())
                || Boolean(playerUuid && data.owner_uuid && normUuid(data.owner_uuid) === playerUuid)
                || Boolean(req.cloudUser && data.owner_user_id && Number(data.owner_user_id) === Number(req.cloudUser.id));
            const isAdmin = (req.isAuthenticated() && req.user.role === 'admin') || isCodeAdmin(req);

            if (isOwner || isAdmin) {
                fs.unlinkSync(codeFilePath(code));
                if (pool) {
                    await pool.query('DELETE FROM modpack_codes WHERE code = ?', [code]);
                    await codeFiles.releaseCode(code, pool);
                }
                console.log(`[CodesSystem] Deleted code ${code} by ${isOwner ? 'owner' : 'admin'}`);
                return res.json({ success: true });
            }

            res.status(403).json({ success: false, error: 'Forbidden: You do not own this code' });
        } catch (error) {
            console.error('[CodesSystem] Delete error:', error);
            res.status(500).json({ success: false, error: 'Failed to delete code' });
        }
    });

    app.get('/api/codes/list', adminAuth.adminOnly, (req, res) => {
        try {
            if (!fs.existsSync(CODES_DIR)) {
                return res.json({ success: true, codes: [] });
            }
            const files = fs.readdirSync(CODES_DIR).filter(f => f.endsWith('.json'));
            const codes = files.map(file => {
                try {
                    const content = JSON.parse(fs.readFileSync(path.join(CODES_DIR, file), 'utf8'));
                    return {
                        code: content.code || file.replace('.json', ''),
                        name: content.name,
                        version: content.version,
                        loader: content.loader,
                        uses: content.uses || 0,
                        created: content.created,
                        expires: content.expires,
                        owner_uuid: content.owner_uuid,
                        owner_ip: content.owner_ip,
                        hasIcon: !!content.icon,
                        contentCount: ['mods', 'resourcePacks', 'shaders'].reduce((sum, key) => sum + (Array.isArray(content[key]) ? content[key].length : 0), 0),
                        uploadCount: Array.isArray(content.uploads) ? content.uploads.length : 0,
                        ...liveInfo(content)
                    };
                } catch (e) {
                    return null;
                }
            }).filter(Boolean);

            res.json({ success: true, codes });
        } catch (error) {
            console.error('[CodesSystem] List error:', error);
            res.status(500).json({ success: false, error: error.message });
        }
    });

    // Read-only preview for the website: does not count as a use.
    app.get('/api/modpack/:code/preview', (req, res) => {
        try {
            const { code } = req.params;
            if (!isValidCode(code)) {
                return res.status(400).json({ success: false, error: 'Invalid code format' });
            }
            const preview = readCodePreview(code);
            if (!preview) {
                return res.status(404).json({ success: false, error: 'Code not found' });
            }
            res.setHeader('Cache-Control', 'no-store');
            res.json({ success: true, data: preview });
        } catch (error) {
            console.error('[CodesSystem] Preview error:', error);
            res.status(500).json({ success: false, error: 'Failed to load code' });
        }
    });

    async function handleGetCode(req, res) {
        try {
            const { code } = req.params;
            if (!isValidCode(code)) {
                return res.status(404).json({ success: false, error: 'Code not found' });
            }
            const data = readCodeFile(code);

            if (data && Array.isArray(data.uploads) && data.uploads.length > 0) {
                const gate = await codeGate(code);
                if (gate) {
                    res.setHeader('Cache-Control', 'no-store');
                    return res.status(gate.status).json(gate.body);
                }
            }

            if (data) {
                data.uses = (data.uses || 0) + 1;
                writeCodeFile(code, data);

                res.json({ success: true, data: { ...publicCodeData(data), ...liveInfo(data) } });
            } else {
                res.status(404).json({ success: false, error: 'Code not found' });
            }
        } catch (error) {
            res.status(500).json({ success: false, error: 'Failed to load code' });
        }
    }
    app.get('/api/codes/:code', handleGetCode);
    app.get('/api/modpack/:code', handleGetCode);

    // ---- Admin: Virenpruefung (Warteschlange, ClamAV, Wartung) ----

    const adminName = (req) => (req.user && (req.user.username || req.user.email)) || 'admin';
    async function logAdmin(req, action, target, details = null) {
        if (!pool) return;
        try {
            await pool.query(
                'INSERT INTO admin_audit_log (admin_user_id, admin_label, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?, ?)',
                [req.user.id, req.user.username, action, 'code', String(target).slice(0, 50), details]
            );
        } catch (err) {
            console.error('[CodesSystem] Audit log failed:', err.message);
        }
    }
    const scanAdmin = [adminAuth.adminOnly];
    const scanRoute = (handler) => async (req, res) => {
        try {
            if (!pool) return res.status(503).json({ success: false, error: 'No database' });
            await handler(req, res);
        } catch (err) {
            console.error('[CodesSystem] Scan admin error:', err);
            res.status(500).json({ success: false, error: err.message });
        }
    };

    app.get('/api/admin/code-scans', ...scanAdmin, scanRoute(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.json({ success: true, data: await scanQueue.overview() });
    }));

    app.post('/api/admin/code-scans/pause', ...scanAdmin, scanRoute(async (req, res) => {
        const paused = Boolean(req.body && req.body.paused);
        const reason = req.body && typeof req.body.reason === 'string' ? req.body.reason : null;
        const state = await scanQueue.setPaused(paused, { reason, by: adminName(req) });
        res.json({ success: true, state });
    }));

    app.post('/api/admin/code-scans/jobs/:id/retry', ...scanAdmin, scanRoute(async (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, error: 'Invalid job' });
        const jobId = await scanQueue.retryJob(id, adminName(req));
        if (!jobId) return res.status(404).json({ success: false, error: 'Job not found' });
        res.json({ success: true, jobId });
    }));

    app.post('/api/admin/code-scans/jobs/:id/cancel', ...scanAdmin, scanRoute(async (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, error: 'Invalid job' });
        const ok = await scanQueue.cancelJob(id);
        if (!ok) return res.status(409).json({ success: false, error: 'Only waiting jobs can be cancelled.' });
        res.json({ success: true });
    }));

    app.post('/api/admin/code-scans/files/:sha256/rescan', ...scanAdmin, scanRoute(async (req, res) => {
        const hash = String(req.params.sha256 || '').toLowerCase();
        if (!codeFiles.isHash(hash)) return res.status(400).json({ success: false, error: 'Invalid file hash' });
        const jobId = await scanQueue.rescanFile(hash, adminName(req));
        if (!jobId) return res.status(404).json({ success: false, error: 'File not found' });
        res.json({ success: true, jobId });
    }));

    app.post('/api/admin/code-scans/files/:sha256/verdict', ...scanAdmin, scanRoute(async (req, res) => {
        const hash = String(req.params.sha256 || '').toLowerCase();
        const status = req.body && req.body.status;
        if (!codeFiles.isHash(hash) || !['clean', 'infected'].includes(status)) {
            return res.status(400).json({ success: false, error: 'Send status clean or infected' });
        }
        const ok = await scanQueue.setVerdict(hash, status, adminName(req));
        if (ok) await logAdmin(req, `scan.verdict.${status}`, hash.slice(0, 16), hash);
        if (!ok) return res.status(404).json({ success: false, error: 'File not found' });
        res.json({ success: true });
    }));

    app.post('/api/admin/code-scans/engine', ...scanAdmin, scanRoute(async (req, res) => {
        const action = req.body && req.body.action;
        if (!['start', 'stop', 'update'].includes(action)) {
            return res.status(400).json({ success: false, error: 'action must be start, stop or update' });
        }
        try {
            const engine = await scanQueue.engineAction(action);
            res.json({ success: true, engine });
        } catch (err) {
            res.status(502).json({ success: false, error: err.message });
        }
    }));

    // Admin: in einen Code hineinschauen -- Mods, Packs, Shader und eigene Dateien samt Virenpruefung.
    app.get('/api/codes/:code/details', adminAuth.adminOnly, async (req, res) => {
        try {
            const { code } = req.params;
            if (!isValidCode(code) || !fs.existsSync(codeFilePath(code))) {
                return res.status(404).json({ success: false, error: 'Code not found' });
            }
            const data = JSON.parse(fs.readFileSync(codeFilePath(code), 'utf8'));
            const files = pool ? await codeFiles.filesOfCode(code) : [];
            let owner = null;
            if (pool && data.owner_user_id) {
                const [rows] = await pool.query('SELECT id, username, email FROM users WHERE id = ?', [data.owner_user_id]);
                if (rows[0]) owner = { id: rows[0].id, username: rows[0].username, email: rows[0].email || null };
            }
            const item = (entry) => {
                const value = previewContentItem(entry);
                const source = value.projectId && value.projectId.startsWith('curseforge:') ? 'curseforge' : value.projectId ? 'modrinth' : 'unknown';
                return { ...value, source };
            };
            res.setHeader('Cache-Control', 'no-store');
            res.json({
                success: true,
                data: {
                    code: data.code,
                    name: data.name || 'Exported Modpack',
                    version: data.version || null,
                    loader: data.loader || null,
                    created: data.created || null,
                    expires: data.expires || null,
                    uses: data.uses || 0,
                    ...liveInfo(data),
                    hasSettings: Boolean(data.keybinds),
                    owner,
                    ownerUuid: data.owner_uuid || null,
                    ownerIp: data.owner_ip || null,
                    mods: (Array.isArray(data.mods) ? data.mods : []).map(item),
                    resourcePacks: (Array.isArray(data.resourcePacks) ? data.resourcePacks : []).map(item),
                    shaders: (Array.isArray(data.shaders) ? data.shaders : []).map(item),
                    uploads: files.map((file) => ({
                        sha256: file.sha256,
                        fileName: file.fileName,
                        kind: file.kind,
                        size: file.size,
                        scan: file.scan,
                        downloadUrl: `/api/modpack/${code}/files/${file.sha256}`
                    }))
                }
            });
        } catch (error) {
            console.error('[CodesSystem] Admin details error:', error);
            res.status(500).json({ success: false, error: 'Failed to load code' });
        }
    });

    app.delete('/api/codes/:code', adminAuth.adminOnly, (req, res) => {
        try {
            const { code } = req.params;
            if (!isValidCode(code)) {
                return res.status(404).json({ success: false, error: 'Code not found' });
            }
            const filePath = path.join(CODES_DIR, `${code}.json`);

            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
                if (pool) {
                    pool.query('DELETE FROM modpack_codes WHERE code = ?', [code]).catch(e => console.error(e));
                    codeFiles.releaseCode(code, pool).catch(e => console.error(e));
                }
                logAdmin(req, 'code.delete', code);
                res.json({ success: true });
            } else {
                res.status(404).json({ success: false, error: 'Code not found' });
            }
        } catch (error) {
            res.status(500).json({ success: false, error: error.message });
        }
    });
};

module.exports.readCodePreview = readCodePreview;
module.exports.isValidCode = isValidCode;
