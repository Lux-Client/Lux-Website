const express = require('express');
const crypto = require('crypto');
const { Readable } = require('stream');
const zlib = require('zlib');
const pool = require('../database/database');
const { cloudError, ensureCloudSettingsRow, ensureDeviceAuth } = require('../middleware/deviceAuth');
const { INSTANCE_UUID_RE, SHA256_RE, MAX_BLOB_BYTES } = require('../cloud/cloudConfig');
const { getStorage, blobKey } = require('../storage');
const { validateManifest, MAX_ENTRIES } = require('./manifestSchema');
const {
    INSTANCE_COLUMNS,
    decorate,
    ownedInstance,
    readQuota,
    recalcUsedBytes,
    serializeInstance
} = require('../cloud/cloudInstances');
const {
    addRefs,
    claimUpload,
    getBlob,
    hasFreshClaim,
    isReferencedByUser,
    registerBlob
} = require('../cloud/cloudBlobs');
const {
    accessibleInstance,
    blobsOfEntries,
    filterManifestForMember,
    hasMembers,
    mergeMemberManifest,
    permissionViolations,
    recordAuthors,
    serializeForViewer
} = require('../cloud/cloudShare');

const { codeFileBytes } = require('../codes/codeFiles');

const router = express.Router();

const MAX_NEGOTIATE_ENTRIES = MAX_ENTRIES + 1000;

function quotaPayload(quota, extra = {}) {
    return {
        usedBytes: quota.usedBytes,
        quotaBytes: quota.quotaBytes,
        availableBytes: Math.max(quota.quotaBytes - quota.usedBytes, 0),
        ...extra
    };
}

async function requireInstance(req, res, { executor = pool, allowMember = false } = {}) {
    if (!INSTANCE_UUID_RE.test(String(req.params.uuid))) {
        cloudError(res, 404, 'not_found', 'Instance not found');
        return null;
    }

    const instance = allowMember
        ? await accessibleInstance(req.cloudUserId, String(req.params.uuid), { executor })
        : await ownedInstance(req.cloudUserId, String(req.params.uuid), { executor });
    if (!instance) {
        cloudError(res, 404, 'not_found', 'Instance not found');
        return null;
    }
    return instance;
}

async function markForeignActivity(instance, deviceId, executor = pool) {
    const owner = instance.last_commit_device_id;
    if (owner !== null && owner !== undefined && Number(owner) === Number(deviceId)) return false;

    await executor.query(
        'UPDATE cloud_instances SET last_foreign_pull_at = NOW(), expiry_warned_at = NULL, final_warned_at = NULL WHERE id = ?',
        [instance.id]
    );
    return true;
}

router.post('/instances/:uuid/negotiate', ensureDeviceAuth, async (req, res) => {
    const body = req.body || {};
    const entries = Array.isArray(body.blobs) ? body.blobs : null;

    if (!entries) {
        return cloudError(res, 400, 'invalid_request', 'blobs must be an array');
    }
    if (entries.length > MAX_NEGOTIATE_ENTRIES) {
        return cloudError(res, 400, 'invalid_request', `too many blobs (max ${MAX_NEGOTIATE_ENTRIES})`);
    }

    const wanted = new Map();
    for (const entry of entries) {
        const hash = entry && typeof entry.hash === 'string' ? entry.hash : '';
        if (!SHA256_RE.test(hash)) {
            return cloudError(res, 400, 'invalid_request', 'blob hash must be a lowercase hex digest');
        }
        const size = Number(entry.size);
        if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BLOB_BYTES) {
            return cloudError(res, 400, 'invalid_request', 'blob size out of range');
        }
        wanted.set(hash, size);
    }

    try {
        const instance = await requireInstance(req, res, { allowMember: true });
        if (!instance) return null;
        const ownerId = instance.owner_id || req.cloudUserId;
        await ensureCloudSettingsRow(ownerId);

        const hashes = [...wanted.keys()];
        const known = [];

        for (let i = 0; i < hashes.length; i += 500) {
            const batch = hashes.slice(i, i + 500);
            const placeholders = batch.map(() => '?').join(', ');
            const [rows] = await pool.query(
                `SELECT hash FROM blobs WHERE hash IN (${placeholders})`,
                batch
            );
            for (const row of rows) known.push(row.hash);
        }

        const present = VERIFY_NEGOTIATE ? await filterStoredBlobs(known) : new Set(known);
        const missing = hashes.filter((hash) => !present.has(hash));

        const quota = await readQuota(ownerId);
        const projected = Number(body.projectedBytes);
        const instanceBytes = Number(instance.logical_bytes || 0);
        const nextUsed = Number.isSafeInteger(projected) && projected >= 0
            ? quota.usedBytes - instanceBytes + projected
            : quota.usedBytes;
        const wouldExceed = quota.quotaBytes > 0 && nextUsed > quota.quotaBytes;

        if (wouldExceed) {
            if (instance.access === 'member') {
                return cloudError(res, 413, 'quota_exceeded', 'The host of this instance is out of cloud storage', {
                    details: { neededBytes: nextUsed - quota.quotaBytes }
                });
            }
            return cloudError(res, 413, 'quota_exceeded', 'Not enough cloud storage', {
                details: quotaPayload(quota, {
                    neededBytes: nextUsed - quota.quotaBytes,
                    projectedBytes: projected
                })
            });
        }

        // "Liegt schon auf dem Server" hiess bisher auch: liegt fuer IRGENDWEN dort. Der
        // Client lud solche Blobs deshalb nicht hoch, und der Commit lehnte sie danach als
        // fremd ab ("blobs that do not belong to you") -- etwa eine Mod, die ein anderes
        // Konto schon hochgeladen hat, oder ein eigener Blob, dessen Anspruch abgelaufen
        // ist. PUT /blobs vergibt fuer vorhandene Blobs ohnehin einen Anspruch; hier
        // geschieht dasselbe, bevor der Client entscheidet, was er hochlaedt.
        await claimForeignBlobs([...present], req.cloudUserId, req.device.id);

        return res.json({
            missing,
            known: hashes.filter((hash) => present.has(hash)),
            missingBytes: missing.reduce((sum, hash) => sum + (wanted.get(hash) || 0), 0),
            // Die Quota des Hosts geht ein Mitglied nichts an.
            quota: instance.access === 'member' ? null : quotaPayload(quota, { wouldExceed: false })
        });
    } catch (err) {
        console.error('[LuxCloud] POST /negotiate failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not negotiate upload');
    }
});

