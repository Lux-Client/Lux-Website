/* Old uploads from public/uploads are copied into the upload folder (server/storage/legacyUploads.js).
   Run: node tests/legacyUploads.test.js */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { adoptLegacyUploads } = require('../server/storage/legacyUploads');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lux-legacy-uploads-'));
try {
    const from = path.join(root, 'old');
    const to = path.join(root, 'new');
    fs.mkdirSync(from);
    fs.mkdirSync(to);
    fs.writeFileSync(path.join(from, '1770919968498-1.png'), 'picture');
    fs.writeFileSync(path.join(from, '1770920273218-2.png'), 'old');
    fs.writeFileSync(path.join(to, '1770920273218-2.png'), 'newer');

    assert.strictEqual(adoptLegacyUploads(from, to), 1);
    assert.strictEqual(fs.readFileSync(path.join(to, '1770919968498-1.png'), 'utf8'), 'picture');
    assert.strictEqual(fs.statSync(path.join(to, '1770919968498-1.png')).mtime.getTime(), 1770919968498);
    assert.strictEqual(fs.readFileSync(path.join(to, '1770920273218-2.png'), 'utf8'), 'newer', 'never overwrites');
    assert.strictEqual(adoptLegacyUploads(from, to), 0, 'second start copies nothing');
    assert.deepStrictEqual(fs.readdirSync(to).sort(), ['1770919968498-1.png', '1770920273218-2.png']);
    assert.strictEqual(adoptLegacyUploads(path.join(root, 'missing'), to), 0);
    assert.strictEqual(adoptLegacyUploads(to, to), 0);
    console.log('All legacy upload tests passed');
} finally {
    fs.rmSync(root, { recursive: true, force: true });
}
