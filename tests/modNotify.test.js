/* Discord alerts for moderation (modNotify.js) and the merged online number (onlineStats.js).
   Run with: node tests/modNotify.test.js */

const assert = require('assert');
const { Harness } = require('./luxcloudHarness');
const { createModNotify } = require('../server/services/modNotify');
const { mergeOnline } = require('../server/services/onlineStats');

const URL_OK = `https://discord.com/api/webhooks/123456789012345678/${'aB3_-'.repeat(13)}`;
const ME = '213237269000000000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
    const h = new Harness();
    await h.start({ mount: () => {} });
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

    const sent = [];
    let answers = [];
    const fetchImpl = async (url, o) => {
        sent.push({ url, body: JSON.parse(o.body) });
        const a = answers.shift() || { status: 204 };
        if (a.fail) throw new Error('offline');
        return { ok: a.status < 300, status: a.status, headers: { get: () => a.after || null } };
    };
    const n = createModNotify({ pool: h.pool, siteUrl: 'https://lux.example', fetchImpl, collectMs: 30, retryMs: 20 });

    await test('nothing is sent before a webhook is saved', async () => {
        n.notify('cape', { Name: 'x' });
        await sleep(80);
        assert.strictEqual(sent.length, 0);
        await assert.rejects(n.test(), /save a webhook/);
    });

    await test('only real Discord webhook addresses and numeric user ids', async () => {
        for (const url of ['http://discord.com/api/webhooks/123456789012345678/' + 'a'.repeat(68), 'https://evil.example/api/webhooks/123456789012345678/' + 'a'.repeat(68),
            'https://discord.com@evil.example/api/webhooks/1/' + 'a'.repeat(68), 'https://discord.com/api/webhooks/1/x']) {
            await assert.rejects(n.save({ url }), (e) => e.status === 400);
        }
        await assert.rejects(n.save({ userId: '@fernsehheft' }), (e) => e.status === 400);
    });

    await test('the saved address never comes back in full and survives a restart', async () => {
        const v = await n.save({ url: URL_OK, userId: ME });
        assert.ok(v.configured);
        assert.ok(!JSON.stringify(v).includes('aB3_-aB3_-'));
        // pg-mem cannot run CREATE TABLE IF NOT EXISTS for a table that is there already
        const pool = { query: async (sql, p) => (/CREATE TABLE/.test(sql) ? [[]] : h.pool.query(sql, p)) };
        const again = await createModNotify({ pool, siteUrl: '', fetchImpl }).view();
        assert.strictEqual(again.configured, true);
        assert.strictEqual(again.userId, ME);
    });

    await test('several things at once are one message with one ping, user text cannot ping or format', async () => {
        n.notify('cape', { Name: '@everyone **hi** https://x.example', From: 'Bob' });
        n.notify('report', { Reason: 'spam', Details: '' });
        n.notify('unknown', {});
        n.notify('constructor', {});
        await sleep(120);
        assert.strictEqual(sent.length, 1);
        const b = sent[0].body;
        assert.ok(b.content.startsWith(`<@${ME}> 2 new things`), b.content);
        assert.deepStrictEqual(b.allowed_mentions, { parse: [], users: [ME] });
        assert.strictEqual(b.embeds.length, 2);
        assert.strictEqual(b.embeds[0].url, 'https://lux.example/admin?tab=moderation');
        assert.ok(b.embeds[0].fields[0].value.startsWith('\\@everyone \\*\\*hi'));
        assert.strictEqual(b.embeds[1].fields.length, 1, 'empty fields are left out');
    });

    await test('more than 10 are split, retries keep the message', async () => {
        sent.length = 0;
        answers = [{ fail: true }, { status: 502 }, { status: 429, after: '0.02' }];
        for (let i = 0; i < 12; i++) n.notify('version', { Name: `E${i}` });
        await sleep(600);
        assert.deepStrictEqual(sent.map((s) => s.body.embeds.length), [10, 10, 10, 10, 2]);
        assert.strictEqual((await n.view()).lastError, null);
    });

    await test('a deleted webhook is reported, not retried', async () => {
        sent.length = 0;
        answers = [{ status: 404 }];
        n.notify('virus', { File: 'abc' });
        await sleep(150);
        assert.strictEqual(sent.length, 1);
        assert.match((await n.view()).lastError, /no longer exists/);
    });

    await test('kinds and the main switch', async () => {
        sent.length = 0;
        let v = await n.save({ events: { cape: false } });
        assert.strictEqual(v.events.find((e) => e.id === 'cape').on, false);
        assert.strictEqual(v.configured, true, 'saving switches keeps the address');
        n.notify('cape', { Name: 'x' });
        await sleep(80);
        await n.save({ events: { cape: true }, enabled: false });
        n.notify('cape', { Name: 'x' });
        await sleep(80);
        assert.strictEqual(sent.length, 0);
        await n.test();
        assert.strictEqual(sent.length, 1);
    });

    await test('online number: launcher + client is one person', async () => {
        const A = 'a1a1a1a1-a1a1-a1a1-a1a1-a1a1a1a1a1a1';
        const a = A.replace(/-/g, '').toUpperCase();
        const B = 'b'.repeat(32);
        const C = 'c'.repeat(32);
        const r = mergeOnline(
            [{ uuid: A, isPlaying: true }, { uuid: B, isPlaying: false }, { uuid: null, isPlaying: false }],
            [{ uuid: a, version: '1.21.11' }, { uuid: B, version: '1.21.11' }, { uuid: C, version: '26.1' }]
        );
        assert.deepStrictEqual(r, {
            activeUsers: 4, playingUsers: 3, launcherUsers: 3, clientUsers: 3, clientOnly: 1,
            clientGameVersions: { '1.21.11': 2, '26.1': 1 },
        });
        assert.strictEqual(mergeOnline([], []).activeUsers, 0);
    });

    console.log(failures ? `\n${failures} failed` : '\nall passed');
    process.exit(failures ? 1 : 0);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