async function claimForeignBlobs(hashes, userId, deviceId, executor = pool) {
    for (let i = 0; i < hashes.length; i += 500) {
        const batch = hashes.slice(i, i + 500);
        if (batch.length === 0) continue;
        const placeholders = batch.map(() => '?').join(', ');

        const [owned] = await executor.query(
            `SELECT DISTINCT br.blob_hash AS hash
               FROM blob_refs br
               JOIN cloud_revisions r ON r.id = br.revision_id
               JOIN cloud_instances i ON i.id = r.instance_id
              WHERE i.user_id = ? AND br.blob_hash IN (${placeholders})`,
            [userId, ...batch]
        );
        const usable = new Set(owned.map((row) => row.hash));

        // Ein Manifest listet die Hashes ALLER Dateien einer Instanz. Wer es per Hash an
        // sich ziehen koennte, kaeme so an fremde private Dateien -- Manifeste gibt es
        // deshalb nur ueber GET /manifest, mit Zugriffspruefung und Filter.
        const [manifestRows] = await executor.query(
            `SELECT DISTINCT manifest_blob AS hash FROM cloud_revisions WHERE manifest_blob IN (${placeholders})`,
            batch
        );
        for (const row of manifestRows) usable.add(row.hash);

        for (const hash of batch) {
            if (usable.has(hash)) continue;
            await claimUpload(hash, userId, deviceId, executor);
        }
    }
}

async function assertBlobsUsable(hashes, userId, executor) {
    const missing = [];
    const forbidden = [];
    let actualBytes = 0;

    for (const hash of hashes) {
        const blob = await getBlob(hash, executor);
        if (!blob) {
            missing.push(hash);
            continue;
        }

        actualBytes += Number(blob.size) || 0;

        if (await isReferencedByUser(hash, userId, executor)) continue;
        if (await hasFreshClaim(hash, userId, executor)) continue;
        forbidden.push(hash);
    }

    return { missing, forbidden, actualBytes };
}

