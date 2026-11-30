const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const sharp = require('sharp');

/* Uploads for the website itself: avatars, extension banners, news pictures and
   extension files. Everything lands in UPLOAD_DIR and is served from /uploads on
   this very domain, so the rules are strict:

   - each form field only takes the file types it is meant for,
   - the stored name is random and its extension comes from that allow list,
     never straight from the uploaded name,
   - pictures must really decode as pictures (checked with sharp), so an HTML or
     SVG page cannot pass as "avatar.png",
   - sizes are capped. */

const IMAGE_FIELDS = new Set(['avatarFile', 'bannerImage', 'image']);
const FILE_FIELDS = new Set(['extensionFile']);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const FILE_EXTENSIONS = new Set(['.zip', '.luxextension', '.json']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 50 * 1024 * 1024;

class UploadError extends Error {
    constructor(message) {
        super(message);
        this.status = 400;
        this.expose = true;
    }
}

function allowedExtension(field, originalName) {
    const ext = path.extname(String(originalName || '')).toLowerCase();
    if (IMAGE_FIELDS.has(field)) return IMAGE_EXTENSIONS.has(ext) ? ext : null;
    if (FILE_FIELDS.has(field)) return FILE_EXTENSIONS.has(ext) ? ext : null;
    return null;
}

function createSiteUpload(uploadDir) {
    const storage = multer.diskStorage({
        destination: (req, file, cb) => {
            try {
                fs.mkdirSync(uploadDir, { recursive: true });
                cb(null, uploadDir);
            } catch (err) {
                cb(err);
            }
        },
        filename: (req, file, cb) => {
            const ext = allowedExtension(file.fieldname, file.originalname) || '.bin';
            cb(null, `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
        }
    });

    const upload = multer({
        storage,
        limits: { fileSize: MAX_FILE_BYTES, files: 3, fields: 30, fieldSize: 256 * 1024 },
        fileFilter: (req, file, cb) => {
            if (!allowedExtension(file.fieldname, file.originalname)) {
                const wanted = IMAGE_FIELDS.has(file.fieldname)
                    ? 'PNG, JPG, WEBP or GIF pictures'
                    : '.zip, .luxextension or .json files';
                return cb(new UploadError(`This file type is not allowed here. Please upload ${wanted}.`));
            }
            cb(null, true);
        }
    });

    function allFiles(req) {
        const out = [];
        if (req.file) out.push(req.file);
        if (req.files && typeof req.files === 'object') {
            for (const list of Object.values(req.files)) {
                if (Array.isArray(list)) out.push(...list);
            }
        }
        return out;
    }

    function removeAll(req) {
        for (const file of allFiles(req)) {
            try { fs.unlinkSync(file.path); } catch (e) { /* already gone */ }
        }
    }

    // Runs after multer: pictures must decode and stay under the picture limit.
    async function verifyImages(req) {
        for (const file of allFiles(req)) {
            if (!IMAGE_FIELDS.has(file.fieldname)) continue;
            if (file.size > MAX_IMAGE_BYTES) throw new UploadError('Pictures can be at most 5 MB.');
            try {
                const meta = await sharp(file.path, { limitInputPixels: 50_000_000 }).metadata();
                const formats = { png: '.png', jpeg: '.jpg', webp: '.webp', gif: '.gif' };
                if (!formats[meta.format]) throw new Error(`unsupported format ${meta.format}`);
            } catch (err) {
                throw new UploadError('This picture could not be read. Please upload a PNG, JPG, WEBP or GIF.');
            }
        }
    }

    // Wraps a multer handler so bad uploads end with a clean 400 and no file left behind.
    function guard(multerHandler) {
        return (req, res, next) => {
            multerHandler(req, res, async (err) => {
                if (err) {
                    removeAll(req);
                    const message = err instanceof UploadError
                        ? err.message
                        : err.code === 'LIMIT_FILE_SIZE'
                            ? 'The file is too large.'
                            : 'Upload failed.';
                    return res.status(400).json({ success: false, error: message });
                }
                try {
                    await verifyImages(req);
                    return next();
                } catch (verifyErr) {
                    removeAll(req);
                    return res.status(400).json({ success: false, error: verifyErr.message });
                }
            });
        };
    }

    return {
        single: (field) => guard(upload.single(field)),
        fields: (spec) => guard(upload.fields(spec)),
        removeAll
    };
}

module.exports = createSiteUpload;
module.exports.allowedExtension = allowedExtension;
