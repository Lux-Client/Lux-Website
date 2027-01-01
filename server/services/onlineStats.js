/* Who is online right now, for the admin panel: people with the Lux Launcher open plus people who
   play with the Lux Client mod. Someone using both is one person. They are matched by Minecraft
   UUID or, because launchers up to 2.3.49 do not send the UUID, by Minecraft name. */

const cleanUuid = (v) => String(v || '').replace(/-/g, '').toLowerCase();
// 'Anonymous' is what the server writes for a launcher without a signed-in account.
const cleanName = (v) => {
    const name = String(v || '').trim().toLowerCase();
    return /^[a-z0-9_]{1,16}$/.test(name) && name !== 'anonymous' ? name : '';
};

/**
 * One entry per person.
 * @param launchers one entry per machine with an open launcher: { uuid, name, isPlaying, version, machineId }
 * @param clients   one entry per player with the game open: { uuid, name, version, mod, since }
 */
function mergePeople(launchers, clients) {
    const people = [];
    const known = new Map(); // 'u:<uuid>' / 'n:<name>' -> person
    const person = (entry) => {
        const uuid = cleanUuid(entry.uuid);
        const name = cleanName(entry.name);
        const keys = [uuid && `u:${uuid}`, name && `n:${name}`].filter(Boolean);
        let p = keys.map((k) => known.get(k)).find(Boolean);
        if (!p) people.push(p = { name: '', uuid: '', playing: false, launcher: false, client: false });
        for (const k of keys) known.set(k, p);
        p.name = p.name || name;
        p.uuid = p.uuid || uuid;
        return p;
    };
    for (const l of launchers) {
        const p = person(l);
        p.launcher = true;
        p.playing = p.playing || Boolean(l.isPlaying);
        p.launcherVersion = l.version || p.launcherVersion;
        p.machineId = l.machineId || p.machineId;
    }
    for (const c of clients) {
        const p = person(c);
        p.client = true;
        p.playing = true; // the mod only reports while the game runs
        p.gameVersion = c.version || p.gameVersion;
        p.modVersion = c.mod || p.modVersion;
        p.since = c.since || p.since;
    }
    return people;
}

function mergeOnline(launchers, clients) {
    const people = mergePeople(launchers, clients);
    const count = (test) => people.filter(test).length;
    const clientGameVersions = {};
    for (const p of people) {
        if (p.client && p.gameVersion) clientGameVersions[p.gameVersion] = (clientGameVersions[p.gameVersion] || 0) + 1;
    }
    return {
        activeUsers: people.length,
        playingUsers: count((p) => p.playing),
        launcherUsers: count((p) => p.launcher),
        clientUsers: count((p) => p.client),
        clientOnly: count((p) => p.client && !p.launcher),
        bothUsers: count((p) => p.client && p.launcher),
        clientGameVersions,
    };
}

module.exports = { mergeOnline, mergePeople, cleanName };