router.post('/instances/:uuid/commit', ensureDeviceAuth, async (req, res) => {
    const body = req.body || {};
    const submitted = body.manifest;
    const parentRevision = Number(body.parentRevision);

    if (!Number.isSafeInteger(parentRevision) || parentRevision < 0) {
        return cloudError(res, 400, 'invalid_request', 'parentRevision must be a non-negative integer');
    }
    if (!INSTANCE_UUID_RE.test(String(req.params.uuid))) {
        return cloudError(res, 404, 'not_found', 'Instance not found');
    }

    const submittedValidation = validateManifest(submitted);
    if (!submittedValidation.valid) {
        return cloudError(res, 422, 'invalid_manifest', 'Manifest failed validation', {
            details: { issues: submittedValidation.issues.slice(0, 50) }
        });
    }
    if (String(submitted.instanceId) !== String(req.params.uuid)) {
        return cloudError(res, 422, 'invalid_manifest', 'Manifest does not belong to this instance');
    }

    let storagePut = false;
    let manifestHash = null;
    const connection = await pool.getConnection();

    try {
        await connection.beginTransaction();

        const access = await accessibleInstance(req.cloudUserId, String(req.params.uuid), { executor: connection });
        if (!access) {
            await connection.rollback();
            return cloudError(res, 404, 'not_found', 'Instance not found');
        }
        const isMemberCommit = access.access === 'member';
        const ownerId = access.owner_id;
        await ensureCloudSettingsRow(ownerId, connection);

        // Sperre erst nach der Zugriffspruefung, und dann ueber die ID: gleichzeitige
        // Commits von Host und Mitglied laufen so sauber hintereinander.
        const [lockRows] = await connection.query(
            `SELECT ${INSTANCE_COLUMNS} FROM cloud_instances i WHERE i.id = ? AND i.status = ? FOR UPDATE`,
            [access.id, 'active']
        );
        if (lockRows.length === 0) {
            await connection.rollback();
            return cloudError(res, 404, 'not_found', 'Instance not found');
        }
        const [instance] = await decorate(lockRows, connection);
        const currentRevision = Number(instance.current_revision);

        if (parentRevision !== currentRevision) {
            await connection.rollback();
            return cloudError(res, 409, 'revision_conflict', 'The cloud has a newer revision', {
                details: {
                    currentRevision,
                    // Ein Mitglied bekommt den Hash des vollstaendigen Manifests nie zu sehen.
                    currentManifestHash: isMemberCommit ? null : (instance.manifest_hash || null)
                }
            });
        }

        const collaborative = isMemberCommit || await hasMembers(instance.id, connection);

        let parentManifest = null;
        if (currentRevision > 0 && collaborative && instance.manifest_hash) {
            try {
                parentManifest = JSON.parse((await readManifestBlob(instance.manifest_hash)).toString('utf8'));
            } catch (err) {
                if (isMemberCommit) {
                    await connection.rollback();
                    return manifestReadFailure(res, instance.manifest_hash, err);
                }
                parentManifest = null;
            }
        }

        let manifest = submitted;
        let validation = submittedValidation;
        let checkedBlobs = submittedValidation.stats.blobHashes;
        let keptBlobs = [];

        if (isMemberCommit) {
            // Erst die Rechte: was der Host diesem Mitglied nicht erlaubt hat, kommt nicht
            // in die Cloud -- nicht still verworfen, sondern mit einer klaren Absage, damit
            // der Launcher dem Mitglied sagen kann, woran es liegt.
            const denied = permissionViolations(parentManifest, submitted, access.permissions);
            if (denied) {
                await connection.rollback();
                return cloudError(res, 403, 'permission_denied',
                    'The host has not allowed you to make some of these changes', {
                        details: { denied }
                    });
            }

            const merged = mergeMemberManifest(parentManifest, submitted);
            manifest = merged.manifest;
            validation = validateManifest(manifest);
            if (!validation.valid) {
                await connection.rollback();
                return cloudError(res, 422, 'invalid_manifest', 'Manifest failed validation', {
                    details: { issues: validation.issues.slice(0, 50) }
                });
            }

            // Was der Host schon in der Instanz hat, darf ein Mitglied weiterverwenden; neu
            // ist nur, was das Mitglied selbst beitraegt -- und nur das wird ihm zugerechnet.
            const parentStats = parentManifest ? validateManifest(parentManifest).stats : null;
            const inInstance = new Set((parentStats && parentStats.blobHashes) || []);
            checkedBlobs = blobsOfEntries(merged.contributed).filter((hash) => !inInstance.has(hash));
            keptBlobs = validation.stats.blobHashes.filter((hash) => inInstance.has(hash));
        }

        // Den Namen einer gemeinsamen Instanz aendert nur ein ausdrueckliches Umbenennen
        // (PATCH /name), nicht der Stand, den irgendein PC gerade hochlaedt.
        if (collaborative && instance.name && manifest.name !== instance.name) {
            manifest = { ...manifest, name: instance.name };
            validation = validateManifest(manifest);
        }

        const serialized = Buffer.from(JSON.stringify(manifest), 'utf8');
        manifestHash = crypto.createHash('sha256').update(serialized).digest('hex');

        if (serialized.length > MAX_BLOB_BYTES) {
            await connection.rollback();
            return cloudError(res, 413, 'blob_too_large', 'Manifest is too large');
        }

        const blobHashes = validation.stats.blobHashes;
        const usable = await assertBlobsUsable(checkedBlobs, req.cloudUserId, connection);
        const missing = [...usable.missing];
        for (const hash of keptBlobs) {
            if (!await getBlob(hash, connection)) missing.push(hash);
        }

        if (missing.length > 0) {
            await connection.rollback();
            return cloudError(res, 422, 'missing_blobs', 'Some referenced blobs were never uploaded', {
                details: { missing: missing.slice(0, 50), missingCount: missing.length }
            });
        }
        if (usable.forbidden.length > 0) {
            await connection.rollback();
            return cloudError(res, 403, 'forbidden', 'Manifest references blobs that do not belong to you', {
                details: { forbiddenCount: usable.forbidden.length }
            });
        }

        let actualBytes = 0;
        for (const hash of blobHashes) {
            const blob = await getBlob(hash, connection);
            actualBytes += blob ? Number(blob.size) || 0 : 0;
        }

        // Der Speicher gehoert dem Host, auch wenn ein Mitglied committet.
        const [quotaRows] = await connection.query(
            'SELECT quota_bytes, used_bytes FROM user_cloud_settings WHERE user_id = ? FOR UPDATE',
            [ownerId]
        );
        const quotaBytes = Number(quotaRows[0] ? quotaRows[0].quota_bytes : 0);
        // Eigene Dateien in Modpack-Codes zaehlen mit (siehe codeFiles.js).
        const usedBytes = Number(quotaRows[0] ? quotaRows[0].used_bytes : 0)
            + await codeFileBytes(ownerId, connection);
        const logicalBytes = actualBytes + serialized.length;
        const nextUsed = usedBytes - Number(instance.logical_bytes || 0) + logicalBytes;

        if (quotaBytes > 0 && nextUsed > quotaBytes) {
            await connection.rollback();
            return cloudError(res, 413, 'quota_exceeded',
                isMemberCommit ? 'The host of this instance is out of cloud storage' : 'Not enough cloud storage', {
                    details: isMemberCommit
                        ? { neededBytes: nextUsed - quotaBytes }
                        : {
                            usedBytes,
                            quotaBytes,
                            availableBytes: Math.max(quotaBytes - usedBytes, 0),
                            neededBytes: nextUsed - quotaBytes
                        }
                });
        }

        const manifestKey = blobKey(manifestHash);
        const manifestRow = await getBlob(manifestHash, connection);
        const manifestObject = await getStorage().head(manifestKey).catch(() => null);

        if (!manifestRow || !manifestObject) {
            await getStorage().put(manifestKey, Readable.from(serialized), {
                storedSize: serialized.length,
                originalSize: serialized.length,
                contentLength: serialized.length
            });
            storagePut = true;
        }
        await registerBlob({
            hash: manifestHash,
            size: serialized.length,
            storedSize: serialized.length,
            compression: 'none'
        }, connection);

        const revision = currentRevision + 1;

        const [inserted] = await connection.query(
            `INSERT INTO cloud_revisions
                (instance_id, revision, parent_revision, manifest_blob, device_id,
                 entry_count, logical_bytes, has_worlds)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                instance.id,
                revision,
                currentRevision > 0 ? currentRevision : null,
                manifestHash,
                req.device.id,
                validation.stats.entryCount,
                logicalBytes,
                validation.stats.hasWorlds
            ]
        );

        const revisionId = inserted.insertId;
        await addRefs(revisionId, [...blobHashes, manifestHash], connection);

        const runtime = manifest.runtime || {};
        await connection.query(
            `UPDATE cloud_instances
                SET current_revision = ?, logical_bytes = ?, name = ?,
                    mc_version = ?, loader = ?, loader_version = ?, icon_blob = ?,
                    last_commit_device_id = ?, last_touched_at = NOW(), updated_at = NOW()
              WHERE id = ?`,
            [
                revision,
                logicalBytes,
                String(manifest.name),
                runtime.mcVersion ? String(runtime.mcVersion) : instance.mc_version,
                runtime.loader ? String(runtime.loader) : instance.loader,
                runtime.loaderVersion ? String(runtime.loaderVersion) : instance.loader_version,
                manifest.icon && manifest.icon.blob ? manifest.icon.blob : null,
                req.device.id,
                instance.id
            ]
        );

        if (collaborative) {
            await recordAuthors({
                instanceId: instance.id,
                parentManifest,
                manifest,
                userId: req.cloudUserId,
                revision,
                executor: connection
            });
        }

        await recalcUsedBytes(ownerId, connection);
        const quota = await readQuota(ownerId, connection);
        const updated = await accessibleInstance(req.cloudUserId, String(req.params.uuid), { executor: connection });

        await connection.commit();

        if (isMemberCommit) {
            return res.status(201).json({
                revision,
                manifestHash: null,
                instance: serializeForViewer(updated)
            });
        }

        return res.status(201).json({
            revision,
            manifestHash,
            instance: serializeInstance(updated),
            quota: quotaPayload(quota)
        });
    } catch (err) {
        await connection.rollback().catch(() => {});
        if (storagePut) {
            console.error(`[LuxCloud] commit rolled back after storing manifest ${manifestHash}; GC will reclaim it`);
        }
        console.error('[LuxCloud] POST /commit failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not commit revision');
    } finally {
        connection.release();
    }
});

const VERIFY_NEGOTIATE = String(process.env.LUXCLOUD_VERIFY_NEGOTIATE || 'true').toLowerCase() !== 'false';
const VERIFY_CONCURRENCY = Number(process.env.LUXCLOUD_VERIFY_CONCURRENCY || 16);

async function filterStoredBlobs(hashes) {
    const storage = getStorage();
    const present = new Set();
    let cursor = 0;

    const worker = async () => {
        while (cursor < hashes.length) {
            const hash = hashes[cursor];
            cursor += 1;
            const found = await storage.head(blobKey(hash)).catch(() => null);
            if (found) present.add(hash);
        }
    };

    await Promise.all(
        new Array(Math.min(VERIFY_CONCURRENCY, hashes.length || 1)).fill(null).map(() => worker())
    );
    return present;
}

async function readManifestBlob(hash) {
    const { stream } = await getStorage().get(blobKey(hash));
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const stored = Buffer.concat(chunks);

    const record = await getBlob(hash);
    if (record && record.compression === 'zstd' && typeof zlib.zstdDecompressSync === 'function') {
        return zlib.zstdDecompressSync(stored);
    }
    return stored;
}

function manifestReadFailure(res, hash, err) {
    const missing = err && (err.code === 'ENOENT' || err.name === 'NoSuchKey'
        || (err.$metadata && err.$metadata.httpStatusCode === 404));

    console.error(`[LuxCloud] manifest blob ${hash} unreadable:`, err && err.message);

    if (missing) {
        return cloudError(res, 410, 'manifest_missing',
            'The stored manifest for this revision is gone. Upload the instance again from a PC that still has it.',
            { details: { manifestHash: hash } });
    }
    return cloudError(res, 500, 'server_error', 'Manifest could not be read', {
        details: { manifestHash: hash, cause: (err && err.message) || 'unknown' }
    });
}

router.get('/instances/:uuid/manifest', ensureDeviceAuth, async (req, res) => {
    try {
        const instance = await requireInstance(req, res, { allowMember: true });
        if (!instance) return null;
        const isMemberView = instance.access === 'member';

        const raw = String(req.query.revision || 'latest');
        let revision;

        if (raw === 'latest') {
            revision = Number(instance.current_revision);
        } else {
            revision = Number(raw);
            if (!Number.isSafeInteger(revision) || revision < 1) {
                return cloudError(res, 400, 'invalid_request', 'revision must be latest or a positive integer');
            }
        }

        if (revision < 1) {
            return cloudError(res, 404, 'not_found', 'This instance has no revision yet');
        }

        const [rows] = await pool.query(
            `SELECT id, revision, parent_revision, manifest_blob, entry_count,
                    logical_bytes, has_worlds, created_at
               FROM cloud_revisions WHERE instance_id = ? AND revision = ?`,
            [instance.id, revision]
        );
        const row = rows[0];
        if (!row) return cloudError(res, 404, 'not_found', 'Revision not found');

        let manifest;
        try {
            manifest = JSON.parse((await readManifestBlob(row.manifest_blob)).toString('utf8'));
        } catch (err) {
            return manifestReadFailure(res, row.manifest_blob, err);
        }

        if (String(req.query.touch) === '1') {
            await pool.query(
                'UPDATE cloud_instances SET last_pulled_at = NOW(), last_touched_at = NOW() WHERE id = ?',
                [instance.id]
            );
            await markForeignActivity(instance, req.device.id);
        }

        if (isMemberView) {
            manifest = filterManifestForMember(manifest);
            // Genau diese Dateien darf das Mitglied herunterladen -- und keine anderen.
            const readable = blobsOfEntries(manifest.entries);
            if (manifest.icon && typeof manifest.icon.blob === 'string') readable.push(manifest.icon.blob);
            for (const hash of readable) {
                await claimUpload(hash, req.cloudUserId, req.device.id);
            }
        }

        return res.json({
            revision: Number(row.revision),
            parentRevision: row.parent_revision === null ? null : Number(row.parent_revision),
            manifestHash: isMemberView ? null : row.manifest_blob,
            access: instance.access || 'owner',
            entryCount: isMemberView ? manifest.entries.length : Number(row.entry_count),
            logicalBytes: isMemberView ? null : Number(row.logical_bytes),
            hasWorlds: isMemberView ? false : Boolean(row.has_worlds),
            createdAt: row.created_at,
            manifest
        });
    } catch (err) {
        console.error('[LuxCloud] GET /manifest failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not read manifest');
    }
});

router.get('/instances/:uuid/revisions', ensureDeviceAuth, async (req, res) => {
    try {
        const instance = await requireInstance(req, res);
        if (!instance) return null;

        const [rows] = await pool.query(
            `SELECT r.revision, r.parent_revision, r.manifest_blob, r.entry_count,
                    r.logical_bytes, r.has_worlds, r.label, r.keep_until, r.created_at,
                    d.device_uuid, d.name AS device_name
               FROM cloud_revisions r
               LEFT JOIN client_devices d ON d.id = r.device_id
              WHERE r.instance_id = ?
              ORDER BY r.revision DESC
              LIMIT 100`,
            [instance.id]
        );

        return res.json({
            currentRevision: Number(instance.current_revision),
            revisions: rows.map((row) => ({
                revision: Number(row.revision),
                parentRevision: row.parent_revision === null ? null : Number(row.parent_revision),
                manifestHash: row.manifest_blob,
                entryCount: Number(row.entry_count),
                logicalBytes: Number(row.logical_bytes),
                hasWorlds: Boolean(row.has_worlds),
                label: row.label,
                keepUntil: row.keep_until,
                createdAt: row.created_at,
                device: row.device_uuid ? { deviceUuid: row.device_uuid, name: row.device_name } : null
            }))
        });
    } catch (err) {
        console.error('[LuxCloud] GET /revisions failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not list revisions');
    }
});

router.post('/instances/:uuid/revisions/:rev/rollback', ensureDeviceAuth, async (req, res) => {
    const target = Number(req.params.rev);
    if (!Number.isSafeInteger(target) || target < 1) {
        return cloudError(res, 400, 'invalid_request', 'revision must be a positive integer');
    }

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();
        await ensureCloudSettingsRow(req.cloudUserId, connection);

        const [lockRows] = await connection.query(
            `SELECT ${INSTANCE_COLUMNS} FROM cloud_instances i
              WHERE i.user_id = ? AND i.instance_uuid = ? AND i.status = ?
              FOR UPDATE`,
            [req.cloudUserId, String(req.params.uuid), 'active']
        );
        if (lockRows.length === 0) {
            await connection.rollback();
            return cloudError(res, 404, 'not_found', 'Instance not found');
        }
        const [instance] = await decorate(lockRows, connection);
        const currentRevision = Number(instance.current_revision);

        if (target === currentRevision) {
            await connection.rollback();
            return cloudError(res, 409, 'already_current', 'That revision is already the current one');
        }

        const [targetRows] = await connection.query(
            'SELECT manifest_blob, entry_count, logical_bytes, has_worlds FROM cloud_revisions WHERE instance_id = ? AND revision = ?',
            [instance.id, target]
        );
        const source = targetRows[0];
        if (!source) {
            await connection.rollback();
            return cloudError(res, 404, 'not_found', 'Revision not found');
        }

        let manifest;
        try {
            manifest = JSON.parse((await readManifestBlob(source.manifest_blob)).toString('utf8'));
        } catch (err) {
            await connection.rollback();
            console.error(`[LuxCloud] rollback: manifest ${source.manifest_blob} unreadable:`, err.message);
            return cloudError(res, 409, 'manifest_gone', 'The manifest of that revision is no longer available');
        }

        const validation = validateManifest(manifest);
        if (!validation.valid) {
            await connection.rollback();
            return cloudError(res, 409, 'manifest_gone', 'The manifest of that revision is no longer usable');
        }

        const { missing } = await assertBlobsUsable(validation.stats.blobHashes, req.cloudUserId, connection);
        if (missing.length > 0) {
            await connection.rollback();
            return cloudError(res, 409, 'blobs_gone', 'Some files of that revision were already cleaned up', {
                details: { missingCount: missing.length }
            });
        }

        const revision = currentRevision + 1;
        const [inserted] = await connection.query(
            `INSERT INTO cloud_revisions
                (instance_id, revision, parent_revision, manifest_blob, device_id,
                 entry_count, logical_bytes, has_worlds)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                instance.id,
                revision,
                currentRevision,
                source.manifest_blob,
                req.device.id,
                source.entry_count,
                source.logical_bytes,
                source.has_worlds
            ]
        );

        await addRefs(inserted.insertId, [...validation.stats.blobHashes, source.manifest_blob], connection);

        await connection.query(
            `UPDATE cloud_instances
                SET current_revision = ?, logical_bytes = ?, name = ?,
                    last_touched_at = NOW(), updated_at = NOW()
              WHERE id = ?`,
            [revision, Number(source.logical_bytes), String(manifest.name), instance.id]
        );

        await recalcUsedBytes(req.cloudUserId, connection);
        const updated = await ownedInstance(req.cloudUserId, String(req.params.uuid), { executor: connection });
        await connection.commit();

        return res.status(201).json({
            revision,
            rolledBackTo: target,
            manifestHash: source.manifest_blob,
            instance: serializeInstance(updated)
        });
    } catch (err) {
        await connection.rollback().catch(() => {});
        console.error('[LuxCloud] POST /rollback failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not roll back');
    } finally {
        connection.release();
    }
});

