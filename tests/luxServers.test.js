/* Which server friends may see + server icons (luxServers.js).
   Run with: node tests/luxServers.test.js */

const assert = require('assert');
const net = require('net');
const path = require('path');
const sharp = require('sharp');
const s = require(path.join(__dirname, '..', 'server', 'lux', 'luxServers.js'));

function varint(n) {
    const out = [];
    let v = n >>> 0;
    do {
        let b = v & 0x7f;
        v >>>= 7;
        if (v) b |= 0x80;
        out.push(b);
    } while (v);
    return Buffer.from(out);
}

/** Tiny fake Minecraft server that answers the status request with the given JSON. */
function fakeServer(status) {
    return new Promise((resolve) => {
        const srv = net.createServer((sock) => {
            let got = Buffer.alloc(0);
            sock.on('data', (c) => {
                got = Buffer.concat([got, c]);
                if (got.length < 5) return;
                const json = Buffer.from(JSON.stringify(status), 'utf8');
                const body = Buffer.concat([varint(0), varint(json.length), json]);
                sock.end(Buffer.concat([varint(body.length), body]));
            });
        });
        srv.listen(0, '127.0.0.1', () => resolve(srv));
    });
}

async function main() {
    let failures = 0;
    const test = async (name, fn) => {
        try {
            await fn();
            console.log(`  ok   ${name}`);
        } catch (err) {
            failures++;
            console.error(`  FAIL ${name}\n       ${err.stack}`);
        }
    };

    await test('known big servers by domain and subdomain', async () => {
        assert.strictEqual(s.knownServer('mc.hypixel.net').name, 'Hypixel');
        assert.strictEqual(s.knownServer('HYPIXEL.NET:25565').name, 'Hypixel');
        assert.strictEqual(s.knownServer('donutsmp.net').name, 'DonutSMP');
        assert.strictEqual(s.knownServer('play.hugosmp.net').name, 'HugoSMP');
        assert.strictEqual(s.knownServer('gommehd.net.').name, 'GommeHD');
        assert.strictEqual(s.knownServer('nothypixel.net'), null);
        assert.strictEqual(s.knownServer('hypixel.net.evil.com'), null);
        assert.strictEqual(s.knownServer('x.aternos.me'), null);
    });

    await test('raw IPs and LAN names are private, domains are not', async () => {
        for (const a of ['1.2.3.4', '1.2.3.4:25570', '[::1]:25565', '::1', 'localhost', 'minecraft', 'pc.local', 'srv.lan', '', 'a:b:c']) {
            assert.strictEqual(s.isPrivateAddress(a), true, a);
        }
        for (const a of ['play.example.net', 'example.de:25570', 'mc.my-server.co.uk']) {
            assert.strictEqual(s.isPrivateAddress(a), false, a);
        }
    });

    await test('publicServer applies the share setting', async () => {
        assert.deepStrictEqual(s.publicServer('mc.hypixel.net', false), { server: 'Hypixel', address: 'mc.hypixel.net', icon: 'hypixel.net', known: true });
        assert.deepStrictEqual(s.publicServer('play.example.net', false), { private: true });
        assert.deepStrictEqual(s.publicServer('play.example.net:25565', true), { server: 'play.example.net', address: 'play.example.net', icon: 'play.example.net', known: false });
        assert.deepStrictEqual(s.publicServer('play.example.net:25570', true).address, 'play.example.net:25570');
        assert.deepStrictEqual(s.publicServer('8.8.8.8', true), { private: true });
    });

    await test('internal IPs are never pinged', async () => {
        for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.1', '172.20.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
            assert.strictEqual(s.isInternalIp(ip), true, ip);
        }
        for (const ip of ['8.8.8.8', '172.32.0.1', '2a01:4f8::1']) {
            assert.strictEqual(s.isInternalIp(ip), false, ip);
        }
        const lookup = { resolveSrv: async () => [], lookup: async () => [{ address: '127.0.0.1', family: 4 }] };
        await assert.rejects(s.fetchIcon('evil.example.net', { lookup }), /internal/);
        const srvToInternal = {
            resolveSrv: async () => [{ name: 'inside.example.net', port: 25565 }],
            lookup: async (h) => [{ address: h === 'inside.example.net' ? '10.0.0.2' : '8.8.8.8', family: 4 }],
        };
        await assert.rejects(s.fetchIcon('example.net', { lookup: srvToInternal }), /internal/);
    });

    await test('server list ping reads the favicon and re-encodes it to 64x64 PNG', async () => {
        const icon = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ff0000' } }).png().toBuffer();
        const srv = await fakeServer({ version: { name: '1.21', protocol: 767 }, favicon: `data:image/png;base64,${icon.toString('base64')}` });
        const port = srv.address().port;
        // the fake server is on localhost, so skip the internal-IP check by pinging it directly
        const status = await s.statusPing('127.0.0.1', port, 'play.example.net');
        assert.ok(status.favicon.startsWith('data:image/png;base64,'));
        const lookup = { resolveSrv: async () => [], lookup: async () => [{ address: '93.184.216.34', family: 4 }] };
        const png = await s.fetchIcon('play.example.net', { lookup, ping: (ip, p, host) => s.statusPing('127.0.0.1', port, host) });
        const meta = await sharp(png).metadata();
        assert.strictEqual(meta.format, 'png');
        assert.strictEqual(meta.width, 64);
        srv.close();
        // no favicon -> null; junk favicon -> null
        const none = await s.fetchIcon('play.example.net', { lookup, ping: async () => ({ version: {} }) });
        assert.strictEqual(none, null);
        const junk = await s.fetchIcon('play.example.net', { lookup, ping: async () => ({ favicon: 'data:image/png;base64,PGh0bWw+' }) });
        assert.strictEqual(junk, null);
    });

    await test('icon cache remembers results and failures', async () => {
        let calls = 0;
        const get = s.iconCache({ fetcher: async () => { calls++; throw new Error('down'); } });
        assert.strictEqual(await get('a.example.net'), null);
        assert.strictEqual(await get('a.example.net'), null);
        assert.strictEqual(calls, 1);
    });

    if (failures) {
        console.error(`\n${failures} test(s) failed`);
        process.exit(1);
    }
    console.log('\nAll server tests passed');
}

main();
