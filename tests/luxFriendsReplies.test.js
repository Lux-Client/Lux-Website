/* Lux friends chat: replies and reactions (own file, so the per-minute message limit is not used up by the other tests).
   Run with: node tests/luxFriendsReplies.test.js */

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
    const known = { Alice: ALICE, Bob: BOB, Carol: CAROL, Dave: DAVE };
    const hasJoined = async (name) => (known[name] ? { uuid: known[name], name } : null);
    await h.start({
        mount: (app) => {
            const createLuxRouter = require(path.join(__dirname, '..', 'server', 'routes', 'luxCosmetics.js'));
            luxRouter = createLuxRouter({ hasJoined, lookupName: async () => null, imageDir: path.join(h.storageRoot, 'lux-capes') });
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

    const base = () => `http://127.0.0.1:${h.server.address().port}/api/lux`;
    const wait = () => new Promise((r) => setTimeout(r, 1100));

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

    for (const [a, b] of [[CAROL, DAVE], [ALICE, BOB]]) {
        await h.pool.query('INSERT INTO lux_friends (a_uuid, b_uuid, created_at) VALUES (?, ?, ?) ON CONFLICT (a_uuid, b_uuid) DO NOTHING RETURNING a_uuid', [a, b, 1]);
    }

    await test('replies quote the original, also after it was edited or deleted', async () => {
        await wait();
        const first = await api(carol, 'POST', `/friends/messages/${DAVE}`, { text: 'where do we play today' });
        const id = first.body.message.id;
        assert.strictEqual(first.body.message.reply, undefined);
        const since = (await api(carol, 'GET', `/friends/chat/${DAVE}?after=${id}`)).body.now;
        const answer = await api(dave, 'POST', `/friends/messages/${CAROL}`, { text: 'on my world', replyTo: id });
        assert.strictEqual(answer.status, 200, JSON.stringify(answer.body));
        assert.deepStrictEqual(answer.body.message.reply, { id, from: CAROL, mine: false, kind: 'text', text: 'where do we play today' });
        const forCarol = await api(carol, 'GET', `/friends/chat/${DAVE}?after=${id}&changes=${since}`);
        assert.strictEqual(forCarol.body.messages.at(-1).reply.mine, true);
        await wait();
        const voice = await uploadVoice(carol, luxv(1));
        const spoken = await api(carol, 'POST', `/friends/messages/${DAVE}`, { voice: voice.body.id, replyTo: answer.body.message.id });
        assert.strictEqual(spoken.body.message.reply.text, 'on my world');
        await wait();
        const toVoice = await api(dave, 'POST', `/friends/messages/${CAROL}`, { text: 'heard it', replyTo: spoken.body.message.id });
        assert.strictEqual(toVoice.body.message.reply.kind, 'voice');
        assert.strictEqual(toVoice.body.message.reply.ms, 1000);

        await api(carol, 'POST', `/friends/message/${id}/edit`, { text: 'where do we play tomorrow' });
        const edited = await api(dave, 'GET', `/friends/chat/${CAROL}?after=${toVoice.body.message.id}&changes=${since}`);
        const seen = edited.body.edited.find((m) => m.id === answer.body.message.id);
        assert.strictEqual(seen.reply.text, 'where do we play tomorrow');
        assert.strictEqual(seen.edited, 0, 'the reply itself was not edited');

        await api(carol, 'POST', `/friends/message/${id}/delete`);
        const gone = await api(dave, 'GET', `/friends/chat/${CAROL}?after=${toVoice.body.message.id}&changes=${since}`);
        assert.deepStrictEqual(gone.body.edited.find((m) => m.id === answer.body.message.id).reply, { id, deleted: true });
    });

    await test('replies only to messages of the same chat', async () => {
        await wait();
        const secret = await api(carol, 'POST', `/friends/messages/${DAVE}`, { text: 'only for dave' });
        assert.strictEqual(secret.status, 200, JSON.stringify(secret.body));
        const foreign = await api(bob, 'POST', `/friends/messages/${ALICE}`, { text: 'show me', replyTo: secret.body.message.id });
        assert.strictEqual(foreign.status, 400);
        for (const replyTo of [0, -1, 'x', 99999999, 1e12, { a: 1 }]) {
            assert.strictEqual((await api(bob, 'POST', `/friends/messages/${ALICE}`, { text: 'show me', replyTo })).status, 400, String(replyTo));
        }
    });

    await test('reactions: both can react, toggle, count, only in the own chat', async () => {
        await wait();
        const msg = await api(dave, 'POST', `/friends/messages/${CAROL}`, { text: 'new record' });
        const id = msg.body.message.id;
        const since = (await api(dave, 'GET', `/friends/chat/${CAROL}?after=${id}`)).body.now;
        const react = (token, emoji, on) => api(token, 'POST', `/friends/message/${id}/react`, { emoji, on });
        const one = await react(carol, 'up', true);
        assert.strictEqual(one.status, 200, JSON.stringify(one.body));
        assert.deepStrictEqual(one.body.message.reactions, [{ emoji: 'up', count: 1, mine: true }]);
        await react(carol, 'up', true); // twice stays one
        await react(dave, 'up', true);
        await new Promise((r) => setTimeout(r, 5));
        await react(dave, 'fire', true);
        const st = await api(dave, 'GET', `/friends/chat/${CAROL}?after=${id}&changes=${since}`);
        assert.deepStrictEqual(st.body.edited.find((m) => m.id === id).reactions,
            [{ emoji: 'up', count: 2, mine: true }, { emoji: 'fire', count: 1, mine: true }]);
        assert.strictEqual(st.body.edited.find((m) => m.id === id).edited, 0);
        const off = await react(carol, 'up', false);
        assert.deepStrictEqual(off.body.message.reactions, [{ emoji: 'up', count: 1, mine: false }, { emoji: 'fire', count: 1, mine: false }]);
        assert.strictEqual((await react(carol, 'nope', true)).status, 400);
        assert.strictEqual((await react(carol, 'up')).status, 400);
        assert.strictEqual((await react(bob, 'up', true)).status, 404, 'not his chat');
        await api(dave, 'POST', `/friends/message/${id}/delete`);
        const [left] = await h.pool.query('SELECT * FROM lux_message_reactions WHERE message_id = ?', [id]);
        assert.strictEqual(left.length, 0);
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