const SESSION_STALE_MINUTES = Number(process.env.LUXCLOUD_SESSION_STALE_MINUTES || 5);
const SESSION_UUID_RE = /^[A-Za-z0-9_-]{8,32}$/;

const MAX_PLAYTIME_MS = Number(process.env.LUXCLOUD_MAX_PLAYTIME_MS || 20 * 365 * 24 * 60 * 60 * 1000);
const PLAYTIME_GRACE_MS = Number(process.env.LUXCLOUD_PLAYTIME_GRACE_MS || 60 * 60 * 1000);

async function playtimeBreakdown(instanceId, executor = pool) {
    const [rows] = await executor.query(
        `SELECT p.total_ms, p.updated_at, d.device_uuid, d.name
           FROM cloud_instance_playtime p
           JOIN client_devices d ON d.id = p.device_id
          WHERE p.instance_id = ?
          ORDER BY p.total_ms DESC`,
        [instanceId]
    );

    return {
        totalMs: rows.reduce((sum, row) => sum + Number(row.total_ms), 0),
        byDevice: rows.map((row) => ({
            deviceUuid: row.device_uuid,
            deviceName: row.name,
            totalMs: Number(row.total_ms),
            updatedAt: row.updated_at
        }))
    };
}

router.get('/instances/:uuid/playtime', ensureDeviceAuth, async (req, res) => {
    try {
        const instance = await requireInstance(req, res, { allowMember: true });
        if (!instance) return null;

        const breakdown = await playtimeBreakdown(instance.id);
        const mine = breakdown.byDevice.find((entry) => entry.deviceUuid === req.device.uuid);

        return res.json({
            ...breakdown,
            deviceTotalMs: mine ? mine.totalMs : 0
        });
    } catch (err) {
        console.error('[LuxCloud] GET /playtime failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not read playtime');
    }
});

