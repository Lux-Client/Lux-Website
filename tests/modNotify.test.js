/* Discord alerts for moderation (modNotify.js) and the merged online number (onlineStats.js).
   Run with: node tests/modNotify.test.js */

const assert = require('assert');
const { Harness } = require('./luxcloudHarness');
const { createModNotify } = require('../server/services/modNotify');
const { mergeOnline, mergePeople } = require('../server/services/onlineStats');
const usage = require('../server/services/usageStats');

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
            activeUsers: 4, playingUsers: 3, launcherUsers: 3, clientUsers: 3, clientOnly: 1, bothUsers: 2,
            clientGameVersions: { '1.21.11': 2, '26.1': 1 },
        });
        assert.strictEqual(mergeOnline([], []).activeUsers, 0);
    });

    await test('online number: launchers up to 2.3.49 send only the name, two PCs are one person', async () => {
        const r = mergeOnline(
            [{ uuid: null, name: 'Steve', isPlaying: false }, { uuid: null, name: 'steve', isPlaying: false }, { uuid: null, name: 'Anonymous' }, { uuid: null, name: 'Anonymous' }],
            [{ uuid: 'd'.repeat(32), name: 'Steve', version: '26.4' }]
        );
        assert.strictEqual(r.activeUsers, 3, 'Steve once, two launchers without an account stay two');
        assert.strictEqual(r.bothUsers, 1);
        assert.strictEqual(r.clientOnly, 0);
        assert.strictEqual(r.playingUsers, 1);
    });

    await test('usage: an update moves the vote, days and returning people are counted once', async () => {
        const DAY = 86400000;
        const t0 = Date.UTC(2027, 0, 1, 12);
        const u = usage.empty(t0);
        const see = (now, launchers, clients = [], firstSeen) => usage.record(u, mergePeople(launchers, clients), { now, firstSeen });
        const pc = (version, extra) => ({ name: 'Steve', machineId: 'pc-1', version, ...extra });
        see(t0, [{ name: 'Anonymous', machineId: 'pc-1', version: '2.0.0' }]); // not signed in yet
        see(t0 + 20000, [pc('2.0.0')]);
        see(t0 + 40000, [pc('2.0.1')], [{ uuid: 'd'.repeat(32), name: 'Steve', version: '26.4', mod: '1.45.0' }]);
        let s = usage.summary(u, t0 + 60000);
        assert.deepStrictEqual({ ...s.launcherVersions }, { '2.0.1': 1 });
        assert.deepStrictEqual({ ...s.gameVersions }, { '26.4': 1 });
        assert.deepStrictEqual({ ...s.modVersions }, { '1.45.0': 1 });
        assert.deepStrictEqual(s.days, [{ day: '2027-01-01', active: 1, fresh: 1, played: 1 }]);
        assert.strictEqual(s.returning.of, 0);

        // known from before: not new, and two people on the next day
        see(t0 + DAY, [pc('2.0.1'), { name: 'Alex', machineId: 'pc-2', version: '2.0.1' }], [], (id) => (id === 'pc-2' ? t0 - 90 * DAY : null));
        s = usage.summary(u, t0 + DAY);
        assert.deepStrictEqual(s.days[1], { day: '2027-01-02', active: 2, fresh: 0, played: 0 });
        assert.deepStrictEqual({ ...s.launcherVersions }, { '2.0.1': 2 });
        see(t0 + 8 * DAY, [pc('2.0.2')]);
        s = usage.summary(u, t0 + 8 * DAY);
        assert.deepStrictEqual(s.returning, { of: 1, stayed: 1 });
        assert.strictEqual(s.month, 2);

        // nothing readable is stored, odd versions are ignored, old records go
        see(t0 + 8 * DAY, [pc('<b>__proto__</b>')]);
        assert.ok(!/steve|alex|pc-1/i.test(JSON.stringify(u)));
        assert.deepStrictEqual(Object.keys(usage.summary(u, t0 + 8 * DAY).launcherVersions).sort(), ['2.0.1', '2.0.2']);
        assert.strictEqual(usage.load(JSON.parse(JSON.stringify(u))).salt, u.salt);
        usage.prune(u, t0 + 300 * DAY);
        assert.strictEqual(Object.keys(u.people).length, 0);
    });

    console.log(failures ? `\n${failures} failed` : '\nall passed');
    process.exit(failures ? 1 : 0);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
