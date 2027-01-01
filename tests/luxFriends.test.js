/* Lux Client mod: friends, chat, invites, blocking and the admin social ban.
   Run with: node tests/luxFriends.test.js */

const assert = require('assert');
const path = require('path');
const { Harness } = require('./luxcloudHarness');

const ALICE = 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1';
const BOB = 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2';
const CAROL = 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0';
const DAVE = 'd4d4d4d4d4d4d4d4d4d4d4d4d4d4d4d4';

async function main() {
    const h = new Harness();
    let luxRouter;
    let friendsApi;
    const known = { Alice: ALICE, Bob: BOB, Carol: CAROL, Dave: DAVE };
    const hasJoined = async (name) => (known[name] ? { uuid: known[name], name } : null);
    await h.start({
        mount: (app) => {
            const createLuxRouter = require(path.join(__dirname, '..', 'server', 'routes', 'luxCosmetics.js'));
            luxRouter = createLuxRouter({ hasJoined, lookupName: async () => null, imageDir: path.join(h.storageRoot, 'lux-capes') });
            friendsApi = luxRouter.luxFriends;
            app.use('/api/lux', luxRouter);
        }
    });
    const conn = await h.pool.getConnection();
    await require(path.join(__dirname, '..', 'server', 'database', 'db_init_lux.js')).createLuxTables(conn);
    conn.release();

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

    const login = async (name) => {
        const start = await h.request({ method: 'POST', url: '/api/lux/auth/start', body: { name } });
        const fin = await h.request({ method: 'POST', url: '/api/lux/auth/finish', body: { serverId: start.body.serverId } });
        assert.strictEqual(fin.status, 200);
        return fin.body.token;
    };
    const api = (token, method, url, body) => h.request({ method, url: `/api/lux${url}`, body, token });

    const alice = await login('Alice');
    const bob = await login('Bob');
    const carol = await login('Carol');
    const dave = await login('Dave');

    await test('friend request by name, unknown names are refused', async () => {
        const unknown = await api(alice, 'POST', '/friends/request', { name: 'Nobody' });
        assert.strictEqual(unknown.status, 404);
        const self = await api(alice, 'POST', '/friends/request', { name: 'alice' });
        assert.strictEqual(self.status, 400);
        const r = await api(alice, 'POST', '/friends/request', { name: 'bob' });
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.body.friends, false);
        const bobView = await api(bob, 'GET', '/friends');
        assert.deepStrictEqual(bobView.body.incoming.map((i) => i.name), ['Alice']);
        const aliceView = await api(alice, 'GET', '/friends');
        assert.deepStrictEqual(aliceView.body.outgoing.map((i) => i.name), ['Bob']);
    });

    await test('accepting makes both friends, a request back counts as yes', async () => {
        const acc = await api(bob, 'POST', '/friends/accept', { uuid: ALICE });
        assert.strictEqual(acc.status, 200);
        const a = await api(alice, 'GET', '/friends');
        assert.deepStrictEqual(a.body.friends.map((f) => f.name), ['Bob']);
        assert.strictEqual(a.body.outgoing.length, 0);
        const again = await api(alice, 'POST', '/friends/request', { name: 'Bob' });
        assert.strictEqual(again.status, 409);
        await api(carol, 'POST', '/friends/request', { name: 'Alice' });
        const mutual = await api(alice, 'POST', '/friends/request', { name: 'Carol' });
        assert.strictEqual(mutual.body.friends, true);
    });

    await test('heartbeat shows online status and activity to friends only', async () => {
        await api(bob, 'POST', '/friends/poll', { kind: 'server', version: '1.21.11', server: 'Hypixel', address: 'mc.hypixel.net', since: 0 });
        const a = await api(alice, 'GET', '/friends');
        const b = a.body.friends.find((f) => f.name === 'Bob');
        assert.strictEqual(b.online, true);
        assert.deepStrictEqual(b.activity, {
            kind: 'server', version: '1.21.11', server: 'Hypixel', private: false, address: 'mc.hypixel.net', icon: '/api/lux/servers/icon/hypixel.net',
        });
        // a private server (no shared name) keeps its address hidden
        await api(bob, 'POST', '/friends/poll', { kind: 'server', version: '1.21.11', server: null, address: '10.0.0.5', since: 0 });
        const hidden = (await api(alice, 'GET', '/friends')).body.friends.find((f) => f.name === 'Bob');
        assert.ok(!('address' in hidden.activity), 'a private address is not shown to friends');
        assert.strictEqual(hidden.activity.private, true);
        assert.strictEqual(hidden.activity.server, null);
        await api(bob, 'POST', '/friends/poll', { kind: 'server', version: '1.21.11', server: 'Hypixel', address: 'mc.hypixel.net', since: 0 });
        const c = a.body.friends.find((f) => f.name === 'Carol');
        assert.strictEqual(c.online, false);
        // Dave is no friend and cannot read chats
        const no = await api(dave, 'GET', `/friends/messages/${BOB}`);
        assert.strictEqual(no.status, 403);
    });

    await test('launcher presence: online "in the launcher", game heartbeat wins, settings come back', async () => {
        const carolOf = async () => (await api(alice, 'GET', '/friends')).body.friends.find((f) => f.name === 'Carol');
        assert.strictEqual((await carolOf()).online, false);
        const pres = await api(carol, 'POST', '/friends/presence', {});
        assert.strictEqual(pres.status, 200);
        assert.strictEqual(pres.body.settings.status, 'online');
        let c = await carolOf();
        assert.strictEqual(c.online, true);
        assert.deepStrictEqual(c.activity, { kind: 'launcher', version: null, server: null });
        await api(carol, 'POST', '/friends/poll', { kind: 'menu', version: '1.21.11', since: 0 });
        await api(carol, 'POST', '/friends/presence', {});
        c = await carolOf();
        assert.strictEqual(c.activity.kind, 'menu', 'the game wins over the launcher');
        // status set in the launcher, sharing changed in the game at the same time: both stay
        await Promise.all([
            api(carol, 'POST', '/friends/settings', { status: 'away' }),
            api(carol, 'POST', '/friends/poll', { kind: 'menu', version: '1.21.11', shareServer: false, since: 0 }),
        ]);
        const st = (await api(carol, 'GET', '/friends/settings')).body;
        assert.strictEqual(st.status, 'away');
        assert.strictEqual(st.shareServer, false);
        assert.strictEqual((await carolOf()).status, 'away');
        await api(carol, 'POST', '/friends/settings', { status: 'invisible' });
        assert.strictEqual((await carolOf()).online, false, 'invisible also hides the launcher presence');
        await api(carol, 'POST', '/friends/settings', { status: 'online', shareServer: true });
    });

    await test('online number: only with the switch, off in the launcher also counts for the game', async () => {
        const has = (uuid) => friendsApi.onlineClients().some((c) => c.uuid === uuid);
        const poll = (extra) => api(dave, 'POST', '/friends/poll', { kind: 'menu', version: '1.21.11', since: 0, ...extra });
        await poll({});
        assert.strictEqual(has(DAVE), false, 'older mods without the switch are not counted');
        await poll({ stats: true });
        assert.deepStrictEqual(friendsApi.onlineClients().filter((c) => c.uuid === DAVE), [{ uuid: DAVE, name: 'Dave', version: '1.21.11', mod: null, since: friendsApi.onlineClients().find((c) => c.uuid === DAVE).since }]);
        await poll({ stats: false });
        assert.strictEqual(has(DAVE), false);
        await poll({ stats: true });
        await api(dave, 'POST', '/friends/presence', { analytics: false });
        assert.strictEqual(has(DAVE), false, 'switched off in the launcher: gone at once');
        await poll({ stats: true });
        assert.strictEqual(has(DAVE), false, 'and stays off without the launcher');
        await api(dave, 'POST', '/friends/presence', {});
        await poll({ stats: true });
        assert.strictEqual(has(DAVE), false, 'an old launcher does not switch it on again');
        await api(dave, 'POST', '/friends/presence', { analytics: true });
        await poll({ stats: true });
        assert.strictEqual(has(DAVE), true);
    });

    await test('server sharing: domains shown by default, raw IPs private, setting off keeps only big servers', async () => {
        const bobOf = async () => (await api(alice, 'GET', '/friends')).body.friends.find((f) => f.name === 'Bob').activity;
        const settings = await api(bob, 'GET', '/friends/settings');
        assert.deepStrictEqual(settings.body, { shareServer: true, requests: 'everyone', status: 'online' }, 'sharing is on by default');
        // an old mod sends no name for unknown servers - the server decides from the address
        let poll = await api(bob, 'POST', '/friends/poll', { kind: 'server', version: '1.21.11', server: null, address: 'Play.Example.net:25565', since: 0 });
        assert.strictEqual(poll.body.shareServer, true);
        let act = await bobOf();
        assert.strictEqual(act.server, 'play.example.net');
        assert.strictEqual(act.address, 'play.example.net');
        assert.strictEqual(act.icon, '/api/lux/servers/icon/play.example.net');
        // other port stays in the address
        await api(bob, 'POST', '/friends/poll', { kind: 'server', address: 'play.example.net:25570', since: 0 });
        assert.strictEqual((await bobOf()).address, 'play.example.net:25570');
        // raw IPs and LAN names are always private, even when sharing is on
        for (const address of ['203.0.113.7', '203.0.113.7:25570', '[2001:db8::1]:25565', 'localhost', 'minecraft', 'srv.fritz.box.local']) {
            await api(bob, 'POST', '/friends/poll', { kind: 'server', server: address, address, since: 0 });
            act = await bobOf();
            assert.strictEqual(act.private, true, address);
            assert.strictEqual(act.server, null, address);
            assert.ok(!('address' in act), address);
        }
        // hosting services for private servers are not big servers
        await api(bob, 'POST', '/friends/poll', { kind: 'server', address: 'bobsworld.aternos.me', since: 0 });
        assert.strictEqual((await bobOf()).server, 'bobsworld.aternos.me');
        // turn sharing off in the launcher: domains become private, big servers stay
        const off = await api(bob, 'POST', '/friends/settings', { shareServer: false });
        assert.strictEqual(off.body.shareServer, false);
        act = await bobOf();
        assert.strictEqual(act.private, true, 'applies right away');
        poll = await api(bob, 'POST', '/friends/poll', { kind: 'server', server: 'play.example.net', address: 'play.example.net', since: 0 });
        assert.strictEqual(poll.body.shareServer, false, 'the mod learns the launcher setting');
        assert.strictEqual((await bobOf()).private, true, 'a name sent by the mod is ignored');
        for (const [address, name] of [['donutsmp.net', 'DonutSMP'], ['play.hugosmp.net', 'HugoSMP'], ['play.mccisland.net', 'MCC Island'], ['GommeHD.net', 'GommeHD'], ['hypixel.net', 'Hypixel']]) {
            await api(bob, 'POST', '/friends/poll', { kind: 'server', address, since: 0 });
            act = await bobOf();
            assert.strictEqual(act.server, name, address);
            assert.strictEqual(act.private, false, address);
        }
        // the mod toggles it back on in the game
        poll = await api(bob, 'POST', '/friends/poll', { kind: 'server', address: 'play.example.net', shareServer: true, since: 0 });
        assert.strictEqual(poll.body.shareServer, true);
        assert.strictEqual((await bobOf()).server, 'play.example.net');
        assert.strictEqual((await api(bob, 'GET', '/friends/settings')).body.shareServer, true);
        assert.strictEqual((await api(bob, 'GET', '/friends')).body.settings.shareServer, true);
        const bad = await api(bob, 'POST', '/friends/settings', { shareServer: 'yes' });
        assert.strictEqual(bad.status, 400);
        // the profile shows the same
        const prof = await api(alice, 'GET', `/friends/profile/${BOB}`);
        assert.strictEqual(prof.body.activity.server, 'play.example.net');
        // icons only for big servers or hosts someone shares right now
        const unknownIcon = await h.request({ method: 'GET', url: '/api/lux/servers/icon/internal.example.org' });
        assert.strictEqual(unknownIcon.status, 404);
        await api(bob, 'POST', '/friends/poll', { kind: 'server', server: 'Hypixel', address: 'mc.hypixel.net', since: 0 });
    });

    await test('messages: only between friends, unread counts, delivered by the heartbeat', async () => {
        const first = await api(alice, 'POST', '/friends/poll', { kind: 'menu', since: 0 });
        const since = first.body.lastId;
        const sent = await api(bob, 'POST', `/friends/messages/${ALICE}`, { text: 'hi Alice §cred' });
        assert.strictEqual(sent.status, 200);
        assert.strictEqual(sent.body.message.text, 'hi Alice red', 'formatting codes are removed');
        const poll = await api(alice, 'POST', '/friends/poll', { kind: 'menu', since });
        assert.strictEqual(poll.body.messages.length, 1);
        assert.strictEqual(poll.body.messages[0].from, BOB);
        assert.strictEqual(poll.body.unread, 1);
        const list = await api(alice, 'GET', '/friends');
        assert.strictEqual(list.body.friends.find((f) => f.name === 'Bob').unread, 1);
        const chat = await api(alice, 'GET', `/friends/messages/${BOB}`);
        assert.strictEqual(chat.body.messages.length, 1);
        assert.ok(chat.body.messages[0].at > 0);
        const after = await api(alice, 'POST', '/friends/poll', { kind: 'menu', since: poll.body.lastId });
        assert.strictEqual(after.body.unread, 0, 'opening the chat marks it read');
        const stranger = await api(dave, 'POST', `/friends/messages/${ALICE}`, { text: 'hey' });
        assert.strictEqual(stranger.status, 403);
        const long = await api(bob, 'POST', `/friends/messages/${ALICE}`, { text: 'x'.repeat(501) });
        assert.strictEqual(long.status, 400);
    });

    await test('invites only from a server and expire when the sender leaves it', async () => {
        const fromMenu = await api(alice, 'POST', `/friends/invite/${BOB}`, {});
        assert.strictEqual(fromMenu.status, 400);
        await api(bob, 'POST', '/friends/poll', { kind: 'server', server: 'GommeHD', address: 'gommehd.net', since: 0 });
        const inv = await api(bob, 'POST', `/friends/invite/${ALICE}`, {});
        assert.strictEqual(inv.status, 200);
        assert.strictEqual(inv.body.message.kind, 'invite');
        assert.strictEqual(inv.body.message.server, 'GommeHD');
        let chat = await api(alice, 'GET', `/friends/messages/${BOB}`);
        let last = chat.body.messages[chat.body.messages.length - 1];
        assert.strictEqual(last.active, true);
        assert.strictEqual(last.address, 'gommehd.net');
        await api(bob, 'POST', '/friends/poll', { kind: 'menu', since: 0 });
        chat = await api(alice, 'GET', `/friends/messages/${BOB}`);
        last = chat.body.messages[chat.body.messages.length - 1];
        assert.strictEqual(last.active, false, 'sender left the server');
        // coming back later does not revive the old invite
        await api(bob, 'POST', '/friends/poll', { kind: 'server', server: 'GommeHD', address: 'gommehd.net', since: 0 });
        chat = await api(alice, 'GET', `/friends/messages/${BOB}`);
        last = chat.body.messages[chat.body.messages.length - 1];
        assert.strictEqual(last.active, false);
    });

    await test('Host World invites only to the own address while it is online', async () => {
        const foreign = await api(bob, 'POST', `/friends/invite/${ALICE}`, { hostAddress: 'alice.host.pluginhub.de' });
        assert.strictEqual(foreign.status, 400);
        const offline = await api(bob, 'POST', `/friends/invite/${ALICE}`, { hostAddress: 'bob.host.pluginhub.de' });
        assert.strictEqual(offline.status, 400, 'world not online');
    });

    await test('profile card shows stats and the friendship state', async () => {
        const self = await api(alice, 'GET', `/friends/profile/${ALICE}`);
        assert.strictEqual(self.status, 200);
        assert.strictEqual(self.body.friend, 'self');
        assert.strictEqual(self.body.name, 'Alice');
        const other = await api(alice, 'GET', `/friends/profile/${BOB}`);
        assert.strictEqual(other.status, 200);
        assert.strictEqual(other.body.name, 'Bob');
        assert.ok(['friend', 'none', 'outgoing', 'incoming'].includes(other.body.friend), other.body.friend);
        assert.strictEqual(typeof other.body.playtimeMs, 'number');
        const missing = await api(alice, 'GET', '/friends/profile/0123456789abcdef0123456789abcdef');
        assert.strictEqual(missing.status, 404);
    });

    await test('mute is remembered, block ends the friendship and stops requests', async () => {
        await api(alice, 'POST', '/friends/mute', { uuid: CAROL, muted: true });
        let a = await api(alice, 'GET', '/friends');
        assert.strictEqual(a.body.friends.find((f) => f.name === 'Carol').muted, true);
        await api(alice, 'POST', '/friends/mute', { uuid: CAROL, muted: false });
        a = await api(alice, 'GET', '/friends');
        assert.strictEqual(a.body.friends.find((f) => f.name === 'Carol').muted, false);

        const blk = await api(alice, 'POST', '/friends/block', { uuid: CAROL });
        assert.strictEqual(blk.status, 200);
        a = await api(alice, 'GET', '/friends');
        assert.ok(!a.body.friends.some((f) => f.name === 'Carol'));
        assert.deepStrictEqual(a.body.blocked.map((b) => b.name), ['Carol']);
        const req = await api(carol, 'POST', '/friends/request', { name: 'Alice' });
        assert.strictEqual(req.status, 403);
        const msg = await api(carol, 'POST', `/friends/messages/${ALICE}`, { text: 'hey' });
        assert.strictEqual(msg.status, 403);
        await api(alice, 'POST', '/friends/unblock', { uuid: CAROL });
        const req2 = await api(carol, 'POST', '/friends/request', { name: 'Alice' });
        assert.strictEqual(req2.status, 200);
        const dec = await api(alice, 'POST', '/friends/decline', { uuid: CAROL });
        assert.strictEqual(dec.status, 200);
        a = await api(alice, 'GET', '/friends');
        assert.strictEqual(a.body.incoming.length, 0);
    });

    await test('admins can ban a player from friends and chat', async () => {
        const adminId = await h.createUser({ googleId: 'g-admin', username: 'boss' });
        await h.pool.query("UPDATE users SET role = 'admin' WHERE id = ?", [adminId]);
        const denied = await h.request({ method: 'POST', url: `/api/lux/admin/players/${BOB}/social-ban`, body: {} });
        assert.strictEqual(denied.status, 403);
        h.setSessionUser({ id: adminId, username: 'boss', role: 'admin' });
        const ban = await h.request({ method: 'POST', url: `/api/lux/admin/players/${BOB}/social-ban`, body: { reason: 'Spam' } });
        assert.strictEqual(ban.status, 200);
        const panel = await h.request({ url: `/api/lux/admin/players/${BOB}` });
        assert.strictEqual(panel.body.socialBan.reason, 'Spam');
        const bans = await h.request({ url: '/api/lux/admin/social-bans' });
        assert.deepStrictEqual(bans.body.bans.map((b) => b.name), ['Bob']);

        const view = await api(bob, 'GET', '/friends');
        assert.strictEqual(view.body.banned, true);
        const send = await api(bob, 'POST', `/friends/messages/${ALICE}`, { text: 'hi' });
        assert.strictEqual(send.status, 403);
        const toBob = await api(alice, 'POST', `/friends/messages/${BOB}`, { text: 'hi' });
        assert.strictEqual(toBob.status, 403);
        const a = await api(alice, 'GET', '/friends');
        assert.strictEqual(a.body.friends.find((f) => f.name === 'Bob').online, false, 'banned players look offline');

        const unban = await h.request({ method: 'DELETE', url: `/api/lux/admin/players/${BOB}/social-ban` });
        assert.strictEqual(unban.status, 200);
        h.setSessionUser(null);
        await new Promise((r) => setTimeout(r, 1100)); // one message per second
        const back = await api(bob, 'POST', `/friends/messages/${ALICE}`, { text: 'back' });
        assert.strictEqual(back.status, 200);
    });

    const sharp = require('sharp');
    const base = () => `http://127.0.0.1:${h.server.address().port}/api/lux`;
    const upload = async (token, buf, type = 'application/octet-stream') => {
        const r = await fetch(`${base()}/friends/images`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': type }, body: buf });
        return { status: r.status, body: await r.json().catch(() => null) };
    };
    const getImage = async (token, id, size) => fetch(`${base()}/friends/images/${id}${size ? `?size=${size}` : ''}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
    });
    const wait = () => new Promise((r) => setTimeout(r, 1100));

    await test('pictures: only real PNG/JPEG/WebP, re-encoded to WebP without metadata', async () => {
        const png = await sharp({ create: { width: 300, height: 200, channels: 4, background: '#ff0000' } })
            .png().withMetadata({ exif: { IFD0: { ImageDescription: 'secret-gps-here' } } }).toBuffer();
        const up = await upload(alice, png, 'image/png');
        assert.strictEqual(up.status, 200, JSON.stringify(up.body));
        assert.match(up.body.id, /^[0-9a-f]{32}$/);
        assert.strictEqual(up.body.w, 300);
        assert.ok(up.body.tw <= 480);

        const html = Buffer.from('<html><script>alert(1)</script></html>'.padEnd(64, ' '));
        assert.strictEqual((await upload(alice, html, 'image/png')).status, 400);
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>');
        assert.strictEqual((await upload(alice, svg)).status, 400);
        const gif = await sharp({ create: { width: 10, height: 10, channels: 3, background: '#000' } }).gif().toBuffer();
        assert.strictEqual((await upload(alice, gif)).status, 400, 'GIF is not allowed');
        // decompression bomb: header claims 30000 x 30000 pixels
        const bomb = Buffer.from(png);
        bomb.writeUInt32BE(30000, 16);
        bomb.writeUInt32BE(30000, 20);
        bomb.writeUInt32BE(require('zlib').crc32(bomb.subarray(12, 29)) >>> 0, 29);
        const b = await upload(alice, bomb);
        assert.strictEqual(b.status, 400);
        // PNG header, but broken data after it
        const broken = Buffer.concat([png.slice(0, 40), Buffer.alloc(200, 0x41)]);
        assert.strictEqual((await upload(alice, broken)).status, 400);
        // JPEG bytes claiming nothing - a JPEG with a PHP/HTML tail is decoded and re-encoded, the tail is gone
        const jpeg = Buffer.concat([await sharp({ create: { width: 64, height: 64, channels: 3, background: '#00f' } }).jpeg().toBuffer(), Buffer.from('<?php system($_GET[1]); ?>')]);
        const j = await upload(alice, jpeg);
        assert.strictEqual(j.status, 200);

        // not sent yet: nobody but the owner may load it
        assert.strictEqual((await getImage(bob, up.body.id)).status, 404);
        const send = await api(alice, 'POST', `/friends/messages/${BOB}`, { text: '', images: [up.body.id, j.body.id] });
        assert.strictEqual(send.status, 200, JSON.stringify(send.body));
        assert.strictEqual(send.body.message.images.length, 2);
        assert.strictEqual(send.body.message.text, '[2 Bilder]', 'older mods see a placeholder');
        assert.strictEqual(send.body.message.caption, '');

        const r = await getImage(bob, up.body.id);
        assert.strictEqual(r.status, 200);
        assert.strictEqual(r.headers.get('content-type'), 'image/webp');
        assert.strictEqual(r.headers.get('x-content-type-options'), 'nosniff');
        assert.strictEqual(r.headers.get('cross-origin-resource-policy'), 'cross-origin');
        assert.match(r.headers.get('content-security-policy'), /sandbox/);
        const served = Buffer.from(await r.arrayBuffer());
        assert.strictEqual(served.toString('latin1', 8, 12), 'WEBP');
        assert.ok(!served.includes(Buffer.from('secret-gps-here')), 'metadata is stripped');
        const meta = await sharp(served).metadata();
        assert.ok(!meta.exif && !meta.xmp && !meta.icc, 'no exif/xmp/icc');
        const jr = Buffer.from(await (await getImage(bob, j.body.id)).arrayBuffer());
        assert.ok(!jr.includes(Buffer.from('<?php')), 'appended data is gone');
        assert.strictEqual((await getImage(bob, up.body.id, 'thumb')).status, 200);
        // strangers and missing tokens get nothing
        assert.strictEqual((await getImage(dave, up.body.id)).status, 404);
        assert.strictEqual((await getImage(null, up.body.id)).status, 401);

        // the chat shows them too, and a picture can only be sent once
        const chat = await api(bob, 'GET', `/friends/messages/${ALICE}`);
        assert.strictEqual(chat.body.messages.at(-1).images.length, 2);
        await wait();
        const again = await api(alice, 'POST', `/friends/messages/${BOB}`, { images: [up.body.id] });
        assert.strictEqual(again.status, 400);
    });

    await test('pictures: at most 4 per message, only own uploads', async () => {
        const small = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#0f0' } }).webp().toBuffer();
        const ids = [];
        for (let i = 0; i < 5; i++) ids.push((await upload(alice, small)).body.id);
        await wait();
        const five = await api(alice, 'POST', `/friends/messages/${BOB}`, { images: ids });
        assert.strictEqual(five.status, 400);
        const bobImg = (await upload(bob, small)).body.id;
        const foreign = await api(alice, 'POST', `/friends/messages/${BOB}`, { images: [bobImg] });
        assert.strictEqual(foreign.status, 400, 'cannot send someone else\'s upload');
        const bad = await api(alice, 'POST', `/friends/messages/${BOB}`, { images: ['../../etc/passwd'] });
        assert.strictEqual(bad.status, 400);
        const four = await api(alice, 'POST', `/friends/messages/${BOB}`, { text: 'look', images: ids.slice(0, 4) });
        assert.strictEqual(four.status, 200, JSON.stringify(four.body));
        assert.strictEqual(four.body.message.text, 'look');
        assert.strictEqual(four.body.message.caption, 'look');
    });

    await test('profile of a friend, not of strangers', async () => {
        const p = await api(alice, 'GET', `/friends/profile/${BOB}`);
        assert.strictEqual(p.status, 200, JSON.stringify(p.body));
        assert.strictEqual(p.body.name, 'Bob');
        assert.ok(p.body.friendsSince > 0);
        assert.ok(p.body.messages >= 2);
        const stranger = await api(dave, 'GET', `/friends/profile/${BOB}`);
        assert.strictEqual(stranger.status, 200, 'the public card is for everybody');
        for (const k of ['activity', 'online', 'status', 'lastSeen', 'friendsSince', 'friendCount', 'mutualFriends', 'messages', 'muted']) {
            assert.ok(!(k in stranger.body), `${k} only for friends`);
        }
    });

    await test('friend cap on both sides', async () => {
        const { MAX_FRIENDS } = require(path.join(__dirname, '..', 'server', 'lux', 'luxFriends.js'));
        const overview = await api(dave, 'GET', '/friends');
        assert.strictEqual(overview.body.limit, MAX_FRIENDS);
        for (let i = 0; i < MAX_FRIENDS; i++) {
            const fake = `e${String(i).padStart(31, '0')}`;
            await h.pool.query('INSERT INTO lux_friends (a_uuid, b_uuid, created_at) VALUES (?, ?, ?) RETURNING a_uuid', [DAVE < fake ? DAVE : fake, DAVE < fake ? fake : DAVE, 1]);
        }
        const mine = await api(dave, 'POST', '/friends/request', { name: 'Alice' });
        assert.strictEqual(mine.status, 409);
        assert.match(mine.body.error, /maximum/);
        const theirs = await api(alice, 'POST', '/friends/request', { name: 'Dave' });
        assert.strictEqual(theirs.status, 409);
        await h.pool.query('DELETE FROM lux_friends WHERE a_uuid LIKE ? OR b_uuid LIKE ?', ['e%', 'e%']);
    });

    await test('unsent pictures are cleaned up', async () => {
        const small = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#00f' } }).png().toBuffer();
        const id = (await upload(bob, small)).body.id;
        await h.pool.query('UPDATE lux_chat_images SET created_at = 1 WHERE id = ?', [id]);
        const [rows] = await h.pool.query('SELECT id FROM lux_chat_images WHERE id = ?', [id]);
        assert.strictEqual(rows.length, 1);
        await friendsApi.cleanImages(Date.now());
        const [after] = await h.pool.query('SELECT id FROM lux_chat_images WHERE id = ?', [id]);
        assert.strictEqual(after.length, 0);
    });

    // ---------------------------------------------------------------- chat extras (Dec 2026)

    /** IMA ADPCM "LUXV" like the mod and launcher write it. */
    const STEPS = [7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767];
    const IDX = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];
    const luxv = (seconds, rate = 16000) => {
        const n = Math.round(seconds * rate);
        const out = Buffer.alloc(16 + Math.ceil(n / 2));
        out.write('LUXV', 0, 'latin1');
        out[4] = 1;
        out.writeUInt32LE(rate, 8);
        out.writeUInt32LE(n, 12);
        let pred = 0;
        let index = 0;
        for (let i = 0; i < n; i++) {
            const sample = Math.round(Math.sin(i / 8) * 8000 * (i / n));
            const step = STEPS[index];
            let diff = sample - pred;
            let code = 0;
            if (diff < 0) { code = 8; diff = -diff; }
            let delta = step >> 3;
            if (diff >= step) { code |= 4; diff -= step; delta += step; }
            if (diff >= step >> 1) { code |= 2; diff -= step >> 1; delta += step >> 1; }
            if (diff >= step >> 2) { code |= 1; delta += step >> 2; }
            pred += code & 8 ? -delta : delta;
            pred = Math.max(-32768, Math.min(32767, pred));
            index = Math.max(0, Math.min(88, index + IDX[code]));
            out[16 + (i >> 1)] |= i & 1 ? code << 4 : code;
        }
        return out;
    };
    const uploadVoice = async (token, buf) => {
        const r = await fetch(`${base()}/friends/voice`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body: buf });
        return { status: r.status, body: await r.json().catch(() => null) };
    };

    // Alice and Carol are friends again for the next tests (blocked earlier).
    await h.pool.query('DELETE FROM lux_blocks WHERE uuid = ? OR blocked_uuid = ?', [ALICE, ALICE]);
    await h.pool.query('INSERT INTO lux_friends (a_uuid, b_uuid, created_at) VALUES (?, ?, ?) ON CONFLICT (a_uuid, b_uuid) DO NOTHING RETURNING a_uuid', [ALICE < CAROL ? ALICE : CAROL, ALICE < CAROL ? CAROL : ALICE, 1]);

    await test('voice messages: checked, max 5 minutes, only for the chat partners', async () => {
        const { checkVoice } = require(path.join(__dirname, '..', 'server', 'lux', 'luxFriends.js'));
        const info = checkVoice(luxv(2));
        assert.strictEqual(info.ms, 2000);
        assert.strictEqual(info.wave.length, 40);
        assert.ok(info.wave.at(-1) > info.wave[0], 'louder towards the end');
        assert.strictEqual((await uploadVoice(alice, Buffer.from('RIFF0000WAVEfmt nothing here'))).status, 400);
        const cut = luxv(1).subarray(0, 100);
        assert.strictEqual((await uploadVoice(alice, cut)).status, 400, 'length must match');
        const long = luxv(1);
        long.writeUInt32LE(16000 * 301, 12);
        assert.strictEqual((await uploadVoice(alice, long)).status, 400, 'over 5 minutes');
        const up = await uploadVoice(alice, luxv(1.5));
        assert.strictEqual(up.status, 200, JSON.stringify(up.body));
        await wait();
        const mixed = await api(alice, 'POST', `/friends/messages/${BOB}`, { voice: up.body.id, text: 'hi' });
        assert.strictEqual(mixed.status, 400);
        const sent = await api(alice, 'POST', `/friends/messages/${BOB}`, { voice: up.body.id });
        assert.strictEqual(sent.status, 200, JSON.stringify(sent.body));
        assert.strictEqual(sent.body.message.voice.ms, 1500);
        assert.strictEqual(sent.body.message.text, '[Voice message]');
        const get = (token) => fetch(`${base()}/friends/voice/${up.body.id}`, { headers: { Authorization: `Bearer ${token}` } });
        const forBob = await get(bob);
        assert.strictEqual(forBob.status, 200);
        assert.strictEqual(Buffer.from(await forBob.arrayBuffer()).toString('latin1', 0, 4), 'LUXV');
        assert.strictEqual((await get(dave)).status, 404);
    });

    await test('edit and delete own messages, the other side sees it in the chat state', async () => {
        await wait();
        const first = await api(bob, 'GET', `/friends/chat/${ALICE}?after=0&changes=0`);
        assert.strictEqual(first.status, 200, JSON.stringify(first.body));
        const since = first.body.now;
        const lastId = first.body.messages.at(-1).id;
        const msg = await api(alice, 'POST', `/friends/messages/${BOB}`, { text: 'helo' });
        assert.strictEqual(msg.status, 200, JSON.stringify(msg.body));
        const id = msg.body.message.id;
        assert.strictEqual((await api(bob, 'POST', `/friends/message/${id}/edit`, { text: 'hacked' })).status, 404, 'only own messages');
        const ed = await api(alice, 'POST', `/friends/message/${id}/edit`, { text: 'hello' });
        assert.strictEqual(ed.status, 200, JSON.stringify(ed.body));
        assert.ok(ed.body.message.edited > 0);
        assert.strictEqual(ed.body.message.text, 'hello');
        const st = await api(bob, 'GET', `/friends/chat/${ALICE}?after=${lastId}&changes=${since}`);
        assert.ok(st.body.messages.some((m) => m.id === id));
        assert.ok(st.body.edited.some((m) => m.id === id && m.text === 'hello' && m.edited > 0));
        await wait();
        const del = await api(alice, 'POST', `/friends/message/${id}/delete`);
        assert.strictEqual(del.status, 200);
        const st2 = await api(bob, 'GET', `/friends/chat/${ALICE}?after=${id}&changes=${st.body.now}`);
        assert.deepStrictEqual(st2.body.deleted, [id]);
        const chat = await api(bob, 'GET', `/friends/messages/${ALICE}`);
        assert.ok(!chat.body.messages.some((m) => m.id === id), 'gone for both');
    });

    await test('read ticks and typing indicator', async () => {
        await wait();
        const msg = await api(alice, 'POST', `/friends/messages/${BOB}`, { text: 'are you there' });
        const id = msg.body.message.id;
        let st = await api(alice, 'GET', `/friends/chat/${BOB}?after=${id}`);
        assert.ok(st.body.readUpTo < id, 'not read yet');
        await api(bob, 'POST', '/friends/poll', { kind: 'menu', version: '1.21.11' });
        await api(bob, 'POST', `/friends/typing/${ALICE}`);
        st = await api(alice, 'GET', `/friends/chat/${BOB}?after=${id}`);
        assert.strictEqual(st.body.typing, true);
        await api(bob, 'GET', `/friends/chat/${ALICE}?after=${id}&seen=1`);
        st = await api(alice, 'GET', `/friends/chat/${BOB}?after=${id}`);
        assert.strictEqual(st.body.readUpTo, id);
        assert.strictEqual((await api(dave, 'POST', `/friends/typing/${ALICE}`)).status, 403, 'only friends');
    });

    await test('spam: the same text again and again is refused', async () => {
        await wait();
        assert.strictEqual((await api(carol, 'POST', `/friends/messages/${ALICE}`, { text: 'BUY NOW' })).status, 200);
        await wait();
        assert.strictEqual((await api(carol, 'POST', `/friends/messages/${ALICE}`, { text: 'buy  now' })).status, 200);
        await wait();
        const third = await api(carol, 'POST', `/friends/messages/${ALICE}`, { text: 'BUY NOW' });
        assert.strictEqual(third.status, 429);
    });

    await test('status: away is shown, invisible looks offline', async () => {
        await api(bob, 'POST', '/friends/poll', { kind: 'menu', version: '1.21.11' });
        const set = await api(bob, 'POST', '/friends/settings', { status: 'away' });
        assert.strictEqual(set.body.status, 'away');
        let a = await api(alice, 'GET', '/friends');
        assert.strictEqual(a.body.friends.find((f) => f.name === 'Bob').status, 'away');
        await api(bob, 'POST', '/friends/poll', { kind: 'menu', version: '1.21.11', status: 'invisible' });
        a = await api(alice, 'GET', '/friends');
        const b = a.body.friends.find((f) => f.name === 'Bob');
        assert.strictEqual(b.online, false);
        assert.strictEqual(b.status, 'offline');
        assert.strictEqual((await api(bob, 'POST', '/friends/settings', { status: 'sleeping' })).status, 400);
        await api(bob, 'POST', '/friends/settings', { status: 'online' });
    });

    await test('who may send requests: nobody, friends of friends, everyone', async () => {
        // Carol is friends with Alice; Dave knows nobody.
        await api(carol, 'POST', '/friends/settings', { requests: 'nobody' });
        const no = await api(dave, 'POST', '/friends/request', { name: 'Carol' });
        assert.strictEqual(no.status, 403);
        assert.match(no.body.error, /does not accept/);
        await api(carol, 'POST', '/friends/settings', { requests: 'friends_of_friends' });
        assert.strictEqual((await api(dave, 'POST', '/friends/request', { name: 'Carol' })).status, 403);
        const fof = await api(bob, 'POST', '/friends/request', { name: 'Carol' });
        assert.strictEqual(fof.status, 200, 'Bob and Carol share Alice');
        await api(bob, 'POST', '/friends/cancel', { uuid: CAROL });
        await api(carol, 'POST', '/friends/settings', { requests: 'everyone' });
        const overview = await api(carol, 'GET', '/friends');
        assert.strictEqual(overview.body.settings.requests, 'everyone');
        assert.strictEqual(overview.body.maxRequests, 2500);
    });

    await test('at most 2500 open requests per player', async () => {
        const { MAX_INCOMING } = require(path.join(__dirname, '..', 'server', 'lux', 'luxFriends.js'));
        const rows = [];
        for (let i = 0; i < MAX_INCOMING; i++) rows.push(`f${String(i).padStart(31, '0')}`);
        for (const r of rows) await h.pool.query('INSERT INTO lux_friend_requests (from_uuid, to_uuid, created_at) VALUES (?, ?, ?) RETURNING from_uuid', [r, CAROL, 1]);
        const full = await api(dave, 'POST', '/friends/request', { name: 'Carol' });
        assert.strictEqual(full.status, 429);
        assert.match(full.body.error, /too many open friend requests/);
        await h.pool.query('DELETE FROM lux_friend_requests WHERE from_uuid LIKE ?', ['f%']);
    });

    await test('reports: only players you are in contact with, chat snapshot, admin inbox', async () => {
        const stranger = await api(dave, 'POST', '/friends/report', { uuid: ALICE, reason: 'spam' });
        assert.strictEqual(stranger.status, 403);
        const bad = await api(alice, 'POST', '/friends/report', { uuid: CAROL, reason: 'because' });
        assert.strictEqual(bad.status, 400);
        const r = await api(alice, 'POST', '/friends/report', { uuid: CAROL, reason: 'spam', details: 'keeps advertising' });
        assert.strictEqual(r.status, 200, JSON.stringify(r.body));
        const again = await api(alice, 'POST', '/friends/report', { uuid: CAROL, reason: 'spam' });
        assert.strictEqual(again.status, 409);
        const [rows] = await h.pool.query('SELECT messages FROM lux_reports WHERE id = ?', [r.body.id]);
        assert.ok(JSON.parse(rows[0].messages).some((m) => /buy/i.test(m.text)), 'snapshot holds the chat');
        h.setSessionUser(null);
        assert.ok((await h.request({ url: '/api/lux/admin/friend-reports' })).status >= 401, 'not without admin');
        const adminId = await h.createUser({ googleId: 'g-admin-reports', username: 'mod' });
        await h.pool.query("UPDATE users SET role = 'admin' WHERE id = ?", [adminId]);
        h.setSessionUser({ id: adminId, username: 'mod', role: 'admin' });
        const inbox = await h.request({ url: '/api/lux/admin/friend-reports' });
        assert.strictEqual(inbox.status, 200, JSON.stringify(inbox.body));
        assert.strictEqual(inbox.body.open, 1);
        assert.strictEqual(inbox.body.reports[0].reported.name, 'Carol');
        assert.strictEqual(inbox.body.reports[0].reporter.name, 'Alice');
        const done = await h.request({ method: 'POST', url: `/api/lux/admin/friend-reports/${r.body.id}`, body: { status: 'resolved', note: 'warned' } });
        assert.strictEqual(done.status, 200);
        const after = await h.request({ url: '/api/lux/admin/friend-reports' });
        assert.strictEqual(after.body.open, 0);
        h.setSessionUser(null);
    });

    await test('removing a friend', async () => {
        const r = await api(alice, 'POST', '/friends/remove', { uuid: BOB });
        assert.strictEqual(r.status, 200);
        const a = await api(alice, 'GET', '/friends');
        assert.ok(!a.body.friends.some((f) => f.name === 'Bob'));
        const msg = await api(bob, 'POST', `/friends/messages/${ALICE}`, { text: 'still there?' });
        assert.strictEqual(msg.status, 403);
    });

    await h.stop();
    if (failures) {
        console.error(`\n${failures} test(s) failed`);
        process.exit(1);
    }
    console.log('\nAll friend tests passed');
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