router.put('/instances/:uuid/playtime', ensureDeviceAuth, async (req, res) => {
    const body = req.body || {};
    const deviceTotalMs = Number(body.deviceTotalMs);

    if (!Number.isSafeInteger(deviceTotalMs) || deviceTotalMs < 0) {
        return cloudError(res, 400, 'invalid_request', 'deviceTotalMs must be a non-negative integer');
    }
    if (deviceTotalMs > MAX_PLAYTIME_MS) {
        return cloudError(res, 422, 'implausible_playtime', 'That playtime is not plausible', {
            details: { maxTotalMs: MAX_PLAYTIME_MS }
        });
    }

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        const instance = await ownedInstance(req.cloudUserId, String(req.params.uuid), { executor: connection });
        if (!instance) {
            await connection.rollback();
            return cloudError(res, 404, 'not_found', 'Instance not found');
        }

        const [existingRows] = await connection.query(
            `SELECT total_ms, updated_at FROM cloud_instance_playtime
              WHERE instance_id = ? AND device_id = ? FOR UPDATE`,
            [instance.id, req.device.id]
        );
        const existing = existingRows[0] || null;
        const stored = existing ? Number(existing.total_ms) : 0;

        if (deviceTotalMs < stored) {
            await connection.rollback();
            return cloudError(res, 409, 'non_monotonic', 'The stored playtime is already higher', {
                details: { storedTotalMs: stored }
            });
        }

        if (existing && deviceTotalMs > stored) {
            const elapsed = Date.now() - new Date(existing.updated_at).getTime();
            const increment = deviceTotalMs - stored;

            if (increment > elapsed + PLAYTIME_GRACE_MS) {
                await connection.rollback();
                return cloudError(res, 422, 'implausible_playtime', 'More playtime than time has passed', {
                    details: { storedTotalMs: stored, increment, elapsedMs: Math.max(elapsed, 0) }
                });
            }
        }

        if (existing) {
            await connection.query(
                `UPDATE cloud_instance_playtime
                    SET total_ms = ?, last_session_id = ?, updated_at = NOW()
                  WHERE instance_id = ? AND device_id = ?`,
                [deviceTotalMs, body.lastSessionId ? String(body.lastSessionId).slice(0, 32) : null,
                    instance.id, req.device.id]
            );
        } else {
            await connection.query(
                `INSERT INTO cloud_instance_playtime (instance_id, device_id, total_ms, last_session_id)
                 VALUES (?, ?, ?, ?)
                 RETURNING instance_id`,
                [instance.id, req.device.id, deviceTotalMs,
                    body.lastSessionId ? String(body.lastSessionId).slice(0, 32) : null]
            );
        }

        await connection.query('UPDATE cloud_instances SET last_touched_at = NOW() WHERE id = ?', [instance.id]);
        await markForeignActivity(instance, req.device.id, connection);

        const breakdown = await playtimeBreakdown(instance.id, connection);
        await connection.commit();

        return res.json({
            deviceTotalMs,
            instanceTotalMs: breakdown.totalMs,
            byDevice: breakdown.byDevice
        });
    } catch (err) {
        await connection.rollback().catch(() => {});
        console.error('[LuxCloud] PUT /playtime failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not store playtime');
    } finally {
        connection.release();
    }
});

