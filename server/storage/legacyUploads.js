// Uploads from the old Plesk server were committed to the repo (public/uploads). Extensions and
// profiles in the database still point at some of them, so they are copied once into the real
// upload folder on the persistent volume. Existing files are never overwritten.
const fs = require('fs');
const path = require('path');

function adoptLegacyUploads(legacyDir, uploadDir) {
    if (path.resolve(legacyDir) === path.resolve(uploadDir) || !fs.existsSync(legacyDir)) return 0;
    let copied = 0;
    for (const entry of fs.readdirSync(legacyDir, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const target = path.join(uploadDir, entry.name);
        if (fs.existsSync(target)) continue;
        const partial = `${target}.part`;
        try {
            // Copy under another name first: a restart in the middle must not leave half a file.
            fs.copyFileSync(path.join(legacyDir, entry.name), partial);
            // File names start with the upload time in ms; keep it as the file date.
            const uploadedAt = Number(/^(\d{13})-/.exec(entry.name)?.[1]);
            if (uploadedAt) fs.utimesSync(partial, uploadedAt / 1000, uploadedAt / 1000);
            fs.renameSync(partial, target);
            copied++;
        } catch (err) {
            fs.rmSync(partial, { force: true });
            console.error(`[Storage] Could not copy old upload ${entry.name}: ${err.message}`);
        }
    }
    return copied;
}

module.exports = { adoptLegacyUploads };
