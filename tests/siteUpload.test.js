// Website uploads (avatars, banners, extension files): only the right file types,
// pictures must really be pictures, nothing is left behind when an upload is refused.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const sharp = require('sharp');
const createSiteUpload = require('../server/middleware/siteUpload');

let failed = 0;
const check = (name, ok, detail) => {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  -> ${JSON.stringify(detail)}`}`);
    if (!ok) failed += 1;
};

function multipart(field, filename, content) {
    const boundary = `----lux${Date.now()}`;
    const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`),
        Buffer.from(content),
        Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);
    return { body, type: `multipart/form-data; boundary=${boundary}` };
}

function post(port, url, form) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: url, method: 'POST', headers: { 'Content-Type': form.type, 'Content-Length': form.body.length } }, (res) => {
            let data = '';
            res.on('data', (c) => { data += c; });
            res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data || '{}') }));
        });
        req.on('error', reject);
        req.end(form.body);
    });
}

async function main() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lux-upload-test-'));
    const upload = createSiteUpload(dir);
    const app = express();
    app.post('/avatar', upload.single('avatarFile'), (req, res) => res.json({ file: req.file ? req.file.filename : null }));
    app.post('/ext', upload.fields([{ name: 'extensionFile', maxCount: 1 }, { name: 'bannerImage', maxCount: 1 }]), (req, res) => res.json({ ok: true }));
    const server = app.listen(0);
    const port = server.address().port;

    const png = await sharp({ create: { width: 4, height: 4, channels: 4, background: '#ff0000' } }).png().toBuffer();

    let res = await post(port, '/avatar', multipart('avatarFile', 'evil.html', '<script>alert(1)</script>'));
    check('HTML als Avatar -> 400', res.status === 400, res);
    res = await post(port, '/avatar', multipart('avatarFile', 'evil.svg', '<svg onload="alert(1)"/>'));
    check('SVG als Avatar -> 400', res.status === 400, res);
    res = await post(port, '/avatar', multipart('avatarFile', 'fake.png', '<html><script>alert(1)</script></html>'));
    check('HTML getarnt als .png -> 400', res.status === 400, res);
    res = await post(port, '/avatar', multipart('avatarFile', 'me.PNG', png));
    check('echtes PNG -> 200 mit zufaelligem Namen', res.status === 200 && /^\d+-[0-9a-f]{16}\.png$/.test(res.body.file), res);
    res = await post(port, '/ext', multipart('extensionFile', 'pack.html', 'x'));
    check('Erweiterung als .html -> 400', res.status === 400, res);
    res = await post(port, '/ext', multipart('extensionFile', 'pack.zip', 'PK'));
    check('Erweiterung als .zip -> 200', res.status === 200, res);

    const left = fs.readdirSync(dir);
    check('abgelehnte Dateien wurden geloescht', left.length === 2, left);

    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(failed ? `${failed} upload test(s) failed` : 'all upload tests passed');
    process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