router.post('/instances/:uuid/session', ensureDeviceAuth, async (req, res) => {
    try {
        const instance = await requireInstance(req, res, { allowMember: true });
        if (!instance) return null;

        await pool.query(
            `UPDATE cloud_sessions SET ended_at = NOW()
              WHERE instance_id = ? AND ended_at IS NULL
                AND last_heartbeat_at < NOW() - INTERVAL '${SESSION_STALE_MINUTES} minutes'`,
            [instance.id]
        );

        const [activeRows] = await pool.query(
            `SELECT s.session_uuid, s.started_at, d.device_uuid, d.name AS device_name
               FROM cloud_sessions s
               JOIN client_devices d ON d.id = s.device_id
              WHERE s.instance_id = ? AND s.ended_at IS NULL AND s.device_id <> ?`,
            [instance.id, req.device.id]
        );

        await pool.query(
            'UPDATE cloud_sessions SET ended_at = NOW() WHERE instance_id = ? AND device_id = ? AND ended_at IS NULL',
            [instance.id, req.device.id]
        );

        const sessionUuid = crypto.randomBytes(12).toString('hex');
        await pool.query(
            'INSERT INTO cloud_sessions (instance_id, device_id, session_uuid) VALUES (?, ?, ?)',
            [instance.id, req.device.id, sessionUuid]
        );

        await pool.query('UPDATE cloud_instances SET last_touched_at = NOW() WHERE id = ?', [instance.id]);
        await markForeignActivity(instance, req.device.id);

        return res.status(201).json({
            sessionId: sessionUuid,
            heartbeatIntervalMs: 60 * 1000,
            otherActiveSessions: activeRows.map((row) => ({
                sessionId: row.session_uuid,
                deviceUuid: row.device_uuid,
                deviceName: row.device_name,
                startedAt: new Date(row.started_at).getTime()
            }))
        });
    } catch (err) {
        console.error('[LuxCloud] POST /session failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not start the session');
    }
});

