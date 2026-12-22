/* Lux daily rewards and streaks (they replace the old "whole shop free after playtime").

   - Once per German calendar day a player picks up a reward in the game (bottom right of the
     menu). The server decides the day, the streak and the reward; the PC clock does not matter.
   - Rewards for the next 7 days are rolled in advance and stored (lux_daily_plan), so the
     timeline shows real rewards and nobody can re-roll by restarting or changing the clock.
   - Every claimed day in a row adds 1 to the streak. One missed day per 7 days is forgiven,
     otherwise the streak starts at 1 again (and the planned days are rolled again).
   - Coins from daily rewards are bound coins (lux_players.bound_credits): they buy things for
     yourself but not gifts for others, so second accounts cannot farm coins for a main account.
   - Claiming needs a few minutes of playtime that day (counted on the server from /live).
   - Special days (lux_daily_special) give a fixed reward to everybody, whatever the streak,
     e.g. 31.12./01.01. the Firework Aura 2026. Claiming them still counts for the streak.
   - Leaderboard: the 10 longest running streaks; players can hide themselves. */

const pool = require('../database/database');
const shop = require('./luxShop');
const T = require('./luxTime');

const PLAN_DAYS = 7;
const DEFAULTS = {
    /** 0 = claim right away (also on the title screen); admins can ask for playtime first */
    minPlayMinutes: 0,
    bonusEvery: 7,
    /** % chance that a bonus day gives a cosmetic instead of coins */
    cosmeticChance: 50,
    graceEvery: 7,
    tiers: [
        { from: 1, min: 50, max: 100, bonusCoins: 300, cosmeticMax: 1500 },
        { from: 7, min: 100, max: 200, bonusCoins: 500, cosmeticMax: 1500 },
        { from: 30, min: 150, max: 250, bonusCoins: 800, cosmeticMax: 3000 }
    ]
};

