/* Who is online right now, for the admin panel: people with the Lux Launcher open plus people who
   play with the Lux Client mod without the launcher. Someone using both is one person - the
   Minecraft UUID the launcher registers with is compared with the one the mod signs in with. */

const cleanUuid = (v) => String(v || '').replace(/-/g, '').toLowerCase();

/**
 * @param launchers one entry per machine with an open launcher: { uuid, isPlaying }
 * @param clients   one entry per player with the game open: { uuid, version }
 */
function mergeOnline(launchers, clients) {
    let activeUsers = launchers.length;
    let playingUsers = launchers.filter((l) => l.isPlaying).length;
    let clientOnly = 0;
    const byUuid = new Map(); // uuid -> does one of this player's launchers already count as playing?
    for (const l of launchers) {
        const uuid = cleanUuid(l.uuid);
        if (uuid) byUuid.set(uuid, byUuid.get(uuid) || Boolean(l.isPlaying));
    }
    const gameVersions = {};
    for (const c of clients) {
        const uuid = cleanUuid(c.uuid);
        if (!byUuid.has(uuid)) {
            activeUsers++;
            playingUsers++;
            clientOnly++;
        } else if (!byUuid.get(uuid)) {
            playingUsers++; // launcher was restarted while the game kept running
        }
        if (c.version) gameVersions[c.version] = (gameVersions[c.version] || 0) + 1;
    }
    return { activeUsers, playingUsers, launcherUsers: launchers.length, clientUsers: clients.length, clientOnly, clientGameVersions: gameVersions };
}

module.exports = { mergeOnline };
