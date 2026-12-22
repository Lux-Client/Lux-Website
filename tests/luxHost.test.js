/* Host World relay: host control line, player handshake routing, offline answers, replacing a world.
   Run with: node tests/luxHost.test.js */

const assert = require('assert');
const net = require('net');
const path = require('path');
const { Harness } = require('./luxcloudHarness');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function lines(socket) {
    const got = [];
    let buf = '';
    socket.on('data', (d) => {
        buf += d.toString('latin1');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
            got.push(buf.slice(0, i));
            buf = buf.slice(i + 1);
        }
    });
    return got;
}

async function waitFor(fn, ms = 3000) {
    const t = Date.now();
    while (Date.now() - t < ms) {
        const v = fn();
        if (v) return v;
        await sleep(20);
    }
    throw new Error('timeout');
}

function connect(port) {
    return new Promise((resolve, reject) => {
        const s = net.connect(port, '127.0.0.1', () => resolve(s));
        s.on('error', reject);
    });
}

async function main() {
    const h = new Harness();
    await h.start({ mount: () => {} });
    const conn = await h.pool.getConnection();
    await require(path.join(__dirname, '..', 'db_init_lux.js')).createLuxTables(conn);
    conn.release();
    const host = require(path.join(__dirname, '..', 'luxHost.js'));

    const players = { ['a'.repeat(64)]: { uuid: 'u1', name: 'Alice' }, ['b'.repeat(64)]: { uuid: 'u2', name: 'Bob' } };
    const relay = host.createRelay({ tokenPlayer: async (t) => players[t] || null });
    const port = await new Promise((r) => relay.listen(0, r));

    const handshake = (address, next) => host.packet(0, Buffer.concat([
        host.varInt(774), host.mcString(address), Buffer.from([0x63, 0xdd]), host.varInt(next)
    ]));

    let failures = 0;
    const test = async (name, fn) => {
        try {
            await fn();
            console.log(`ok - ${name}`);
        } catch (err) {
            failures++;
            console.error(`not ok - ${name}\n`, err);
        }
    };

    await test('address parsing', () => {
        assert.strictEqual(host.nameFromAddress('Alice.host.pluginhub.de.'), 'alice');
        assert.strictEqual(host.nameFromAddress('alice.host.pluginhub.de\0FML3\0'), 'alice');
        assert.strictEqual(host.nameFromAddress('evil.example.com'), null);
        assert.strictEqual(host.nameFromAddress('a.b.host.pluginhub.de'), null);
    });

    await test('bad token is refused', async () => {
        const s = await connect(port);
        const got = lines(s);
        s.write('LUXH nope 1\n');
        await waitFor(() => got.length);
        assert.ok(got[0].startsWith('ERR'));
        s.destroy();
    });

    let control;
    let ctl;
    await test('host gets its fixed address', async () => {
        control = await connect(port);
        ctl = lines(control);
        control.write(`LUXH ${'a'.repeat(64)} 1.43.14\n`);
        await waitFor(() => ctl.length);
        assert.strictEqual(ctl[0], 'OK alice.host.pluginhub.de');
        assert.strictEqual(relay.worlds().length, 1);
    });

    await test('player is piped to the host through a data connection', async () => {
        const player = await connect(port);
        const fromHost = [];
        player.on('data', (d) => fromHost.push(d));
        const hs = handshake('alice.host.pluginhub.de', 2);
        player.write(hs);
        player.write(Buffer.from('login-bytes'));
        const open = await waitFor(() => ctl.find((l) => l.startsWith('OPEN ')));
        const id = open.split(' ')[1];
        const data = await connect(port);
        const toHost = [];
        data.on('data', (d) => toHost.push(d));
        data.write(`LUXD ${id}\n`);
        await waitFor(() => Buffer.concat(toHost).length >= hs.length + 11);
        assert.ok(Buffer.concat(toHost).equals(Buffer.concat([hs, Buffer.from('login-bytes')])));
        data.write('hello from host');
        await waitFor(() => Buffer.concat(fromHost).toString() === 'hello from host');
        assert.strictEqual(relay.worlds()[0].players, 1);
        assert.ok(relay.total().in > 0 && relay.total().out > 0);
        player.destroy();
        await waitFor(() => relay.worlds()[0].players === 0);
        data.destroy();
    });

    await test('offline world: login is kicked with a message', async () => {
        const p = await connect(port);
        const got = [];
        p.on('data', (d) => got.push(d));
        p.write(handshake('bob.host.pluginhub.de', 2));
        await waitFor(() => Buffer.concat(got).toString().includes('not online'));
        p.destroy();
    });

    await test('offline world: server list shows it', async () => {
        const p = await connect(port);
        const got = [];
        p.on('data', (d) => got.push(d));
        p.write(Buffer.concat([handshake('bob.host.pluginhub.de', 1), host.packet(0, Buffer.alloc(0))]));
        await waitFor(() => Buffer.concat(got).toString().includes('Lux Host'));
        p.destroy();
    });

    await test('hosting again moves the address and closes the old world', async () => {
        const second = await connect(port);
        const got2 = lines(second);
        second.write(`LUXH ${'a'.repeat(64)} 1.43.14\n`);
        await waitFor(() => got2.length);
        assert.strictEqual(got2[0], 'OK alice.host.pluginhub.de');
        await waitFor(() => ctl.includes('BYE replaced'));
        assert.strictEqual(relay.worlds().length, 1);
        assert.ok(relay.closeWorld('Alice'));
        assert.strictEqual(relay.worlds().length, 0);
        second.destroy();
    });

    // The two ways in that also work behind a filter that only lets Minecraft traffic through.
    const loginStart = host.packet(0, Buffer.concat([host.mcString('LuxHost'), Buffer.alloc(16)]));
    const wrap = (line) => Buffer.concat([handshake(host.RELAY_ADDRESS, 2), loginStart, Buffer.from(line)]);
    const web = require('http').createServer((req, res) => res.end('web'));
    const io = new (require('socket.io').Server)(web); // shares the web server, like in server.js
    relay.attachWebSocket(web);
    await new Promise((r) => web.listen(0, '127.0.0.1', r));
    const { WebSocket, createWebSocketStream } = require('ws');
    const viaWs = async () => {
        const ws = new WebSocket(`ws://127.0.0.1:${web.address().port}${host.WS_PATH}`);
        await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
        const s = createWebSocketStream(ws);
        s.on('error', () => {});
        return s;
    };
    const ways = {
        'Minecraft login on the port': { open: () => connect(port), first: wrap },
        WebSocket: { open: viaWs, first: (l) => Buffer.from(l) },
    };
    for (const [name, way] of Object.entries(ways)) {
        await test(`host and data connection through: ${name}`, async () => {
            const c = await way.open();
            const got = lines(c);
            const first = way.first(`LUXH ${'b'.repeat(64)} 1.43.21\n`);
            for (let i = 0; i < first.length; i += 7) { // in small pieces
                c.write(first.slice(i, i + 7));
                await sleep(2);
            }
            await waitFor(() => got.length);
            assert.strictEqual(got[0], 'OK bob.host.pluginhub.de');
            const player = await connect(port);
            const back = [];
            player.on('data', (d) => back.push(d));
            player.write(handshake('bob.host.pluginhub.de', 2));
            const id = (await waitFor(() => got.find((l) => l.startsWith('OPEN ')))).split(' ')[1];
            const data = await way.open();
            let received = 0;
            data.on('data', (d) => { received += d.length; });
            data.write(way.first(`LUXD ${id}\n`));
            await waitFor(() => received > 0);
            const big = require('crypto').randomBytes(3 * 1024 * 1024);
            for (let i = 0; i < big.length; i += 16384) data.write(big.slice(i, i + 16384));
            await waitFor(() => back.reduce((a, b) => a + b.length, 0) === big.length, 10000);
            assert.ok(Buffer.concat(back).equals(big), 'bytes arrive unchanged');
            const before = received;
            player.write(big);
            await waitFor(() => received === before + big.length, 10000);
            player.destroy();
            await waitFor(() => relay.worlds()[0].players === 0);
            c.write('STOP\n');
            await waitFor(() => got.includes('BYE stopped'));
            assert.strictEqual(relay.worlds().length, 0);
        });
        await test(`bad token gets a readable answer through: ${name}`, async () => {
            const c = await way.open();
            const got = lines(c);
            c.write(way.first('LUXH nope 1\n'));
            await waitFor(() => got.length);
            assert.ok(got[0].startsWith('ERR'));
            c.destroy();
        });
    }
    await test('events for the admin panel, without tokens', () => {
        const text = JSON.stringify(relay.events());
        assert.ok(/Bob: world opened \(WebSocket, mod 1\.43\.21\)/.test(text), text);
        assert.ok(!text.includes('bbbbbbbb'));
    });
    io.close();
    web.close();

    await test('traffic is stored per hour', async () => {
        await relay.flush();
        const [rows] = await h.pool.query('SELECT * FROM lux_host_traffic');
        assert.strictEqual(rows.length, 1);
        assert.ok(Number(rows[0].bytes_in) > 0);
        assert.strictEqual(Number(rows[0].peak_players), 1);
    });

    relay.close();
    control.destroy();
    await h.stop();
    if (failures) {
        console.error(`\n${failures} test(s) failed`);
        process.exit(1);
    }
    console.log('\nAll host tests passed');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
