/* Lux Client mod cosmetics + cape marketplace with admin review.
   Run with: node tests/luxCosmetics.test.js */

const assert = require('assert');
const path = require('path');
const { Harness } = require('./luxcloudHarness');

const ALICE = 'a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1';
const BOB = 'b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2';
const WINNER = 'c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3c3';

async function png(color, w = 64, h = 32) {
    const sharp = require('sharp');
    return sharp({ create: { width: w, height: h, channels: 4, background: color } }).png().toBuffer();
}

async function main() {
    const h = new Harness();
    const skinPng = await png('#336699', 64, 64);
    // Mojang says yes for every name it knows.
    const known = { Alice: ALICE, Bob: BOB, Carol: 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0' };
    const hasJoined = async (name) => (known[name] ? { uuid: known[name], name } : null);

    let luxRouter;
    await h.start({
        mount: (app) => {
            const createLuxRouter = require(path.join(__dirname, '..', 'server', 'routes', 'luxCosmetics.js'));
            const lookupName = async (name) => (name.toLowerCase() === 'winner' ? { uuid: WINNER, name: 'Winner' } : null);
            const fetchSkin = async (name) => (name.toLowerCase() === 'alice' ? { png: skinPng, slim: true, name: 'Alice' } : null);
            luxRouter = createLuxRouter({ hasJoined, lookupName, fetchSkin, imageDir: path.join(h.storageRoot, 'lux-capes') });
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
        assert.strictEqual(start.status, 200);
        const fin = await h.request({ method: 'POST', url: '/api/lux/auth/finish', body: { serverId: start.body.serverId } });
        return fin;
    };

    const uploaderId = await h.createUser({ googleId: 'g-up', username: 'capemaker' });
    const adminId = await h.createUser({ googleId: 'g-admin', username: 'boss' });
    await h.pool.query("UPDATE users SET role = 'admin' WHERE id = ?", [adminId]);
    const uploader = { id: uploaderId, username: 'capemaker', role: 'user' };
    const admin = { id: adminId, username: 'boss', role: 'admin' };

    let alice;
    let bob;
    let capeId;
    let marketHash;
    let ownHash;

    await test('mod sign-in needs a Mojang confirmation', async () => {
        const bad = await login('Mallory');
        assert.strictEqual(bad.status, 403);
        const a = await login('Alice');
        assert.strictEqual(a.status, 200);
        assert.strictEqual(a.body.uuid, ALICE);
        alice = a.body.token;
        bob = (await login('Bob')).body.token;
        const me = await h.request({ url: '/api/lux/me', token: alice });
        assert.strictEqual(me.body.name, 'Alice');
    });

    const grant = async (uuid, items) => {
        for (const item of items) {
            await h.pool.query('INSERT INTO lux_owned (uuid, item, price, source, acquired_at) VALUES (?, ?, ?, ?, ?) RETURNING uuid',
                [uuid, item, 0, 'test', Date.now()]);
        }
    };

    await test('locked name styles and cosmetics are not shared until unlocked', async () => {
        const res = await h.request({
            method: 'PUT', url: '/api/lux/me/profile', token: bob,
            body: { nameStyle: { color: 3, animation: 1, line: 'twitch.tv/bob' }, cosmetics: { head: { id: 'crown' }, neck: { id: 'bow_tie' } } }
        });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.nameStyle.color, 0);
        assert.strictEqual(res.body.nameStyle.animation, 0);
        assert.strictEqual(res.body.nameStyle.line, undefined);
        assert.deepStrictEqual(res.body.cosmetics, { neck: { id: 'bow_tie' } }, 'free bow tie stays, locked crown goes');
        assert.ok(res.body.warnings.length >= 3);
        await grant(BOB, ['name:color:3', 'name:anim:1', 'name:line', 'cosmetic:top_hat', 'cosmetic:angel_wings']);
    });

    await test('name style and pattern cape are visible to other players right away', async () => {
        const res = await h.request({
            method: 'PUT', url: '/api/lux/me/profile', token: bob,
            body: { cape: { type: 'style', style: 3, c1: 0xff0000, c2: 0x00ff00, speed: 120 }, nameStyle: { color: 3, animation: 1 } }
        });
        assert.strictEqual(res.status, 200);
        const players = await h.request({ url: `/api/lux/players?uuids=${BOB},${ALICE}`, token: alice });
        assert.strictEqual(players.body.players[BOB].cape.style, 3);
        assert.strictEqual(players.body.players[BOB].nameStyle.color, 3);
    });

    await test('a changed skin reaches other Lux players without a rejoin', async () => {
        const live = async () => (await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [BOB] } })).body.players[BOB].rev;
        const seen = async () => (await h.request({ url: `/api/lux/players?uuids=${BOB}`, token: alice })).body.players[BOB].skin;
        const post = (token, body) => h.request({ method: 'POST', url: '/api/lux/me/skin', token, body });
        assert.strictEqual(await seen(), null);
        const before = await live();
        const hash = 'ab'.repeat(32);
        assert.strictEqual((await post(undefined, { hash })).status, 401);
        for (const bad of [{}, { hash: 'https://evil.example/x.png' }, { hash: '../x' }, { hash: 'A'.repeat(64) }]) {
            assert.strictEqual((await post(bob, bad)).status, 400);
        }
        const res = await post(bob, { hash, slim: true });
        assert.strictEqual(res.status, 200);
        assert.ok(await live() > before, 'the live poll shows the change');
        const skin = await seen();
        assert.strictEqual(skin.hash, hash);
        assert.strictEqual(skin.slim, true);
        assert.deepStrictEqual((await h.request({ url: '/api/lux/me', token: bob })).body.skin, skin);
        // a day later Minecraft's own data is used again
        await h.pool.query('UPDATE lux_players SET skin = ? WHERE uuid = ?', [JSON.stringify({ ...skin, at: Date.now() - 25 * 3600 * 1000 }), BOB]);
        assert.strictEqual(await seen(), null);
    });

    await test('cosmetics are shared with other players and checked', async () => {
        const cosmetics = { head: { id: 'top_hat', color: 0x112233 }, wings: { id: 'angel_wings', rainbow: true }, bogus: { id: 'x' } };
        const line = await h.request({
            method: 'PUT', url: '/api/lux/me/profile', token: bob,
            body: { nameStyle: { color: 3, animation: 1, line: '  §cTwitch:\u0007   bob_live  ' } }
        });
        assert.strictEqual(line.body.nameStyle.line, 'Twitch: bob_live', 'colour codes and control characters are removed');
        const res = await h.request({ method: 'PUT', url: '/api/lux/me/profile', token: bob, body: { cosmetics } });
        assert.strictEqual(res.status, 200);
        assert.deepStrictEqual(res.body.cosmetics, { head: { id: 'top_hat', color: 0x112233 }, wings: { id: 'angel_wings', rainbow: true } });
        const seen = await h.request({ url: `/api/lux/players?uuids=${BOB}`, token: alice });
        assert.strictEqual(seen.body.players[BOB].cosmetics.head.id, 'top_hat');
        const bad = await h.request({ method: 'PUT', url: '/api/lux/me/profile', token: bob, body: { cosmetics: { head: { id: '<script>' } } } });
        assert.strictEqual(bad.status, 200);
        assert.ok(bad.body.warnings && /cosmetics/.test(bad.body.warnings[0]));
        assert.strictEqual(bad.body.cosmetics, null, 'invalid cosmetics are not stored');
    });

    await test('live poll tells who uses Lux, when the profile changed and the emote', async () => {
        const first = await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [ALICE, BOB, WINNER] } });
        assert.strictEqual(first.status, 200);
        assert.ok(first.body.players[BOB], 'bob is online');
        assert.strictEqual(first.body.players[WINNER], undefined, 'unknown players are not listed');
        const rev = first.body.players[BOB].rev;
        await h.request({ method: 'PUT', url: '/api/lux/me/profile', token: bob, body: { cosmetics: { head: { id: 'top_hat' } } } });
        const second = await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [BOB] } });
        assert.ok(second.body.players[BOB].rev > rev, 'rev goes up when the profile changes');
        const same = await h.request({ method: 'PUT', url: '/api/lux/me/profile', token: bob, body: { cosmetics: { head: { id: 'top_hat' } } } });
        const third = await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [BOB] } });
        assert.strictEqual(third.body.players[BOB].rev, second.body.players[BOB].rev, 'unchanged profile keeps rev');
        assert.strictEqual(same.status, 200);
        const players = await h.request({ url: `/api/lux/players?uuids=${BOB}`, token: alice });
        assert.strictEqual(players.headers['cache-control'], 'no-store');
    });

    await test('live poll finds Lux players by name (cracked servers with offline UUIDs)', async () => {
        const res = await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [], names: ['bob', 'Nobody', '<bad>'] } });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.aliases.bob, BOB, 'name -> real uuid of an online Lux player');
        assert.strictEqual(res.body.aliases.nobody, undefined, 'unknown names are not listed');
        const none = await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [BOB] } });
        assert.deepStrictEqual(none.body.aliases, {}, 'no names, no aliases');
    });

    await test('locked emotes cannot be played; duo emotes carry the partner', async () => {
        const locked = await h.request({ method: 'POST', url: '/api/lux/me/emote', token: alice, body: { emote: 'dance' } });
        assert.strictEqual(locked.status, 403);
        await grant(ALICE, ['emote:high_five']);
        const bobAlone = await h.request({ method: 'POST', url: '/api/lux/me/emote', token: bob, body: { emote: 'high_five' } });
        assert.strictEqual(bobAlone.status, 403, 'starting a partner emote needs it unlocked');
        await h.request({ method: 'POST', url: '/api/lux/me/emote', token: alice, body: { emote: 'high_five' } });
        const join = await h.request({ method: 'POST', url: '/api/lux/me/emote', token: bob, body: { emote: 'high_five', partner: ALICE } });
        assert.strictEqual(join.status, 200, 'joining is free');
        const live = await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [ALICE, BOB] } });
        assert.strictEqual(live.body.players[ALICE].emote.id, 'high_five');
        assert.strictEqual(live.body.players[ALICE].emote.partner, null);
        assert.strictEqual(live.body.players[BOB].emote.partner, ALICE);
        await h.request({ method: 'POST', url: '/api/lux/me/emote', token: alice, body: { emote: null } });
        await h.request({ method: 'POST', url: '/api/lux/me/emote', token: bob, body: { emote: null } });
    });

    await test('emotes reach the players around you and can be stopped', async () => {
        const start = await h.request({ method: 'POST', url: '/api/lux/me/emote', token: alice, body: { emote: 'wave' } });
        assert.strictEqual(start.status, 200);
        const seen = await h.request({ url: `/api/lux/emotes?uuids=${ALICE},${BOB}` });
        assert.strictEqual(seen.body.emotes[ALICE].id, 'wave');
        assert.ok(seen.body.emotes[ALICE].age >= 0);
        assert.strictEqual(seen.body.emotes[BOB], undefined);
        await h.request({ method: 'POST', url: '/api/lux/me/emote', token: alice, body: { emote: null } });
        const after = await h.request({ url: `/api/lux/emotes?uuids=${ALICE}` });
        assert.deepStrictEqual(after.body.emotes, {});
        const anon = await h.request({ method: 'POST', url: '/api/lux/me/emote', body: { emote: 'wave' } });
        assert.strictEqual(anon.status, 401);
    });

    await test('own picture from the game stays hidden until approved', async () => {
        const up = await h.request({ method: 'PUT', url: '/api/lux/me/cape-image', token: alice, body: await png('#ff00ff'), headers: { 'Content-Type': 'image/png' } });
        assert.strictEqual(up.status, 200, JSON.stringify(up.body));
        assert.strictEqual(up.body.status, 'pending');
        ownHash = up.body.hash;
        const prof = await h.request({ method: 'PUT', url: '/api/lux/me/profile', token: alice, body: { cape: { type: 'image', hash: ownHash } } });
        assert.strictEqual(prof.body.capeReview, 'pending');
        const seen = await h.request({ url: `/api/lux/players?uuids=${ALICE}`, token: bob });
        assert.strictEqual(seen.body.players[ALICE].cape, null);
        const anon = await h.request({ url: `/api/lux/images/${ownHash}.png`, raw: true });
        assert.strictEqual(anon.status, 404);
        const owner = await h.request({ url: `/api/lux/images/${ownHash}.png`, token: alice, raw: true });
        assert.strictEqual(owner.status, 200);
    });

    await test('nobody can wear somebody else\'s unreviewed picture (the rest of the profile still counts)', async () => {
        const res = await h.request({
            method: 'PUT', url: '/api/lux/me/profile', token: bob,
            body: { cape: { type: 'image', hash: ownHash }, cosmetics: { head: { id: 'top_hat' } } }
        });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.cape, null);
        assert.ok(res.body.warnings && /cape/.test(res.body.warnings[0]));
        assert.strictEqual(res.body.cosmetics.head.id, 'top_hat');
    });

    await test('the same picture uploaded by a second player is theirs too', async () => {
        const up = await h.request({ method: 'PUT', url: '/api/lux/me/cape-image', token: bob, body: await png('#ff00ff'), headers: { 'Content-Type': 'image/png' } });
        assert.strictEqual(up.body.hash, ownHash);
        const res = await h.request({ method: 'PUT', url: '/api/lux/me/profile', token: bob, body: { cape: { type: 'image', hash: ownHash } } });
        assert.strictEqual(res.body.cape.hash, ownHash);
        assert.strictEqual(res.body.capeReview, 'pending');
        const seen = await h.request({ url: `/api/lux/players?uuids=${BOB}`, token: alice });
        assert.strictEqual(seen.body.players[BOB].cape, null, 'still hidden from others until approved');
        await h.request({ method: 'PUT', url: '/api/lux/me/profile', token: bob, body: { cape: null } });
    });

    await test('rejects files that are not PNG', async () => {
        const res = await h.request({ method: 'PUT', url: '/api/lux/me/cape-image', token: alice, body: Buffer.from('GIF89a nope'), headers: { 'Content-Type': 'image/png' } });
        assert.strictEqual(res.status, 400);
    });

    await test('marketplace upload needs a website account and waits for review', async () => {
        h.setSessionUser(null);
        const anon = await h.request({ method: 'POST', url: '/api/lux/capes?title=Sunset', body: await png('#ff8800'), headers: { 'Content-Type': 'image/png' } });
        assert.strictEqual(anon.status, 401);
        h.setSessionUser(uploader);
        const res = await h.request({ method: 'POST', url: '/api/lux/capes?title=Sunset', body: await png('#ff8800'), headers: { 'Content-Type': 'image/png' } });
        assert.strictEqual(res.status, 201, JSON.stringify(res.body));
        assert.strictEqual(res.body.status, 'pending');
        capeId = res.body.id;
        marketHash = res.body.hash;
        const list = await h.request({ url: '/api/lux/capes' });
        assert.strictEqual(list.body.items.length, 0, 'pending cape must not be listed');
        const mine = await h.request({ url: '/api/lux/capes/mine' });
        assert.strictEqual(mine.body.items[0].status, 'pending');
        const preview = await h.request({ url: `/api/lux/images/${marketHash}.png`, raw: true });
        assert.strictEqual(preview.status, 200, 'uploader can preview their own pending cape');
    });

    await test('only admins see and work the review queue', async () => {
        h.setSessionUser(uploader);
        const denied = await h.request({ url: '/api/lux/admin/queue' });
        assert.strictEqual(denied.status, 403);
        const deniedApprove = await h.request({ method: 'POST', url: `/api/lux/admin/capes/${capeId}/approve`, body: {} });
        assert.strictEqual(deniedApprove.status, 403);
        h.setSessionUser(admin);
        const queue = await h.request({ url: '/api/lux/admin/queue' });
        assert.strictEqual(queue.body.capes.length, 1);
        assert.strictEqual(queue.body.images.length, 1);
        assert.strictEqual(queue.body.images[0].player, 'Alice');
        const img = await h.request({ url: `/api/lux/images/${ownHash}.png`, raw: true });
        assert.strictEqual(img.status, 200, 'admin can look at pending pictures');
    });

    await test('approving publishes the cape; the uploader is notified', async () => {
        h.setSessionUser(admin);
        const res = await h.request({ method: 'POST', url: `/api/lux/admin/capes/${capeId}/approve`, body: {} });
        assert.strictEqual(res.status, 200);
        h.setSessionUser(null);
        const list = await h.request({ url: '/api/lux/capes' });
        assert.strictEqual(list.body.items.length, 1);
        assert.strictEqual(list.body.items[0].author, 'capemaker');
        const img = await h.request({ url: `/api/lux/images/${marketHash}.png`, raw: true });
        assert.strictEqual(img.status, 200);
        const [notes] = await h.pool.query('SELECT message FROM notifications WHERE user_id = ?', [uploaderId]);
        assert.ok(notes.some((n) => /approved/.test(n.message)));
        const [log] = await h.pool.query("SELECT action FROM admin_audit_log WHERE action = 'lux_cape.approve'");
        assert.strictEqual(log.length, 1);
    });

    await test('cape detail page: author, stats and other capes; hidden capes stay hidden', async () => {
        const res = await h.request({ url: `/api/lux/capes/${capeId}` });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.body.author, 'capemaker');
        assert.strictEqual(res.body.authorCapes, 1);
        assert.strictEqual(typeof res.body.wearing, 'number');
        assert.deepStrictEqual(res.body.more, []);
        assert.strictEqual((await h.request({ url: '/api/lux/capes/999999' })).status, 404);
        assert.strictEqual((await h.request({ url: '/api/lux/capes/abc' })).status, 404);
    });

    await test('skin proxy: PNG with model header, bad and unknown names', async () => {
        const res = await h.request({ url: '/api/lux/skin/Alice', raw: true });
        assert.strictEqual(res.status, 200);
        assert.strictEqual(res.headers['x-skin-model'], 'slim');
        assert.ok(Buffer.from(res.body).equals(skinPng));
        assert.strictEqual((await h.request({ url: '/api/lux/skin/nobody' })).status, 404);
        assert.strictEqual((await h.request({ url: '/api/lux/skin/bad%20name!' })).status, 400);
        assert.strictEqual((await h.request({ url: '/api/lux/skin/waytoolongnameforminecraft' })).status, 400);
    });

    await test('link the Minecraft account from the game and wear a marketplace cape', async () => {
        const code = await h.request({ method: 'POST', url: '/api/lux/me/link-code', token: bob, body: {} });
        assert.strictEqual(code.status, 200);
        h.setSessionUser(uploader);
        const noLink = await h.request({ method: 'POST', url: `/api/lux/capes/${capeId}/use`, body: {} });
        assert.strictEqual(noLink.status, 400);
        const link = await h.request({ method: 'POST', url: '/api/lux/account/link', body: { code: code.body.code } });
        assert.strictEqual(link.status, 200);
        assert.strictEqual(link.body.player.name, 'Bob');
        const again = await h.request({ method: 'POST', url: '/api/lux/account/link', body: { code: code.body.code } });
        assert.strictEqual(again.status, 400, 'codes work once');
        const use = await h.request({ method: 'POST', url: `/api/lux/capes/${capeId}/use`, body: {} });
        assert.strictEqual(use.status, 200);
        const me = await h.request({ url: '/api/lux/me', token: bob });
        assert.strictEqual(me.body.cape.hash, marketHash);
        assert.strictEqual(me.body.linked, 'capemaker');
        const seen = await h.request({ url: `/api/lux/players?uuids=${BOB}`, token: alice });
        assert.strictEqual(seen.body.players[BOB].cape.hash, marketHash);
    });

    await test('removing an approved cape takes it off everybody', async () => {
        h.setSessionUser(admin);
        const res = await h.request({ method: 'POST', url: `/api/lux/admin/capes/${capeId}/reject`, body: { reason: 'Not allowed' } });
        assert.strictEqual(res.status, 200);
        const seen = await h.request({ url: `/api/lux/players?uuids=${BOB}`, token: alice });
        assert.strictEqual(seen.body.players[BOB].cape, null);
        h.setSessionUser(null);
        const list = await h.request({ url: '/api/lux/capes' });
        assert.strictEqual(list.body.items.length, 0);
        h.setSessionUser(uploader);
        const reup = await h.request({ method: 'POST', url: '/api/lux/capes?title=Again', body: await png('#ff8800'), headers: { 'Content-Type': 'image/png' } });
        assert.strictEqual(reup.status, 400, 'a rejected picture cannot simply be uploaded again');
    });

    await test('approving a picture from the game shows it to others', async () => {
        h.setSessionUser(admin);
        const res = await h.request({ method: 'POST', url: `/api/lux/admin/images/${ownHash}/approve`, body: {} });
        assert.strictEqual(res.status, 200);
        const seen = await h.request({ url: `/api/lux/players?uuids=${ALICE}`, token: bob });
        assert.strictEqual(seen.body.players[ALICE].cape.hash, ownHash);
    });

    await test('shop: prices, not enough credits, buying, owning twice', async () => {
        const s1 = await h.request({ url: '/api/lux/shop', token: alice });
        assert.strictEqual(s1.body.credits, 0);
        assert.strictEqual(s1.body.prices['emote:dance'], 3000);
        const poor = await h.request({ method: 'POST', url: '/api/lux/shop/buy', token: alice, body: { item: 'emote:dance' } });
        assert.strictEqual(poor.status, 400);
        const nope = await h.request({ method: 'POST', url: '/api/lux/shop/buy', token: alice, body: { item: 'cosmetic:does_not_exist' } });
        assert.strictEqual(nope.status, 404);
        await h.pool.query('UPDATE lux_players SET credits = 5000 WHERE uuid = ?', [ALICE]);
        const ok = await h.request({ method: 'POST', url: '/api/lux/shop/buy', token: alice, body: { item: 'emote:dance' } });
        assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
        assert.strictEqual(ok.body.credits, 2000);
        assert.ok(ok.body.owned.includes('emote:dance'));
        const twice = await h.request({ method: 'POST', url: '/api/lux/shop/buy', token: alice, body: { item: 'emote:dance' } });
        assert.strictEqual(twice.status, 400);
        const free = await h.request({ method: 'POST', url: '/api/lux/shop/buy', token: alice, body: { item: 'emote:wave' } });
        assert.strictEqual(free.status, 400, 'free items are already owned');
        const dance = await h.request({ method: 'POST', url: '/api/lux/me/emote', token: alice, body: { emote: 'dance' } });
        assert.strictEqual(dance.status, 200);
        const [log] = await h.pool.query('SELECT delta FROM lux_credit_log WHERE uuid = ?', [ALICE]);
        assert.ok(log.some((l) => Number(l.delta) === -3000));
    });

    await test('shop: NEW and POPULAR data for the mod shop', async () => {
        const s = await h.request({ url: '/api/lux/shop', token: alice });
        assert.ok(Array.isArray(s.body.popular), 'popular list');
        assert.ok(s.body.popular.includes('emote:dance'), 'bought this week = popular');
        assert.ok(s.body.sales['emote:dance'] >= 1);
        assert.strictEqual(s.body.newDays, 14);
        assert.deepStrictEqual(s.body.added, {}, 'items that were already for sale get no NEW badge');
        const [rows] = await h.pool.query('SELECT COUNT(*) AS n FROM lux_item_added');
        assert.ok(Number(rows[0].n) > 10, 'all items remembered');
    });

    await test('admin: give credits by Minecraft name, look up, revoke, reset line', async () => {
        h.setSessionUser(uploader);
        const denied = await h.request({ method: 'POST', url: '/api/lux/admin/credits/give', body: { name: 'Bob', amount: 100 } });
        assert.strictEqual(denied.status, 403);
        h.setSessionUser(admin);
        const give = await h.request({ method: 'POST', url: '/api/lux/admin/credits/give', body: { name: 'bob', amount: 750, reason: 'Giveaway #1' } });
        assert.strictEqual(give.status, 200, JSON.stringify(give.body));
        assert.strictEqual(give.body.credits, 750);
        const stranger = await h.request({ method: 'POST', url: '/api/lux/admin/credits/give', body: { name: 'Winner', amount: 1000 } });
        assert.strictEqual(stranger.status, 200, 'unknown names are looked up at Mojang');
        assert.strictEqual(stranger.body.uuid, WINNER);
        const missingName = await h.request({ method: 'POST', url: '/api/lux/admin/credits/give', body: { name: 'NoSuchPlayer', amount: 5 } });
        assert.strictEqual(missingName.status, 404);
        const look = await h.request({ url: '/api/lux/admin/players?name=Bob' });
        assert.strictEqual(look.body.credits, 750);
        assert.ok(look.body.owned.some((o) => o.item === 'cosmetic:top_hat'));
        assert.strictEqual(look.body.nameStyle.line, 'Twitch: bob_live');
        const minus = await h.request({ method: 'POST', url: `/api/lux/admin/players/${BOB}/credits`, body: { delta: -1000, reason: 'oops' } });
        assert.strictEqual(minus.body.credits, 0, 'never below zero');
        await h.request({ method: 'POST', url: `/api/lux/admin/players/${BOB}/revoke`, body: { item: 'cosmetic:top_hat' } });
        await h.request({ method: 'POST', url: `/api/lux/admin/players/${BOB}/reset-line`, body: {} });
        const after = await h.request({ url: `/api/lux/admin/players/${BOB}` });
        assert.ok(!after.body.owned.some((o) => o.item === 'cosmetic:top_hat'));
        assert.strictEqual(after.body.cosmetics.head, undefined, 'revoked hat is taken off');
        assert.strictEqual(after.body.nameStyle.line, undefined);
        const grantRes = await h.request({ method: 'POST', url: `/api/lux/admin/players/${BOB}/grant`, body: { item: 'emote:hug' } });
        assert.strictEqual(grantRes.status, 200);
        const [audits] = await h.pool.query("SELECT action FROM admin_audit_log WHERE action LIKE 'lux_%'");
        assert.ok(audits.some((a) => a.action === 'lux_credits.add'));
        h.setSessionUser(null);
    });

    await test('admin prices: change, take off sale, reset - shop and /live see it at once', async () => {
        h.setSessionUser(uploader);
        const denied = await h.request({ method: 'PUT', url: '/api/lux/admin/prices', body: { item: 'emote:dance', price: 1 } });
        assert.strictEqual(denied.status, 403);
        h.setSessionUser(admin);
        const list = await h.request({ url: '/api/lux/admin/prices' });
        assert.strictEqual(list.status, 200);
        const dance = list.body.items.find((i) => i.item === 'emote:dance');
        assert.ok(dance && dance.name && dance.category === 'Emotes');
        const before = await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [ALICE] } });
        const set = await h.request({ method: 'PUT', url: '/api/lux/admin/prices', body: { item: 'emote:dance', price: 7 } });
        assert.strictEqual(set.status, 200, JSON.stringify(set.body));
        const after = await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [ALICE] } });
        assert.ok(after.body.shop > before.body.shop, 'price version goes up');
        const shopRes = await h.request({ url: '/api/lux/shop', token: alice });
        assert.strictEqual(shopRes.body.prices['emote:dance'], 7);
        const free = await h.request({ method: 'PUT', url: '/api/lux/admin/prices', body: { item: 'emote:clap', price: 0 } });
        assert.strictEqual(free.status, 200);
        const emoteOk = await h.request({ method: 'POST', url: '/api/lux/me/emote', token: alice, body: { emote: 'clap' } });
        assert.strictEqual(emoteOk.status, 200, 'price 0 = free for everybody');
        // free cosmetic worn by a player who never bought it: once it costs, others do not see it any more
        await h.request({ method: 'PUT', url: '/api/lux/admin/prices', body: { item: 'cosmetic:crown', price: 0 } });
        const wear = await h.request({ method: 'PUT', url: '/api/lux/me/profile', token: bob, body: { cosmetics: { head: { id: 'crown' } } } });
        assert.strictEqual(wear.status, 200);
        const seen = await h.request({ url: `/api/lux/players?uuids=${BOB}`, token: alice });
        assert.strictEqual(seen.body.players[BOB].cosmetics.head.id, 'crown', 'free item is visible');
        await h.request({ method: 'PUT', url: '/api/lux/admin/prices', body: { item: 'cosmetic:crown', price: 500 } });
        const hidden = await h.request({ url: `/api/lux/players?uuids=${BOB}`, token: alice });
        assert.strictEqual(hidden.body.players[BOB].cosmetics.head, undefined, 'no longer free and not bought -> others do not see it');
        await h.request({ method: 'PUT', url: '/api/lux/admin/prices', body: { item: 'cosmetic:crown', price: null } });
        await h.request({ method: 'PUT', url: '/api/lux/admin/prices', body: { item: 'emote:dance', forSale: false } });
        const off = await h.request({ method: 'POST', url: '/api/lux/shop/buy', token: alice, body: { item: 'emote:dance' } });
        assert.strictEqual(off.status, 404, 'not for sale');
        await h.request({ method: 'PUT', url: '/api/lux/admin/prices', body: { item: 'emote:dance', price: null } });
        const reset = await h.request({ url: '/api/lux/shop', token: alice });
        assert.strictEqual(reset.body.prices['emote:dance'], 3000, 'back to the default');
        const bad = await h.request({ method: 'PUT', url: '/api/lux/admin/prices', body: { item: 'emote:dance', price: -5 } });
        assert.strictEqual(bad.status, 400);
        h.setSessionUser(null);
    });

    await test('gifts: pay for someone else, they own it and see a pop-up once', async () => {
        h.setSessionUser(admin);
        await h.request({ method: 'POST', url: '/api/lux/admin/credits/give', body: { name: 'Alice', amount: 5000 } });
        h.setSessionUser(null);
        await h.request({ method: 'POST', url: `/api/lux/admin/players/${BOB}/revoke`, body: { item: 'emote:floss' } });
        const shopBefore = (await h.request({ url: '/api/lux/shop', token: alice })).body;
        const before = shopBefore.credits;
        const gift = await h.request({ method: 'POST', url: '/api/lux/shop/gift', token: alice, body: { item: 'emote:floss', name: 'bob' } });
        assert.strictEqual(gift.status, 200, JSON.stringify(gift.body));
        // full price, or less when it happens to be in today's daily shop
        assert.strictEqual(gift.body.credits, before - shopBefore.prices['emote:floss']);
        const bobShop = await h.request({ url: '/api/lux/shop', token: bob });
        assert.ok(bobShop.body.owned.includes('emote:floss'), 'receiver owns it');
        const again = await h.request({ method: 'POST', url: '/api/lux/shop/gift', token: alice, body: { item: 'emote:floss', name: 'Bob' } });
        assert.strictEqual(again.status, 400, 'already has it');
        const nobody = await h.request({ method: 'POST', url: '/api/lux/shop/gift', token: alice, body: { item: 'emote:floss', name: 'Winner' } });
        assert.strictEqual(nobody.status, 404, 'only Lux players');
        const self = await h.request({ method: 'POST', url: '/api/lux/shop/gift', token: alice, body: { item: 'emote:robot', name: 'Alice' } });
        assert.strictEqual(self.status, 400);
        const me = await h.request({ url: '/api/lux/me', token: bob });
        assert.strictEqual(me.body.gifts.length, 1);
        assert.strictEqual(me.body.gifts[0].from, 'Alice');
        assert.strictEqual(me.body.gifts[0].item, 'emote:floss');
        await h.request({ method: 'POST', url: '/api/lux/me/gifts/seen', token: bob, body: { ids: [me.body.gifts[0].id] } });
        const after = await h.request({ url: '/api/lux/me', token: bob });
        assert.strictEqual(after.body.gifts.length, 0, 'pop-up only once');
    });

    await test('JPG and WebP pictures are accepted and stored as PNG (checked by content, not name)', async () => {
        const sharp = require('sharp');
        const carol = (await login('Carol')).body.token;
        for (const fmt of ['jpeg', 'webp']) {
            const pic = await sharp({ create: { width: 64, height: 32, channels: 3, background: fmt === 'jpeg' ? '#3366ff' : '#33ff66' } })[fmt]().toBuffer();
            // the mod and the website send it as image/png - a renamed JPG must still work
            const up = await h.request({ method: 'PUT', url: '/api/lux/me/cape-image', token: carol, body: pic, headers: { 'Content-Type': 'image/png' } });
            assert.strictEqual(up.status, 200, fmt + ': ' + JSON.stringify(up.body));
            const img = await h.request({ url: `/api/lux/images/${up.body.hash}.png`, token: carol, raw: true });
            assert.strictEqual(img.status, 200);
            assert.strictEqual((await sharp(img.body).metadata()).format, 'png');
        }
    });

    await test('playtime counts per day (daily rewards need it) and no longer unlocks the whole shop', async () => {
        const realNow = Date.now;
        let clock = realNow() + 3600 * 1000;
        Date.now = () => clock;
        try {
            const poll = (token, body) => h.request({ method: 'POST', url: '/api/lux/live', token, body });
            const row = async (uuid) => (await h.pool.query('SELECT playtime_ms, day_play_ms, day_play_date, free_shop_at FROM lux_players WHERE uuid = ?', [uuid]))[0][0];
            await luxRouter.flushPlaytime();
            const before = await row(ALICE);
            await poll(alice, { uuids: [ALICE], playing: true });
            clock += 20000;
            await poll(alice, { uuids: [ALICE], playing: true });
            clock += 20000;
            await poll(alice, { uuids: [ALICE], playing: false });
            clock += 60000;
            await poll(alice, { uuids: [ALICE], playing: true });
            await luxRouter.flushPlaytime();
            const a = await row(ALICE);
            assert.strictEqual(Number(a.playtime_ms) - Number(before.playtime_ms), 20000);
            assert.strictEqual(a.day_play_date, require('../server/lux/luxTime').day(clock));
            assert.ok(Number(a.day_play_ms) >= 20000);
            assert.strictEqual(a.free_shop_at, null);
            await h.pool.query('UPDATE lux_players SET playtime_ms = ? WHERE uuid = ?', [40 * 24 * 3600 * 1000, ALICE]);
            clock += 1000;
            await poll(alice, { uuids: [ALICE], playing: true });
            clock += 10000;
            await poll(alice, { uuids: [ALICE], playing: true });
            await luxRouter.flushPlaytime();
            assert.strictEqual((await row(ALICE)).free_shop_at, null, 'no free shop from playtime any more');
        } finally {
            Date.now = realNow;
        }
    });

    await test('daily rewards: plan, playtime needed, one claim per day, bound coins, streak, specials, leaderboard', async () => {
        const T = require('../server/lux/luxTime');
        const realNow = Date.now;
        let clock = T.dayStart('2027-03-10') + 12 * 3600 * 1000;
        Date.now = () => clock;
        await h.pool.query('UPDATE lux_tokens SET expires = ?', [4102444800000]);
        try {
            await h.pool.query("UPDATE lux_players SET daily_streak = 0, daily_last = NULL, bound_credits = 0, credits = 0, day_play_ms = 0, day_play_date = NULL WHERE uuid = ?", [BOB]);
            const s0 = await h.request({ url: '/api/lux/daily', token: bob });
            assert.strictEqual(s0.body.canClaim, true, 'by default no playtime is needed');
            h.setSessionUser(admin);
            const cur = (await h.request({ url: '/api/lux/admin/daily' })).body.settings;
            const put = await h.request({ method: 'PUT', url: '/api/lux/admin/daily/settings', body: { ...cur, minPlayMinutes: 10 } });
            assert.strictEqual(put.status, 200, JSON.stringify(put.body));
            const s1 = await h.request({ url: '/api/lux/daily', token: bob });
            assert.strictEqual(s1.status, 200, JSON.stringify(s1.body));
            assert.strictEqual(s1.body.day, '2027-03-10');
            assert.strictEqual(s1.body.days.length, 7);
            assert.strictEqual(s1.body.canClaim, false, 'needs playtime first');
            const again = await h.request({ url: '/api/lux/daily', token: bob });
            assert.deepStrictEqual(again.body.days.map((d) => d.reward), s1.body.days.map((d) => d.reward), 'rewards are fixed, not re-rolled');
            const early = await h.request({ method: 'POST', url: '/api/lux/daily/claim', token: bob });
            assert.strictEqual(early.status, 400);
            await h.pool.query('UPDATE lux_players SET day_play_ms = ?, day_play_date = ? WHERE uuid = ?', [11 * 60000, '2027-03-10', BOB]);
            const claim = await h.request({ method: 'POST', url: '/api/lux/daily/claim', token: bob });
            assert.strictEqual(claim.status, 200, JSON.stringify(claim.body));
            assert.strictEqual(claim.body.streak, 1);
            const coins = claim.body.reward.coins;
            assert.ok(coins >= 50 && coins <= 100, String(coins));
            assert.strictEqual(claim.body.bound, coins);
            assert.strictEqual(claim.body.credits, coins);
            const twice = await h.request({ method: 'POST', url: '/api/lux/daily/claim', token: bob });
            assert.strictEqual(twice.status, 400);
            // Bound coins cannot be gifted.
            await h.pool.query('UPDATE lux_players SET bound_credits = 5000 WHERE uuid = ?', [BOB]);
            const aliceShop = (await h.request({ url: '/api/lux/shop', token: alice })).body;
            const giftItem = Object.keys(aliceShop.prices).find((k) => aliceShop.prices[k] > 0 && !aliceShop.owned.includes(k));
            const gift = await h.request({ method: 'POST', url: '/api/lux/shop/gift', token: bob, body: { item: giftItem, name: 'Alice' } });
            assert.strictEqual(gift.status, 400);
            assert.match(gift.body.error, /daily rewards/);
            // Next day continues the streak; a gap of one day is forgiven once.
            clock = T.dayStart('2027-03-11') + 3600 * 1000;
            await h.pool.query('UPDATE lux_players SET day_play_ms = ?, day_play_date = ? WHERE uuid = ?', [11 * 60000, '2027-03-11', BOB]);
            assert.strictEqual((await h.request({ method: 'POST', url: '/api/lux/daily/claim', token: bob })).body.streak, 2);
            clock = T.dayStart('2027-03-13') + 3600 * 1000;
            await h.pool.query('UPDATE lux_players SET day_play_ms = ?, day_play_date = ? WHERE uuid = ?', [11 * 60000, '2027-03-13', BOB]);
            assert.strictEqual((await h.request({ method: 'POST', url: '/api/lux/daily/claim', token: bob })).body.streak, 3, 'grace day');
            clock = T.dayStart('2027-03-15') + 3600 * 1000;
            await h.pool.query('UPDATE lux_players SET day_play_ms = ?, day_play_date = ? WHERE uuid = ?', [11 * 60000, '2027-03-15', BOB]);
            assert.strictEqual((await h.request({ method: 'POST', url: '/api/lux/daily/claim', token: bob })).body.streak, 1, 'second gap within 7 days resets');
            // Admin special day: everybody gets the item, whatever the streak.
            h.setSessionUser(admin);
            const sp = await h.request({ method: 'POST', url: '/api/lux/admin/daily/special', body: { from: '2027-03-16', items: ['cosmetic:aura_firework_2026'], note: 'Test' } });
            assert.strictEqual(sp.status, 200, JSON.stringify(sp.body));
            clock = T.dayStart('2027-03-16') + 3600 * 1000;
            await h.pool.query('UPDATE lux_players SET day_play_ms = ?, day_play_date = ? WHERE uuid = ?', [11 * 60000, '2027-03-16', BOB]);
            const st = await h.request({ url: '/api/lux/daily', token: bob });
            assert.ok(st.body.days[0].special);
            const c5 = await h.request({ method: 'POST', url: '/api/lux/daily/claim', token: bob });
            assert.deepStrictEqual(c5.body.reward.items, ['cosmetic:aura_firework_2026']);
            assert.ok(c5.body.owned.includes('cosmetic:aura_firework_2026'));
            const lb = await h.request({ url: '/api/lux/leaderboard/streaks' });
            assert.ok(lb.body.players.some((p) => p.name === 'Bob' && p.streak === 2));
            await h.request({ method: 'POST', url: '/api/lux/daily/leaderboard', token: bob, body: { hidden: true } });
            const lb2 = await h.request({ url: '/api/lux/leaderboard/streaks' });
            assert.ok(!lb2.body.players.some((p) => p.name === 'Bob'), 'hidden');
            const adm = await h.request({ url: '/api/lux/admin/daily' });
            assert.strictEqual(adm.status, 200);
            assert.ok(adm.body.special.some((x) => x.day === '2027-03-16'));
            await h.pool.query('UPDATE lux_players SET bound_credits = 0, credits = 0 WHERE uuid = ?', [BOB]);
        } finally {
            Date.now = realNow;
        }
    });

    const shopItems = require('../server/lux/luxShop');
    await test('daily shop: unreleased items stay hidden, "Save today" keeps the new discount', async () => {
        const T = require('../server/lux/luxTime');
        const realNow = Date.now;
        let clock = T.dayStart('2026-12-28') + 10 * 3600 * 1000;
        Date.now = () => clock;
        await h.pool.query('UPDATE lux_tokens SET expires = ?', [4102444800000]);
        try {
            h.setSessionUser(admin);
            // the partner items are new: they only come with their bundle
            await h.pool.query("UPDATE lux_item_added SET added_at = ? WHERE item IN ('cosmetic:shield_partner_op', 'cosmetic:trail_partner_op')", [clock - 3600 * 1000]);
            await h.pool.query("INSERT INTO lux_item_added (item, added_at) VALUES ('cosmetic:shield_partner_op', ?), ('cosmetic:trail_partner_op', ?) ON CONFLICT (item) DO NOTHING RETURNING item", [clock - 3600 * 1000, clock - 3600 * 1000]);
            await h.pool.query("UPDATE lux_bundles SET starts_at = ?, updated_at = ? WHERE slug = 'partner-itzleobtw'", [clock + 3600 * 1000, clock]);
            await luxRouter.luxStore.load(true);
            let s = await h.request({ url: '/api/lux/shop', token: alice });
            assert.strictEqual(s.status, 200, JSON.stringify(s.body));
            for (const i of ['cosmetic:aura_firework_2026', 'cosmetic:shield_partner_op', 'cosmetic:trail_partner_op']) {
                assert.ok(s.body.hidden.includes(i), i + ' hidden before release');
                assert.ok(!(i in s.body.prices), i + ' not for sale');
                assert.ok(!(i in (s.body.added || {})), i + ' no NEW badge');
            }
            clock += 2 * 3600 * 1000;
            await luxRouter.luxStore.load(true);
            s = await h.request({ url: '/api/lux/shop', token: alice });
            assert.ok(!s.body.hidden.includes('cosmetic:shield_partner_op'), 'appears with its bundle');
            assert.ok('cosmetic:shield_partner_op' in s.body.prices);
            assert.ok(s.body.hidden.includes('cosmetic:aura_firework_2026'), 'aura waits for 02.01.');
            // bundle-only pieces are never shown on their own, before and after their bundle starts
            assert.ok(s.body.hidden.includes('cosmetic:firework_wings_2026'));
            for (const i of [...Object.keys(shopItems.PRICES), ...Object.keys(shopItems.EXCLUSIVE)]) {
                assert.ok(i in s.body.prices || s.body.owned.includes(i) || s.body.hidden.includes(i), i + ' has a price or is hidden');
            }
            // "Save today" also stores the discount
            const put = await h.request({ method: 'PUT', url: '/api/lux/admin/store/rotation', body: { day: T.day(clock), items: [], size: 8, discount: 15 } });
            assert.strictEqual(put.status, 200, JSON.stringify(put.body));
            const adm = await h.request({ url: '/api/lux/admin/store' });
            assert.strictEqual(adm.body.settings.discount, 15);
        } finally {
            Date.now = realNow;
            await h.pool.query("UPDATE lux_bundles SET starts_at = NULL WHERE slug = 'partner-itzleobtw'");
            await h.request({ method: 'PUT', url: '/api/lux/admin/store/settings', body: { size: 8, discount: 20 } });
        }
    });

    await test('wishlist: add, remove, unknown and owned items; new slots are kept in the profile', async () => {
        const post = (item, on) => h.request({ method: 'POST', url: '/api/lux/shop/wish', token: alice, body: { item, on } });
        assert.strictEqual((await h.request({ method: 'POST', url: '/api/lux/shop/wish', body: { item: 'cosmetic:profile_lux', on: true } })).status, 401);
        assert.strictEqual((await post('cosmetic:does_not_exist', true)).status, 404);
        assert.deepStrictEqual((await post('cosmetic:profile_lux', true)).body.wishlist, ['cosmetic:profile_lux']);
        assert.strictEqual((await post('cosmetic:profile_lux', true)).body.wishlist.length, 1, 'only once');
        assert.deepStrictEqual((await h.request({ url: '/api/lux/shop', token: alice })).body.wishlist, ['cosmetic:profile_lux']);
        assert.deepStrictEqual((await post('cosmetic:profile_lux', false)).body.wishlist, []);
        const me = (await h.request({ url: '/api/lux/me', token: alice })).body.uuid;
        const items = { hit_effect: 'hit_lux', kill_effect: 'kill_phoenix', profile: 'profile_aurora' };
        for (const id of Object.values(items)) {
            await h.pool.query("INSERT INTO lux_owned (uuid, item, price, source, acquired_at) VALUES (?, ?, 0, 'admin', 0) ON CONFLICT (uuid, item) DO NOTHING RETURNING uuid", [me, `cosmetic:${id}`]);
        }
        assert.strictEqual((await post('cosmetic:hit_lux', true)).status, 400, 'already owned');
        const cosmetics = Object.fromEntries(Object.entries(items).map(([slot, id]) => [slot, { id }]));
        const put = await h.request({ method: 'PUT', url: '/api/lux/me/profile', token: alice, body: { cosmetics } });
        assert.strictEqual(put.status, 200, JSON.stringify(put.body));
        assert.deepStrictEqual((await h.request({ url: '/api/lux/me', token: alice })).body.cosmetics, cosmetics);
    });

    await test('daily shop: rotation changes at 00:00 UTC, discount and countdown, limited window, bundles', async () => {
        const T = require('../server/lux/luxTime');
        const realNow = Date.now;
        let clock = T.dayStart('2027-01-03') + 10 * 3600 * 1000;
        Date.now = () => clock;
        await h.pool.query('UPDATE lux_tokens SET expires = ?', [4102444800000]);
        try {
            h.setSessionUser(admin);
            const pool = ['cosmetic:crown', 'cosmetic:halo', 'cosmetic:beanie', 'emote:dance'];
            const put = await h.request({ method: 'PUT', url: '/api/lux/admin/store/pool', body: { items: pool } });
            assert.strictEqual(put.status, 200, JSON.stringify(put.body));
            await h.request({ method: 'PUT', url: '/api/lux/admin/store/settings', body: { size: 2, discount: 20 } });
            await luxRouter.luxStore.load(true);
            const s = await h.request({ url: '/api/lux/shop', token: alice });
            assert.strictEqual(s.body.rotation.items.length, 2);
            assert.strictEqual(s.body.rotation.until, Date.parse('2027-01-04T00:00:00Z'));
            const inRot = s.body.rotation.items[0];
            const outRot = pool.find((i) => !s.body.rotation.items.includes(i));
            assert.ok(!(outRot in s.body.prices), 'pool item not in today\'s rotation is not for sale');
            assert.strictEqual(s.body.offers[inRot].until, Date.parse('2027-01-04T00:00:00Z'));
            assert.ok(s.body.offers[inRot].price < s.body.offers[inRot].base, 'rotation discount');
            const v1 = (await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [ALICE] } })).body.shop;
            // Firework aura 2026: limited for one week from 02.01.2027.
            assert.ok(s.body.limited.includes('cosmetic:aura_firework_2026'));
            assert.ok(s.body.bundles.some((b) => b.slug === 'limited-2026' && b.price < b.original));
            const outBuy = await h.request({ method: 'POST', url: '/api/lux/shop/buy', token: alice, body: { item: outRot } });
            assert.strictEqual(outBuy.status, 404);
            // German midnight (23:00 UTC): still the same daily shop.
            clock = T.dayStart('2027-01-04') + 1000;
            await luxRouter.luxStore.load(true);
            const same = await h.request({ url: '/api/lux/shop', token: alice });
            assert.strictEqual(same.body.rotation.day, '2027-01-03');
            assert.deepStrictEqual(same.body.rotation.items, s.body.rotation.items);
            // 00:00 UTC: new rotation, /live shows a new shop version so the open shop reloads.
            clock = Date.parse('2027-01-04T00:00:01Z');
            await luxRouter.luxStore.load(true);
            const v2 = (await h.request({ method: 'POST', url: '/api/lux/live', token: alice, body: { uuids: [ALICE] } })).body.shop;
            assert.ok(v2 > v1, 'shop version changes at 00:00 UTC');
            const s2 = await h.request({ url: '/api/lux/shop', token: alice });
            assert.strictEqual(s2.body.rotation.day, '2027-01-04');
            // Buy the bundle: wings + shield only exist in it.
            await h.pool.query('UPDATE lux_players SET credits = 20000, bound_credits = 0 WHERE uuid = ?', [ALICE]);
            const b = s2.body.bundles.find((x) => x.slug === 'limited-2026');
            const buy = await h.request({ method: 'POST', url: '/api/lux/shop/bundle', token: alice, body: { id: b.id } });
            assert.strictEqual(buy.status, 200, JSON.stringify(buy.body));
            assert.strictEqual(buy.body.credits, 20000 - b.price);
            assert.ok(buy.body.owned.includes('cosmetic:firework_wings_2026'));
            // Gift the same bundle to Bob: only normal coins, Bob gets the pieces and a gift pop-up each.
            const giftB = await h.request({ method: 'POST', url: '/api/lux/shop/bundle/gift', token: alice, body: { id: b.id, name: 'Bob' } });
            assert.strictEqual(giftB.status, 200, JSON.stringify(giftB.body));
            assert.ok(giftB.body.given.includes('cosmetic:firework_wings_2026'));
            const again = await h.request({ method: 'POST', url: '/api/lux/shop/bundle/gift', token: alice, body: { id: b.id, name: 'Bob' } });
            assert.strictEqual(again.status, 400, 'Bob has everything now');
            const self = await h.request({ method: 'POST', url: '/api/lux/shop/bundle/gift', token: alice, body: { id: b.id, name: 'Alice' } });
            assert.strictEqual(self.status, 400);
            // After the window the aura is gone from the shop.
            clock = T.dayStart('2027-01-10') + 1000;
            await luxRouter.luxStore.load(true);
            const s3 = await h.request({ url: '/api/lux/shop', token: bob });
            assert.ok(!('cosmetic:aura_firework_2026' in s3.body.prices));
            assert.ok(!s3.body.bundles.some((x) => x.slug === 'limited-2026'));
            await h.request({ method: 'PUT', url: '/api/lux/admin/store/pool', body: { items: pool, inPool: false } });
            await luxRouter.luxStore.load(true);
        } finally {
            Date.now = realNow;
        }
    });

    await test('welcome gift: first creator code ever, 2 hours, one free cosmetic, 10 % for the creator', async () => {
        const realNow = Date.now;
        let clock = realNow();
        Date.now = () => clock;
        try {
            const ERIN = 'e1'.repeat(16);
            const DAVE = 'd1'.repeat(16);
            h.setSessionUser(admin);
            for (const [uuid, name] of [[ERIN, 'Erin'], [DAVE, 'Dave']]) {
                await h.pool.query('INSERT INTO lux_players (uuid, name, last_seen, credits, playtime_ms) VALUES (?, ?, ?, 0, 7200000) RETURNING uuid', [uuid, name, clock]);
            }
            const token = 'ab'.repeat(32);
            await h.pool.query('INSERT INTO lux_tokens (token_hash, uuid, expires) VALUES (?, ?, ?) RETURNING uuid',
                [require('crypto').createHash('sha256').update(token).digest('hex'), ERIN, clock + 86400000 * 30]);
            const mk = await h.request({ method: 'PUT', url: '/api/lux/admin/creators/partner', body: { player: 'Dave' } });
            assert.strictEqual(mk.status, 200, JSON.stringify(mk.body));
            const free = (item) => h.request({ method: 'POST', url: '/api/lux/creator-code/free-item', token, body: { item } });
            const poll = () => h.request({ method: 'POST', url: '/api/lux/live', token, body: { uuids: [ERIN], playing: true } });
            const view = async () => (await h.request({ url: '/api/lux/shop', token })).body;
            const shop0 = await view();
            assert.strictEqual(shop0.welcome, null);
            const [dear, price] = Object.entries(shop0.prices).filter(([k]) => k.startsWith('cosmetic:')).sort((a, b) => b[1] - a[1])[0];
            assert.strictEqual((await free(dear)).status, 400, 'no code yet');
            const set = await h.request({ method: 'POST', url: '/api/lux/creator-code', token, body: { code: 'dave' } });
            assert.strictEqual(set.status, 200, JSON.stringify(set.body));
            assert.strictEqual(set.body.welcomeStarted, true);
            // the two hours it had played before do not count
            assert.deepStrictEqual(set.body.welcome, { needMs: 7200000, playedMs: 0, ready: false, claimed: false });
            const again = await h.request({ method: 'POST', url: '/api/lux/creator-code', token, body: { code: 'dave' } });
            assert.strictEqual(again.body.welcomeStarted, false, 'only the first time');
            assert.strictEqual((await free(dear)).status, 400, 'not played yet');
            let last = await poll();
            assert.strictEqual(last.body.welcome.ready, false);
            for (let i = 0; i < 3; i++) {
                clock += 20000;
                last = await poll();
            }
            assert.ok(last.body.welcome.playedMs >= 40000 && last.body.welcome.playedMs <= 60000, JSON.stringify(last.body.welcome));
            await h.pool.query('UPDATE lux_players SET playtime_ms = playtime_ms + ? WHERE uuid = ?', [7200000 - 70000, ERIN]);
            clock += 25000;
            last = await poll();
            clock += 25000;
            last = await poll();
            assert.strictEqual(last.body.welcome.ready, true);
            assert.strictEqual((await free('cosmetic:nope_nope')).status, 404);
            assert.strictEqual((await free('name:bold')).status, 404);
            const both = await Promise.all([free(dear), free(dear)]);
            assert.ok(both.some((r) => r.status === 200), JSON.stringify(both.map((r) => r.body)));
            const after = await view();
            assert.ok(after.owned.includes(dear));
            assert.strictEqual(after.credits, 0, 'costs nothing');
            assert.strictEqual(after.welcome.claimed, true);
            const other = Object.keys(shop0.prices).find((k) => k.startsWith('cosmetic:') && !after.owned.includes(k));
            assert.strictEqual((await free(other)).status, 400, 'only one');
            const [dave] = await h.pool.query('SELECT credits FROM lux_players WHERE uuid = ?', [DAVE]);
            assert.strictEqual(Number(dave[0].credits), Math.floor(price / 10), 'creator gets 10 % once');
            assert.strictEqual((await poll()).body.welcome, undefined, 'nothing more to show');
            // partners page: all partner cosmetics from the admin panel, not what is worn
            await h.pool.query('INSERT INTO lux_owned (uuid, item, price, source, acquired_at) VALUES (?, ?, 0, ?, 0) RETURNING uuid', [DAVE, 'cosmetic:crown', 'admin']);
            await h.pool.query('UPDATE lux_players SET cosmetics = ? WHERE uuid = ?', [JSON.stringify({ head: { id: 'crown' }, wings: { id: 'angel_wings' } }), DAVE]);
            const partners = async () => (await h.request({ url: '/api/lux/partners' })).body.partners.find((x) => x.name === 'Dave');
            const p1 = await partners();
            assert.strictEqual(p1.code, 'DAVE');
            assert.deepStrictEqual(p1.items, [], 'worn cosmetics are not shown');
            assert.strictEqual(p1.bundle, null);
            assert.ok(!('uuid' in p1));
            const daveId = (await h.request({ url: '/api/lux/admin/creators' })).body.creators.find((x) => x.code === 'DAVE').id;
            const page = (body) => h.request({ method: 'PUT', url: `/api/lux/admin/creators/${daveId}`, body: { page: body } });
            for (const bad of ['https://evil.example/x', 'javascript:alert(1)', 'https://twitch.tv.evil.example/', 'https://twitch.tv@evil.example/']) {
                assert.strictEqual((await page({ links: { twitch: bad } })).status, 400, bad);
            }
            assert.strictEqual((await page({ bio: 'Hi', links: { twitch: 'twitch.tv/dave' } })).status, 200);
            const op = ['shield', 'trail', 'kill', 'hit'].map((k) => `cosmetic:${k}_partner_op`);
            assert.strictEqual((await h.request({ method: 'PUT', url: `/api/lux/admin/creators/${daveId}`, body: { items: op } })).status, 200);
            const p2 = await partners();
            assert.deepStrictEqual([p2.bio, p2.links, p2.items.map((x) => x.item)], ['Hi', { twitch: 'https://twitch.tv/dave' }, op]);
            assert.strictEqual(p2.items[0].name, 'OP Partner Shield');
            assert.strictEqual(p2.bundle, 'ItzLeoBTW Bundle');
            // the cape it wears right now, but only an approved one
            const hash = 'ab'.repeat(32);
            const boss = (await h.pool.query('SELECT id FROM users LIMIT 1'))[0][0].id;
            const [cape] = await h.pool.query("INSERT INTO lux_capes (user_id, title, image_hash, status) VALUES (?, 'Sunset', ?, 'approved') RETURNING id", [boss, hash]);
            await h.pool.query('UPDATE lux_players SET cape = ? WHERE uuid = ?', [JSON.stringify({ type: 'image', hash, market: cape[0] ? cape[0].id : cape.insertId }), DAVE]);
            assert.strictEqual((await partners()).cape, null, 'not approved');
            await h.pool.query("INSERT INTO lux_cape_images (hash, width, height, status) VALUES (?, 64, 32, 'approved') RETURNING hash", [hash]);
            const worn = (await partners()).cape;
            assert.deepStrictEqual([worn.image, worn.name], [`/api/lux/images/${hash}.png`, 'Sunset']);
            await page({ show: false });
            assert.strictEqual(await partners(), undefined, 'hidden');
            h.setSessionUser(null);
            assert.ok([401, 403].includes((await page({ show: true })).status), 'admins only');
            h.setSessionUser(admin);
            // no second gift with a new code
            await h.request({ method: 'DELETE', url: '/api/lux/creator-code', token });
            const later = await h.request({ method: 'POST', url: '/api/lux/creator-code', token, body: { code: 'dave' } });
            assert.strictEqual(later.body.welcomeStarted, false);
            assert.strictEqual(later.body.welcome.claimed, true);
        } finally {
            Date.now = realNow;
        }
    });

    await test('creator codes: partner, one code, 14 days, commission, milestones, overlays', async () => {
        const realNow = Date.now;
        let clock = realNow();
        Date.now = () => clock;
        try {
            const carol = (await login('Carol')).body.token;
            h.setSessionUser(admin);
            const mk = await h.request({ method: 'PUT', url: '/api/lux/admin/creators/partner', body: { player: 'Carol' } });
            assert.strictEqual(mk.status, 200, JSON.stringify(mk.body));
            const list = await h.request({ url: '/api/lux/admin/creators' });
            const c = list.body.creators.find((x) => x.code === 'CAROL');
            assert.ok(c);
            await h.request({ method: 'PUT', url: `/api/lux/admin/creators/${c.id}`, body: { items: ['cosmetic:shield_partner_op', 'cosmetic:trail_partner_op'] } });
            // the partner owns its partner cosmetics for free; everybody else can buy them alone or as bundle
            const [carolOwned] = await h.pool.query("SELECT item FROM lux_owned WHERE uuid = 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0' AND source = 'partner'");
            assert.deepStrictEqual(carolOwned.map((r) => r.item).sort(), ['cosmetic:shield_partner_op', 'cosmetic:trail_partner_op']);
            const forSale = await h.request({ url: '/api/lux/shop', token: alice });
            const leo = forSale.body.bundles.find((x) => x.slug === 'partner-itzleobtw');
            assert.ok(leo && leo.name === 'ItzLeoBTW Bundle' && leo.price < leo.original, JSON.stringify(forSale.body.bundles));
            assert.ok(leo.items.some((x) => (x.item || x) === 'cosmetic:kill_partner_op'), 'kill effect is in the partner bundle');
            assert.ok(leo.items.some((x) => (x.item || x) === 'cosmetic:hit_partner_op'), 'hit effect is in the partner bundle');
            // second partner bundle next to the first one, for one week; its items stay for sale alone
            const jona = ['cosmetic:back_partner_jonathanvy', 'cosmetic:wings_partner_jonathanvy'];
            const jb = forSale.body.bundles.find((x) => x.slug === 'partner-jonathanvy');
            assert.ok(jb && jb.name === 'Jonathanvy Bundle', JSON.stringify(forSale.body.bundles));
            assert.deepStrictEqual([jb.items.map((x) => x.item), jb.original, jb.price], [jona, 9500, 7600]);
            assert.ok(jb.until > clock + 6 * 24 * 3600 * 1000 && jb.until <= clock + 7 * 24 * 3600 * 1000, 'one week');
            const pickable = (await h.request({ url: '/api/lux/admin/prices' })).body.items.map((x) => x.item);
            assert.ok(jona.every((i) => pickable.includes(i)), 'admin can assign them');
            const before = clock;
            clock = jb.until + 11000;
            const ended = await h.request({ url: '/api/lux/shop', token: alice });
            assert.ok(!ended.body.bundles.some((x) => x.slug === 'partner-jonathanvy')
                && ended.body.bundles.some((x) => x.slug === 'partner-itzleobtw') && jona.every((i) => i in ended.body.prices), 'gone after a week');
            assert.strictEqual(ended.status, 200);
            clock = before;
            // start of the server again (pg-mem cannot repeat CREATE/ALTER TABLE, the tables exist already)
            const restart = { query: (sql, p) => (/^\s*(CREATE|ALTER)/.test(sql) ? null : h.pool.query(sql, p)) };
            const seed = () => require('../server/lux/luxStore').createStoreTables(restart);
            const ends = async () => (await h.pool.query("SELECT ends_at FROM lux_bundles WHERE slug = 'partner-jonathanvy'"))[0].map((r) => Number(r.ends_at));
            const week = await ends();
            clock += 3600 * 1000;
            await seed();
            assert.deepStrictEqual(await ends(), week, 'a restart does not extend the week');
            await h.pool.query("DELETE FROM lux_bundles WHERE slug = 'partner-jonathanvy'");
            await seed();
            assert.deepStrictEqual(await ends(), [], 'deleted stays deleted');
            clock = before;
            await h.request({ method: 'PUT', url: '/api/lux/admin/creators-settings', body: {
                days: 14, commission: 10, monthlyCap: 10000,
                milestones: [{ id: 'm1', buyers: 1, count: 3, credits: 100 }, { id: 'm2', buyers: 2, count: 2, credits: 0, partnerItem: 0 }]
            } });
            const own = await h.request({ method: 'POST', url: '/api/lux/creator-code', token: carol, body: { code: 'carol' } });
            assert.strictEqual(own.status, 400, 'own code not allowed');
            const bad = await h.request({ method: 'POST', url: '/api/lux/creator-code', token: alice, body: { code: 'NOPE' } });
            assert.strictEqual(bad.status, 404);
            const set = await h.request({ method: 'POST', url: '/api/lux/creator-code', token: alice, body: { code: ' carol ' } });
            assert.strictEqual(set.status, 200, JSON.stringify(set.body));
            assert.strictEqual(set.body.active.code, 'CAROL');
            assert.strictEqual(set.body.active.expiresAt - set.body.active.since, 14 * 86400000);
            const shopView = await h.request({ url: '/api/lux/shop', token: alice });
            assert.strictEqual(shopView.body.creatorCode.code, 'CAROL');
            const players = await h.request({ url: `/api/lux/players?uuids=c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0`, token: alice });
            assert.strictEqual(players.body.players.c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0.partner, true);
            // Alice buys for 2500 with 500 bound coins: commission only on the 2000 normal coins.
            await h.pool.query('UPDATE lux_players SET credits = 5000, bound_credits = 500 WHERE uuid = ?', [ALICE]);
            const carolBefore = Number((await h.pool.query('SELECT credits FROM lux_players WHERE uuid = ?', ['c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0']))[0][0].credits);
            const item = Object.entries(shopView.body.prices).find(([k, v]) => k.startsWith('cosmetic:') && v === 2500 && !shopView.body.owned.includes(k))[0];
            const buy = await h.request({ method: 'POST', url: '/api/lux/shop/buy', token: alice, body: { item } });
            assert.strictEqual(buy.status, 200, JSON.stringify(buy.body));
            assert.strictEqual(buy.body.bound, 0);
            assert.strictEqual(buy.body.credits, 3000);
            const carolAfter = Number((await h.pool.query('SELECT credits FROM lux_players WHERE uuid = ?', ['c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0']))[0][0].credits);
            assert.strictEqual(carolAfter - carolBefore, 200);
            // milestone 1 (1 buyer) generated 3 codes with 100 coins
            const [codes] = await h.pool.query("SELECT code, credits FROM lux_redeem_codes WHERE batch LIKE 'creator-%'");
            assert.strictEqual(codes.length, 3);
            assert.ok(codes.every((x) => Number(x.credits) === 100 && x.code.startsWith('CAROL-')));
            // Creator dashboard on the website (Carol's MC account linked to a web user).
            const carolUser = await h.createUser({ googleId: 'g-carol', username: 'carol' });
            await h.pool.query('UPDATE lux_players SET user_id = ? WHERE uuid = ?', [carolUser, 'c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0']);
            h.setSessionUser({ id: carolUser, username: 'carol', role: 'user' });
            const dash = await h.request({ url: '/api/lux/account/creator' });
            assert.strictEqual(dash.status, 200);
            const d = dash.body.creators[0];
            assert.strictEqual(d.buyers, 1);
            assert.strictEqual(d.earnedTotal, 200);
            assert.strictEqual(d.milestones[0].codes.length, 3);
            assert.strictEqual(d.overlays.length, 8);
            const ov = await h.request({ method: 'PUT', url: '/api/lux/account/creator/overlay', body: { id: d.id, overlay: { color: '#ff0000', text: '<b>Hi</b>' } } });
            assert.strictEqual(ov.status, 200);
            for (let n = 1; n <= 8; n++) {
                const page = await h.request({ url: `/api/lux/overlay/CAROL/${n}` });
                assert.strictEqual(page.status, 200);
                const html = typeof page.body === 'string' ? page.body : page.text;
                assert.ok(html.includes('#ff0000'), `overlay ${n} colour`);
                assert.ok(!html.includes('<b>Hi</b>'), 'escaped');
            }
            // Change the code to nothing; expired after 14 days.
            clock += 15 * 86400000;
            const after = await h.request({ url: '/api/lux/creator-code', token: alice });
            assert.strictEqual(after.body.active, null);
            await h.request({ method: 'POST', url: '/api/lux/creator-code', token: alice, body: { code: 'CAROL' } });
            const del = await h.request({ method: 'DELETE', url: '/api/lux/creator-code', token: alice });
            assert.strictEqual(del.body.active, null);
            // Admin deletes the creator for good: code gone, partner flag gone, code can't be used any more.
            await h.request({ method: 'POST', url: '/api/lux/creator-code', token: alice, body: { code: 'CAROL' } });
            h.setSessionUser(admin);
            const all = await h.request({ url: '/api/lux/admin/creators' });
            const carolC = all.body.creators.find(x => x.code === 'CAROL');
            const gone = await h.request({ method: 'DELETE', url: `/api/lux/admin/creators/${carolC.id}` });
            assert.strictEqual(gone.status, 200, JSON.stringify(gone.body));
            const list2 = await h.request({ url: '/api/lux/admin/creators' });
            assert.ok(!list2.body.creators.some(x => x.code === 'CAROL'), 'creator deleted');
            assert.ok(!list2.body.partners.some(x => x.name === 'Carol'), 'no longer partner');
            const use = await h.request({ url: '/api/lux/creator-code', token: alice });
            assert.strictEqual(use.body.active, null, 'supporters lose the deleted code');
            const again = await h.request({ method: 'POST', url: '/api/lux/creator-code', token: alice, body: { code: 'CAROL' } });
            assert.notStrictEqual(again.status, 200, 'deleted code does not work');
        } finally {
            Date.now = realNow;
        }
    });

    await test('a big photo is scaled down instead of rejected', async () => {
        const sharp = require('sharp');
        const carol = (await login('Carol')).body.token;
        // 3000x2000 noise: far over 2048 px, and as PNG far over 1 MB
        const w = 3000, hh = 2000, raw = Buffer.alloc(w * hh * 3);
        for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761 >>> 13) & 255;
        const photo = await sharp(raw, { raw: { width: w, height: hh, channels: 3 } }).jpeg({ quality: 90 }).toBuffer();
        const up = await h.request({ method: 'PUT', url: '/api/lux/me/cape-image', token: carol, body: photo, headers: { 'Content-Type': 'image/png' } });
        assert.strictEqual(up.status, 200, JSON.stringify(up.body));
        const img = await h.request({ url: `/api/lux/images/${up.body.hash}.png`, token: carol, raw: true });
        const meta = await sharp(img.body).metadata();
        assert.ok(img.body.length <= 1024 * 1024, 'stored PNG fits 1 MB');
        assert.ok(meta.width <= 2048 && meta.height <= 2048);
        assert.ok(Math.abs(meta.width / meta.height - 1.5) < 0.02, 'keeps the aspect ratio');
    });

    await test('redeem codes: admin creates, players redeem with limits', async () => {
        const carol = (await login('Carol')).body.token;
        const CAROL = known.Carol;
        h.setSessionUser(uploader);
        const denied = await h.request({ method: 'POST', url: '/api/lux/admin/codes', body: { code: 'NOPE', credits: 5 } });
        assert.strictEqual(denied.status, 403, 'only admins create codes');
        h.setSessionUser(admin);
        const empty = await h.request({ method: 'POST', url: '/api/lux/admin/codes', body: { code: 'EMPTY' } });
        assert.strictEqual(empty.status, 400, 'a code has to give something');
        const badItem = await h.request({ method: 'POST', url: '/api/lux/admin/codes', body: { code: 'BAD', items: ['cosmetic:nope_nope'] } });
        assert.strictEqual(badItem.status, 400);
        const c1 = await h.request({
            method: 'POST', url: '/api/lux/admin/codes',
            body: { code: ' winter-2026 ', credits: 300, items: ['cosmetic:crown'], perPlayer: 2, maxPlayers: 2, note: 'Winter event' }
        });
        assert.strictEqual(c1.status, 200, JSON.stringify(c1.body));
        assert.strictEqual(c1.body.codes[0].code, 'WINTER-2026');
        const dup = await h.request({ method: 'POST', url: '/api/lux/admin/codes', body: { code: 'WINTER-2026', credits: 1 } });
        assert.strictEqual(dup.status, 409);

        const before = Number((await h.pool.query('SELECT credits FROM lux_players WHERE uuid = ?', [CAROL]))[0][0].credits);
        const r1 = await h.request({ method: 'POST', url: '/api/lux/redeem', token: carol, body: { code: 'winter-2026' } });
        assert.strictEqual(r1.status, 200, JSON.stringify(r1.body));
        assert.strictEqual(r1.body.credits, before + 300);
        assert.deepStrictEqual(r1.body.reward.items, ['cosmetic:crown']);
        assert.ok(r1.body.owned.includes('cosmetic:crown'));
        // second time (perPlayer 2): only the credits, the crown is already owned
        const r2 = await h.request({ method: 'POST', url: '/api/lux/redeem', token: carol, body: { code: 'WINTER-2026' } });
        assert.strictEqual(r2.status, 200);
        assert.deepStrictEqual(r2.body.reward.items, []);
        assert.strictEqual(r2.body.credits, before + 600);
        const r3 = await h.request({ method: 'POST', url: '/api/lux/redeem', token: carol, body: { code: 'WINTER-2026' } });
        assert.strictEqual(r3.status, 400, 'per player limit');
        assert.ok(/2 times/.test(r3.body.error));
        const a1 = await h.request({ method: 'POST', url: '/api/lux/redeem', token: alice, body: { code: 'WINTER-2026' } });
        assert.strictEqual(a1.status, 200, 'second player');
        const b1 = await h.request({ method: 'POST', url: '/api/lux/redeem', token: bob, body: { code: 'WINTER-2026' } });
        assert.strictEqual(b1.status, 400, 'max players reached');
        assert.ok(/used up/.test(b1.body.error));
        const log = (await h.pool.query("SELECT reason, actor FROM lux_credit_log WHERE uuid = ? AND reason = 'code WINTER-2026'", [CAROL]))[0];
        assert.strictEqual(log.length, 2);

        h.setSessionUser(admin);
        const list = await h.request({ url: '/api/lux/admin/codes' });
        const w = list.body.codes.find((c) => c.code === 'WINTER-2026');
        assert.strictEqual(w.players, 2);
        assert.strictEqual(w.uses, 3);
        const uses = await h.request({ url: `/api/lux/admin/codes/${w.id}/uses` });
        assert.strictEqual(uses.body.uses.length, 3);

        // expired and switched-off codes
        const old = await h.request({ method: 'POST', url: '/api/lux/admin/codes', body: { code: 'OLD', credits: 5, expiresAt: Date.now() - 1000 } });
        assert.strictEqual(old.status, 200);
        const ex = await h.request({ method: 'POST', url: '/api/lux/redeem', token: bob, body: { code: 'old' } });
        assert.strictEqual(ex.status, 400);
        assert.ok(/expired/.test(ex.body.error));
        const off = await h.request({ method: 'PUT', url: `/api/lux/admin/codes/${old.body.codes[0].id}`, body: { active: false, expiresAt: null } });
        assert.strictEqual(off.status, 200);
        assert.strictEqual(off.body.code.active, false);
        const ex2 = await h.request({ method: 'POST', url: '/api/lux/redeem', token: bob, body: { code: 'OLD' } });
        assert.strictEqual(ex2.status, 400);
        assert.ok(/not valid/.test(ex2.body.error));

        // nothing left to give does not use up a redemption
        const only = await h.request({ method: 'POST', url: '/api/lux/admin/codes', body: { code: 'CROWN', items: ['cosmetic:crown'] } });
        assert.strictEqual(only.status, 200);
        const have = await h.request({ method: 'POST', url: '/api/lux/redeem', token: carol, body: { code: 'CROWN' } });
        assert.strictEqual(have.status, 400);
        assert.ok(/already have everything/.test(have.body.error));

        // bulk random codes, single use each, whole shop
        const bulk = await h.request({ method: 'POST', url: '/api/lux/admin/codes', body: { amount: 5, prefix: 'gift', freeShop: true, maxPlayers: 1 } });
        assert.strictEqual(bulk.status, 200, JSON.stringify(bulk.body));
        assert.strictEqual(bulk.body.codes.length, 5);
        assert.ok(bulk.body.codes.every((c) => /^GIFT-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(c.code)));
        assert.strictEqual(new Set(bulk.body.codes.map((c) => c.code)).size, 5);
        const fs1 = await h.request({ method: 'POST', url: '/api/lux/redeem', token: alice, body: { code: bulk.body.codes[0].code.toLowerCase() } });
        assert.strictEqual(fs1.status, 200, JSON.stringify(fs1.body));
        assert.strictEqual(fs1.body.reward.freeShop, true);
        const aliceRow = (await h.pool.query('SELECT free_shop_at FROM lux_players WHERE uuid = ?', [ALICE]))[0][0];
        assert.ok(Number(aliceRow.free_shop_at) > 0);
        const del = await h.request({ method: 'DELETE', url: `/api/lux/admin/codes/batch/${bulk.body.codes[0].batch}` });
        assert.strictEqual(del.body.deleted, 5);

        // website: for a linked Minecraft account only
        const web = await h.request({ method: 'POST', url: '/api/lux/admin/codes', body: { code: 'WEB-1', credits: 50, items: ['cosmetic:top_hat'] } });
        assert.strictEqual(web.status, 200);
        const fanId = await h.createUser({ googleId: 'g-fan', username: 'fan' });
        h.setSessionUser({ id: fanId, username: 'fan', role: 'user' });
        const notLinked = await h.request({ method: 'POST', url: '/api/lux/account/redeem', body: { code: 'WEB-1' } });
        assert.strictEqual(notLinked.status, 400);
        await h.pool.query('UPDATE lux_players SET user_id = ? WHERE uuid = ?', [fanId, CAROL]);
        const other = await h.request({ method: 'POST', url: '/api/lux/account/redeem', body: { code: 'WEB-1', uuid: BOB } });
        assert.strictEqual(other.status, 403, 'not your Minecraft account');
        const ok = await h.request({ method: 'POST', url: '/api/lux/account/redeem', body: { code: 'WEB-1', uuid: CAROL } });
        assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
        assert.strictEqual(ok.body.player.name, 'Carol');
        const gifts = (await h.pool.query("SELECT from_name FROM lux_gifts WHERE to_uuid = ? AND item = 'cosmetic:top_hat'", [CAROL]))[0];
        assert.strictEqual(gifts.length, 1, 'website redemption shows the gift pop-up in the game');
        h.setSessionUser(null);
    });

    await test('redeem codes: wrong codes are throttled', async () => {
        // (the switched-off code above already counted as one wrong try)
        let wrong = 0;
        let status = 0;
        for (let i = 0; i < 12 && status !== 429; i++) {
            status = (await h.request({ method: 'POST', url: '/api/lux/redeem', token: bob, body: { code: `WRONG${i}` } })).status;
            if (status === 404) wrong++;
        }
        assert.strictEqual(status, 429);
        assert.ok(wrong >= 8 && wrong <= 10, `${wrong} wrong codes before the lock`);
    });

    h.stop();
    if (failures) {
        console.error(`\n${failures} test(s) failed`);
        process.exit(1);
    }
    console.log('\nall lux cosmetics tests passed');
    process.exit(0);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
