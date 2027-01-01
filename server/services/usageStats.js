/* How many people use Lux per day, whether they come back, and which versions they are on.

   Every person is one record with the version they used last, so an update moves them to the new
   version instead of counting them a second time. Names and machine ids are only kept as a salted
   hash. Records are deleted after 180 days without use, daily numbers after 400 days.
   Only people who share usage data get here (see getLiveStats in server.js). */

const crypto = require('crypto');
const luxTime = require('../lux/luxTime');

const DAY = 24 * 60 * 60 * 1000;
const KEEP_PEOPLE = 180 * DAY;
const KEEP_DAYS = 400;
const MAX_PEOPLE = 50000;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,29}$/;

const empty = (now = Date.now()) => ({ salt: crypto.randomBytes(16).toString('hex'), since: now, people: {}, days: {} });

/** Brings a loaded record into shape; anything unusable starts from zero. */
function load(data, now = Date.now()) {
    const ok = data && typeof data === 'object' && typeof data.salt === 'string' && Number(data.since) > 0;
    return ok ? { salt: data.salt, since: Number(data.since), people: data.people || {}, days: data.days || {} } : empty(now);
}

const keyOf = (usage, kind, value) => `${kind}:${crypto.createHmac('sha256', usage.salt).update(String(value)).digest('hex').slice(0, 20)}`;

/**
 * @param people     entries of mergePeople()
 * @param firstSeen  (machineId) => time this machine was first seen, if known from before
 */
function record(usage, people, { now = Date.now(), firstSeen = () => null } = {}) {
    const today = luxTime.day(now);
    const { people: saved } = usage;
    for (const p of people) {
        const byMachine = p.machineId ? keyOf(usage, 'm', p.machineId) : null;
        const key = p.name ? keyOf(usage, 'n', p.name) : byMachine;
        if (!key) continue;
        const day = usage.days[today] = usage.days[today] || { active: 0, fresh: 0, played: 0 };

        // Signed in since the last look: what was noted for the machine belongs to this person.
        const guest = byMachine && key !== byMachine ? saved[byMachine] : null;
        if (guest) {
            delete saved[byMachine];
            if (!saved[key]) saved[key] = guest;
            else if (guest.day === today && saved[key].day === today) {
                day.active = Math.max(0, day.active - 1);
                if (luxTime.day(guest.first) === today) day.fresh = Math.max(0, day.fresh - 1);
                if (guest.played === today && saved[key].played === today) day.played = Math.max(0, day.played - 1);
            }
        }

        const earlier = [p.machineId ? Number(firstSeen(p.machineId)) : 0, Number(p.since)].filter((t) => t > 0);
        let me = saved[key];
        if (!me) {
            if (Object.keys(saved).length >= MAX_PEOPLE) continue;
            me = saved[key] = { first: Math.min(now, ...earlier), last: now };
        }
        if (me.day !== today) {
            me.day = today;
            day.active++;
            if (luxTime.day(me.first) === today) day.fresh++;
        }
        if (p.playing && me.played !== today) {
            me.played = today;
            day.played++;
        }
        me.last = now;
        for (const [field, value] of [['launcher', p.launcherVersion], ['mod', p.modVersion], ['game', p.gameVersion]]) {
            if (value && VERSION.test(value)) me[field] = String(value);
        }
    }
}

function prune(usage, now = Date.now()) {
    for (const [key, p] of Object.entries(usage.people)) if (!(p.last > now - KEEP_PEOPLE)) delete usage.people[key];
    const oldest = luxTime.addDays(luxTime.day(now), -KEEP_DAYS);
    for (const day of Object.keys(usage.days)) if (day < oldest) delete usage.days[day];
}

/** The numbers for the admin panel. Contains no keys and no single person. */
function summary(usage, now = Date.now()) {
    const all = Object.values(usage.people);
    const month = all.filter((p) => p.last > now - 30 * DAY);
    const versions = (field) => {
        const out = Object.create(null);
        for (const p of month) if (p[field]) out[p[field]] = (out[p[field]] || 0) + 1;
        return out;
    };
    const today = luxTime.day(now);
    const start = luxTime.day(usage.since);
    const days = [];
    for (let i = 29; i >= 0; i--) {
        const day = luxTime.addDays(today, -i);
        if (day >= start) days.push({ day, active: 0, fresh: 0, played: 0, ...usage.days[day] });
    }
    // Only people who were new after counting began: of the older ones only those who stayed are known.
    const cohort = all.filter((p) => p.first >= usage.since && p.first > now - 60 * DAY && p.first <= now - 7 * DAY);
    return {
        since: usage.since,
        days,
        week: all.filter((p) => p.last > now - 7 * DAY).length,
        month: month.length,
        newWeek: all.filter((p) => p.first > now - 7 * DAY).length,
        returning: { of: cohort.length, stayed: cohort.filter((p) => p.last - p.first >= 7 * DAY).length },
        launcherVersions: versions('launcher'),
        modVersions: versions('mod'),
        gameVersions: versions('game'),
    };
}

module.exports = { empty, load, record, prune, summary };
