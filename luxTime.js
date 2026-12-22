/* Calendar days in German time (Europe/Berlin). Daily rewards switch at midnight German time for
   everybody, whatever clock the player's PC has. The daily shop rotation (daily deals) switches at
   00:00 UTC instead: it uses `utc` below. */

const ZONE = 'Europe/Berlin';
const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

function parts(t) {
    const o = {};
    for (const p of fmt.formatToParts(new Date(t))) o[p.type] = p.value;
    return o;
}

/** Offset of German time to UTC at moment t, in ms (3600000 in winter, 7200000 in summer). */
function offset(t) {
    const p = parts(t);
    const local = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
    return local - Math.floor(t / 1000) * 1000;
}

/** 'YYYY-MM-DD' of moment t in German time. */
function day(t) {
    const p = parts(t);
    return `${p.year}-${p.month}-${p.day}`;
}

/** Moment (ms) when the given German day starts. */
function dayStart(d) {
    const [y, m, dd] = d.split('-').map(Number);
    const guess = Date.UTC(y, m - 1, dd);
    let t = guess - offset(guess);
    // around a DST switch the first guess can be one hour off
    if (day(t) !== d) t = guess - offset(t);
    return t;
}

/** The German day n days after d (n may be negative). */
function addDays(d, n) {
    const [y, m, dd] = d.split('-').map(Number);
    const x = new Date(Date.UTC(y, m - 1, dd + n));
    return x.toISOString().slice(0, 10);
}

/** Moment of the next German midnight after t. */
function nextMidnight(t) {
    return dayStart(addDays(day(t), 1));
}

/** Days between two 'YYYY-MM-DD' (b - a). */
function diffDays(a, b) {
    const [y1, m1, d1] = a.split('-').map(Number);
    const [y2, m2, d2] = b.split('-').map(Number);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/** 'YYYY-MM' of moment t in German time (monthly limits). */
function month(t) {
    return day(t).slice(0, 7);
}

/** The same for UTC days, for the daily shop rotation (00:00 UTC = 1:00 German winter time, 2:00 summer time). */
const utc = {
    day: (t) => new Date(t).toISOString().slice(0, 10),
    dayStart: (d) => Date.parse(`${d}T00:00:00Z`),
    nextMidnight: (t) => utc.dayStart(addDays(utc.day(t), 1))
};

module.exports = { ZONE, day, dayStart, addDays, nextMidnight, diffDays, month, utc };