async function createDailyTables(connection) {
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_daily_plan (
            uuid VARCHAR(32) NOT NULL,
            day VARCHAR(10) NOT NULL,
            reward TEXT NOT NULL,
            PRIMARY KEY (uuid, day)
        )
    `);
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_daily_claims (
            uuid VARCHAR(32) NOT NULL,
            day VARCHAR(10) NOT NULL,
            reward TEXT,
            streak INTEGER NOT NULL DEFAULT 1,
            created_at BIGINT NOT NULL DEFAULT 0,
            PRIMARY KEY (uuid, day)
        )
    `);
    await connection.query('CREATE INDEX IF NOT EXISTS idx_lux_daily_claims_day ON lux_daily_claims(day)');
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_daily_special (
            day VARCHAR(10) PRIMARY KEY,
            reward TEXT NOT NULL,
            note VARCHAR(100),
            updated_at BIGINT NOT NULL DEFAULT 0
        )
    `);
    for (const col of [
        'daily_streak INTEGER NOT NULL DEFAULT 0',
        'daily_best INTEGER NOT NULL DEFAULT 0',
        'daily_last VARCHAR(10)',
        'daily_grace VARCHAR(10)',
        'day_play_date VARCHAR(10)',
        'day_play_ms BIGINT NOT NULL DEFAULT 0',
        'lb_hidden BOOLEAN NOT NULL DEFAULT FALSE'
    ]) {
        await connection.query(`ALTER TABLE lux_players ADD COLUMN IF NOT EXISTS ${col}`);
    }
    // Christmas Eve: a winter beanie for everybody; New Year: the Limited Edition Firework Aura 2026.
    const seed = [
        ['2026-12-24', { items: ['cosmetic:beanie'], coins: 300 }, 'Frohe Weihnachten'],
        ['2026-12-31', { items: ['cosmetic:aura_firework_2026'], coins: 500 }, 'Silvester 2026 - Limited Edition'],
        ['2027-01-01', { items: ['cosmetic:aura_firework_2026'], coins: 500 }, 'Neujahr 2027 - Limited Edition']
    ];
    for (const [day, reward, note] of seed) {
        await connection.query(
            'INSERT INTO lux_daily_special (day, reward, note, updated_at) VALUES (?, ?, ?, 1) ON CONFLICT (day) DO NOTHING RETURNING day',
            [day, JSON.stringify(reward), note]
        );
    }
}

function parse(text) {
    try {
        const v = JSON.parse(text || 'null');
        return v && typeof v === 'object' ? v : null;
    } catch {
        return null;
    }
}

/**
 * ctx: { requireMod, requireWeb, requireAdmin, audit, wrap, HttpError, ownedSet, store, logCredits,
 *        pendingPlay(uuid) -> ms not yet written, resetStats }
 */
function attachDaily(router, ctx) {
    const { requireMod, requireWeb, requireAdmin, audit, wrap, HttpError, store } = ctx;
    const now = () => Date.now();
    const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

    const settings = () => store.getSetting('daily', DEFAULTS);

    function tierFor(s, streak) {
        const tiers = (Array.isArray(s.tiers) && s.tiers.length ? s.tiers : DEFAULTS.tiers).slice().sort((a, b) => a.from - b.from);
        let tier = tiers[0];
        for (const t of tiers) if (streak >= t.from) tier = t;
        return tier;
    }

    const rand = (min, max) => min + Math.floor(Math.random() * (Math.max(min, max) - min + 1));
    const round10 = (v) => Math.max(10, Math.round(v / 10) * 10);

    /** A random cosmetic or emote up to `max` coins that the player does not own (or null). */
    function rollItem(owned, max, taken) {
        const prices = store.currentPrices();
        const list = Object.keys(prices).filter((i) => (i.startsWith('cosmetic:') || i.startsWith('emote:'))
            && prices[i] > 0 && prices[i] <= max && !owned.has(i) && !taken.has(i) && !(store.offer(i) || {}).limited);
        if (!list.length) return null;
        return list[Math.floor(Math.random() * list.length)];
    }

    function rollReward(s, streak, owned, taken) {
        const tier = tierFor(s, streak);
        const every = Math.max(2, Number(s.bonusEvery) || 7);
        const bonus = streak > 0 && streak % every === 0;
        if (bonus) {
            if (Math.random() * 100 < (Number(s.cosmeticChance) || 0)) {
                const item = rollItem(owned, Number(tier.cosmeticMax) || 1500, taken);
                if (item) {
                    taken.add(item);
                    return { items: [item], bonus: true };
                }
            }
            return { coins: Number(tier.bonusCoins) || 300, bonus: true };
        }
        return { coins: round10(rand(Number(tier.min) || 50, Number(tier.max) || 100)) };
    }

    async function special(day) {
        const [rows] = await pool.query('SELECT reward, note FROM lux_daily_special WHERE day = ?', [day]);
        if (!rows[0]) return null;
        const r = parse(rows[0].reward) || {};
        return { ...r, special: true, note: rows[0].note || null };
    }

    async function player(uuid) {
        const [rows] = await pool.query('SELECT * FROM lux_players WHERE uuid = ?', [uuid]);
        return rows[0] || null;
    }

    /** The streak the player would have after claiming on `day` (from what was claimed before). */
    function nextStreak(p, day, s) {
        const last = p.daily_last;
        const streak = Number(p.daily_streak || 0);
        if (!last) return { streak: 1, grace: false };
        const gap = T.diffDays(last, day);
        if (gap <= 0) return { streak, grace: false };
        if (gap === 1) return { streak: streak + 1, grace: false };
        const every = Math.max(1, Number(s.graceEvery) || 7);
        if (gap === 2 && (!p.daily_grace || T.diffDays(p.daily_grace, day) >= every)) return { streak: streak + 1, grace: true };
        return { streak: 1, grace: false };
    }

    /** Running streak right now (0 when it is already broken). */
    function currentStreak(p, today, s) {
        if (!p.daily_last) return 0;
        if (p.daily_last === today) return Number(p.daily_streak || 0);
        const n = nextStreak(p, today, s);
        return n.streak > 1 ? Number(p.daily_streak || 0) : 0;
    }

    /** Plan for today and the next days (rolled and stored when missing). */
    async function plan(p, s) {
        const today = T.day(now());
        const [rows] = await pool.query('SELECT day, reward FROM lux_daily_plan WHERE uuid = ? AND day >= ? ORDER BY day', [p.uuid, today]);
        const have = new Map(rows.map((r) => [r.day, parse(r.reward)]));
        const [claims] = await pool.query('SELECT day, reward, streak FROM lux_daily_claims WHERE uuid = ? AND day = ?', [p.uuid, today]);
        const claimedToday = claims[0] || null;
        const owned = await ctx.ownedSet(p.uuid);
        const taken = new Set();
        for (const r of have.values()) for (const i of (r && r.items) || []) taken.add(i);
        const startStreak = claimedToday ? Number(claimedToday.streak) : nextStreak(p, today, s).streak;
        const days = [];
        for (let i = 0; i < PLAN_DAYS; i++) {
            const day = T.addDays(today, i);
            const streak = startStreak + i;
            let reward = have.get(day);
            if (!reward) {
                reward = rollReward(s, streak, owned, taken);
                await pool.query('INSERT INTO lux_daily_plan (uuid, day, reward) VALUES (?, ?, ?) ON CONFLICT (uuid, day) DO NOTHING RETURNING day',
                    [p.uuid, day, JSON.stringify(reward)]);
            }
            const sp = await special(day);
            const shown = sp || reward;
            days.push({
                day, streak,
                reward: { coins: shown.coins || 0, items: shown.items || [], names: (shown.items || []).map((x) => shop.itemName(x)) },
                bonus: Boolean(reward.bonus), special: Boolean(sp), note: sp ? sp.note : null,
                claimed: i === 0 && Boolean(claimedToday)
            });
        }
        if (claimedToday) {
            const got = parse(claimedToday.reward) || {};
            days[0].reward = { coins: got.coins || 0, items: got.items || [], names: (got.items || []).map((x) => shop.itemName(x)) };
        }
        return days;
    }

    async function playToday(p) {
        const today = T.day(now());
        const stored = p.day_play_date === today ? Number(p.day_play_ms || 0) : 0;
        return stored + (ctx.pendingPlay ? ctx.pendingPlay(p.uuid) : 0);
    }

    async function status(p) {
        const s = await settings();
        const today = T.day(now());
        const days = await plan(p, s);
        const playMs = await playToday(p);
        const minPlayMs = Math.max(0, Number(s.minPlayMinutes) || 0) * 60000;
        // yesterday's box for the mod's home screen bar: picked up (with what) or missed
        const yday = T.addDays(today, -1);
        const [yc] = await pool.query('SELECT reward FROM lux_daily_claims WHERE uuid = ? AND day = ?', [p.uuid, yday]);
        let yesterday;
        if (yc[0]) {
            const got = parse(yc[0].reward) || {};
            yesterday = { day: yday, claimed: true, reward: { coins: got.coins || 0, items: got.items || [], names: (got.items || []).map((x) => shop.itemName(x)) } };
        } else {
            const [yp] = await pool.query('SELECT reward FROM lux_daily_plan WHERE uuid = ? AND day = ?', [p.uuid, yday]);
            const r = (yp[0] && parse(yp[0].reward)) || {};
            yesterday = { day: yday, claimed: false, reward: { coins: r.coins || 0, items: r.items || [], names: (r.items || []).map((x) => shop.itemName(x)) } };
        }
        return {
            yesterday,
            day: today,
            claimed: days[0].claimed,
            canClaim: !days[0].claimed && playMs >= minPlayMs,
            playMs, minPlayMs,
            streak: currentStreak(p, today, s),
            best: Number(p.daily_best || 0),
            nextReset: T.nextMidnight(now()),
            serverNow: now(),
            days,
            leaderboardHidden: Boolean(p.lb_hidden)
        };
    }

    async function claim(p) {
        const s = await settings();
        const t = now();
        const today = T.day(t);
        const minPlayMs = Math.max(0, Number(s.minPlayMinutes) || 0) * 60000;
        const days = await plan(p, s);
        if (days[0].claimed) throw new HttpError(400, 'You already picked up today\'s reward. Come back tomorrow!');
        if ((await playToday(p)) < minPlayMs) {
            throw new HttpError(400, `Play ${Math.ceil(minPlayMs / 60000)} minutes today, then you can pick up your reward.`);
        }
        const next = nextStreak(p, today, s);
        const [plannedRows] = await pool.query('SELECT reward FROM lux_daily_plan WHERE uuid = ? AND day = ?', [p.uuid, today]);
        const planned = (plannedRows[0] && parse(plannedRows[0].reward)) || rollReward(s, next.streak, await ctx.ownedSet(p.uuid), new Set());
        const sp = await special(today);
        const reward = sp || planned;
        // the row is the lock: only one claim per account and day
        const [ins] = await pool.query(
            'INSERT INTO lux_daily_claims (uuid, day, reward, streak, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (uuid, day) DO NOTHING RETURNING uuid',
            [p.uuid, today, JSON.stringify(reward), next.streak, t]
        );
        if (!ins.rows || !ins.rows.length) throw new HttpError(400, 'You already picked up today\'s reward. Come back tomorrow!');
        const owned = await ctx.ownedSet(p.uuid);
        const given = [];
        for (const item of reward.items || []) {
            if (owned.has(item)) continue;
            const [got] = await pool.query(
                'INSERT INTO lux_owned (uuid, item, price, source, acquired_at) VALUES (?, ?, 0, ?, ?) ON CONFLICT (uuid, item) DO NOTHING RETURNING uuid',
                [p.uuid, item, 'daily', t]
            );
            if (got.rows && got.rows.length) given.push(item);
        }
        let coins = Number(reward.coins || 0);
        // everything already owned and no coins: coins of the bonus instead
        if ((reward.items || []).length && !given.length && !coins) coins = Number(tierFor(s, next.streak).bonusCoins) || 300;
        let bal = null;
        if (coins > 0) {
            const [upd] = await pool.query(
                'UPDATE lux_players SET bound_credits = bound_credits + ? WHERE uuid = ? RETURNING credits, bound_credits', [coins, p.uuid]
            );
            bal = upd.rows[0];
            await ctx.logCredits(p.uuid, coins, Number(bal.credits) + Number(bal.bound_credits), `daily reward day ${next.streak}`, 'daily');
        }
        const best = Math.max(Number(p.daily_best || 0), next.streak);
        await pool.query(
            'UPDATE lux_players SET daily_streak = ?, daily_best = ?, daily_last = ?, daily_grace = ? WHERE uuid = ?',
            [next.streak, best, today, next.grace ? today : (p.daily_grace || null), p.uuid]
        );
        // streak started again: the planned days were rolled for a longer streak - roll them again
        if (next.streak === 1) await pool.query('DELETE FROM lux_daily_plan WHERE uuid = ? AND day > ?', [p.uuid, today]);
        await pool.query('DELETE FROM lux_daily_plan WHERE uuid = ? AND day < ?', [p.uuid, T.addDays(today, -1)]);
        if (given.length && ctx.resetStats) ctx.resetStats();
        if (!bal) {
            const [r] = await pool.query('SELECT credits, bound_credits FROM lux_players WHERE uuid = ?', [p.uuid]);
            bal = r[0];
        }
        return {
            ok: true,
            reward: { coins, items: given, names: given.map((i) => shop.itemName(i)), special: Boolean(sp), note: sp ? sp.note : null },
            streak: next.streak, best,
            credits: Number(bal.credits) + Number(bal.bound_credits),
            bound: Number(bal.bound_credits),
            owned: [...(await ctx.ownedSet(p.uuid))]
        };
    }

    // ------------------------------------------------------------------ mod
    router.get('/daily', wrap(async (req, res) => {
        const p = await requireMod(req);
        res.set('Cache-Control', 'no-store');
        res.json(await status(p));
    }));

    router.post('/daily/claim', wrap(async (req, res) => {
        const p = await requireMod(req);
        res.json(await claim(p));
    }));

    router.post('/daily/leaderboard', wrap(async (req, res) => {
        const p = await requireMod(req);
        await pool.query('UPDATE lux_players SET lb_hidden = ? WHERE uuid = ?', [req.body && req.body.hidden === true, p.uuid]);
        res.json({ ok: true, hidden: req.body && req.body.hidden === true });
    }));

    // ------------------------------------------------------------------ website
    async function leaderboard(limit = 10) {
        const s = await settings();
        const today = T.day(now());
        // still running: claimed today, yesterday, or (grace) the day before
        const since = T.addDays(today, -Math.max(1, 2));
        const [rows] = await pool.query(
            `SELECT uuid, name, daily_streak, daily_best, daily_last, daily_grace FROM lux_players
             WHERE lb_hidden = FALSE AND daily_streak > 0 AND daily_last >= ? ORDER BY daily_streak DESC, daily_best DESC, name LIMIT ?`,
            [since, limit * 3]
        );
        return rows.filter((r) => currentStreak(r, today, s) > 0).slice(0, limit)
            .map((r, i) => ({ rank: i + 1, uuid: r.uuid, name: r.name, streak: Number(r.daily_streak), best: Number(r.daily_best) }));
    }

    router.get('/leaderboard/streaks', wrap(async (req, res) => {
        res.set('Cache-Control', 'public, max-age=60');
        res.json({ players: await leaderboard(10), updatedAt: now() });
    }));

    router.get('/account/daily', wrap(async (req, res) => {
        const user = requireWeb(req);
        const [rows] = await pool.query('SELECT * FROM lux_players WHERE user_id = ? ORDER BY last_seen DESC', [user.id]);
        const s = await settings();
        const today = T.day(now());
        res.json({
            players: rows.map((p) => ({
                uuid: p.uuid, name: p.name, streak: currentStreak(p, today, s), best: Number(p.daily_best || 0),
                leaderboardHidden: Boolean(p.lb_hidden), lastClaim: p.daily_last || null
            }))
        });
    }));

    router.post('/account/daily/leaderboard', wrap(async (req, res) => {
        const user = requireWeb(req);
        const uuid = String((req.body && req.body.uuid) || '').replace(/-/g, '').toLowerCase();
        const [upd] = await pool.query('UPDATE lux_players SET lb_hidden = ? WHERE uuid = ? AND user_id = ? RETURNING uuid',
            [req.body && req.body.hidden === true, uuid, user.id]);
        if (!upd.rows || !upd.rows.length) throw new HttpError(403, 'That Minecraft account is not linked to your Lux account.');
        res.json({ ok: true });
    }));

    // ------------------------------------------------------------------ admin
    router.get('/admin/daily', wrap(async (req, res) => {
        requireAdmin(req);
        const s = await settings();
        const [sp] = await pool.query('SELECT day, reward, note FROM lux_daily_special WHERE day >= ? ORDER BY day', [T.addDays(T.day(now()), -7)]);
        const [byDay] = await pool.query(
            'SELECT day, COUNT(*) AS n FROM lux_daily_claims WHERE day >= ? GROUP BY day ORDER BY day', [T.addDays(T.day(now()), -13)]
        );
        const [coins] = await pool.query("SELECT COALESCE(SUM(delta), 0) AS n FROM lux_credit_log WHERE actor = 'daily'");
        const [items] = await pool.query("SELECT COUNT(*) AS n FROM lux_owned WHERE source = 'daily'");
        res.json({
            settings: s,
            special: sp.map((r) => ({ day: r.day, reward: parse(r.reward) || {}, note: r.note || '' })),
            claimsByDay: byDay.map((r) => ({ day: r.day, claims: Number(r.n) })),
            coinsGiven: Number(coins[0].n || 0),
            itemsGiven: Number(items[0].n || 0),
            leaderboard: await leaderboard(10),
            today: T.day(now())
        });
    }));

    router.put('/admin/daily/settings', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const b = req.body || {};
        const tiers = Array.isArray(b.tiers) ? b.tiers : [];
        const okTier = (t) => t && isInt(t.from, 1, 10000) && isInt(t.min, 0, 100000) && isInt(t.max, 0, 100000) && t.max >= t.min
            && isInt(t.bonusCoins, 0, 100000) && isInt(t.cosmeticMax, 0, 1000000);
        if (!tiers.length || tiers.length > 10 || !tiers.every(okTier) || !tiers.some((t) => t.from === 1)) {
            throw new HttpError(400, 'Tiers: 1-10 rows, one starting at day 1, whole numbers, max >= min.');
        }
        if (!isInt(b.minPlayMinutes, 0, 600) || !isInt(b.bonusEvery, 2, 60) || !isInt(b.cosmeticChance, 0, 100) || !isInt(b.graceEvery, 1, 365)) {
            throw new HttpError(400, 'Invalid numbers.');
        }
        const value = {
            minPlayMinutes: b.minPlayMinutes, bonusEvery: b.bonusEvery, cosmeticChance: b.cosmeticChance, graceEvery: b.graceEvery,
            tiers: tiers.map((t) => ({ from: t.from, min: t.min, max: t.max, bonusCoins: t.bonusCoins, cosmeticMax: t.cosmeticMax }))
        };
        await store.setSetting('daily', value, admin.username);
        await audit(admin, 'lux_daily.settings', 'lux_daily', 'settings', JSON.stringify(value).slice(0, 300));
        res.json({ success: true, settings: value });
    }));

    // Special reward for one day or a range of days: { from, to?, coins?, items?, note? }
    router.post('/admin/daily/special', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        const b = req.body || {};
        const from = String(b.from || '');
        const to = String(b.to || b.from || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || T.diffDays(from, to) < 0 || T.diffDays(from, to) > 60) {
            throw new HttpError(400, 'Invalid days (at most 60 at once).');
        }
        const coins = b.coins === undefined || b.coins === null || b.coins === '' ? 0 : Number(b.coins);
        if (!isInt(coins, 0, 1000000)) throw new HttpError(400, 'Invalid coins.');
        const items = [...new Set((Array.isArray(b.items) ? b.items : []).map(String))];
        if (!items.every((i) => shop.ITEM_RE.test(i) && (shop.price(i) !== null || shop.isExclusive(i)))) throw new HttpError(400, 'Unknown item.');
        if (!coins && !items.length) throw new HttpError(400, 'Give coins or at least one item.');
        const note = b.note ? String(b.note).slice(0, 100) : null;
        for (let d = from; T.diffDays(d, to) >= 0; d = T.addDays(d, 1)) {
            await pool.query(
                `INSERT INTO lux_daily_special (day, reward, note, updated_at) VALUES (?, ?, ?, ?)
                 ON CONFLICT (day) DO UPDATE SET reward = EXCLUDED.reward, note = EXCLUDED.note, updated_at = EXCLUDED.updated_at RETURNING day`,
                [d, JSON.stringify({ coins, items }), note, now()]
            );
        }
        await audit(admin, 'lux_daily.special', 'lux_daily', `${from}..${to}`, `${coins} coins ${items.join(' ')}`);
        res.json({ success: true });
    }));

    router.delete('/admin/daily/special/:day', wrap(async (req, res) => {
        const admin = requireAdmin(req);
        await pool.query('DELETE FROM lux_daily_special WHERE day = ?', [String(req.params.day)]);
        await audit(admin, 'lux_daily.special.delete', 'lux_daily', String(req.params.day));
        res.json({ success: true });
    }));

    return { status, claim, leaderboard, DEFAULTS };
}

module.exports = { attachDaily, createDailyTables, DAILY_DEFAULTS: DEFAULTS };