// Eine Session gehoert dem Geraet, das sie gestartet hat -- auch wenn es ein Mitglied ist
// und nicht der Eigentuemer der Instanz. Das Geraet selbst ist durch ensureDeviceAuth
// schon an dieses Konto gebunden.
async function ownedSession(sessionUuid, userId, deviceId) {
    const [rows] = await pool.query(
        `SELECT s.id, s.instance_id, s.ended_at
           FROM cloud_sessions s
           JOIN client_devices d ON d.id = s.device_id
          WHERE s.session_uuid = ? AND d.user_id = ? AND s.device_id = ?`,
        [sessionUuid, userId, deviceId]
    );
    return rows[0] || null;
}

router.post('/sessions/:sid/heartbeat', ensureDeviceAuth, async (req, res) => {
    if (!SESSION_UUID_RE.test(String(req.params.sid))) {
        return cloudError(res, 404, 'not_found', 'Session not found');
    }

    try {
        const session = await ownedSession(String(req.params.sid), req.cloudUserId, req.device.id);
        if (!session) return cloudError(res, 404, 'not_found', 'Session not found');
        if (session.ended_at) return cloudError(res, 409, 'session_ended', 'This session was already closed');

        await pool.query('UPDATE cloud_sessions SET last_heartbeat_at = NOW() WHERE id = ?', [session.id]);
        await pool.query('UPDATE cloud_instances SET last_touched_at = NOW() WHERE id = ?', [session.instance_id]);

        return res.json({ ok: true, nextHeartbeatMs: 60 * 1000 });
    } catch (err) {
        console.error('[LuxCloud] POST /heartbeat failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not refresh the session');
    }
});

router.post('/sessions/:sid/end', ensureDeviceAuth, async (req, res) => {
    if (!SESSION_UUID_RE.test(String(req.params.sid))) {
        return cloudError(res, 404, 'not_found', 'Session not found');
    }

    try {
        const session = await ownedSession(String(req.params.sid), req.cloudUserId, req.device.id);
        if (!session) return cloudError(res, 404, 'not_found', 'Session not found');

        if (!session.ended_at) {
            await pool.query('UPDATE cloud_sessions SET ended_at = NOW() WHERE id = ?', [session.id]);
        }
        await pool.query('UPDATE cloud_instances SET last_touched_at = NOW() WHERE id = ?', [session.instance_id]);

        return res.json({ ok: true, alreadyEnded: Boolean(session.ended_at) });
    } catch (err) {
        console.error('[LuxCloud] POST /session end failed:', err);
        return cloudError(res, 500, 'server_error', 'Could not end the session');
    }
});

module.exports = router;
