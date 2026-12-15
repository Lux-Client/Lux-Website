/* Lux friends: which Minecraft server a friend is on, as their friends may see it.

   - Big public servers (list below) always show by name, with their server icon.
   - Any other server only shows when the player allows it ("Show my server to Lux friends",
     on by default, account-wide so mod and launcher share it) AND it was joined by a domain.
     Servers joined by a raw IP (or localhost / a LAN name) always stay "On a private server".
   - Hosting services for private servers (Aternos, Minehut ...) are not "big servers":
     their subdomains are someone's private server.

   Server icons: the Lux server asks the Minecraft server itself (server list ping) for its
   favicon, re-encodes it to a small PNG and caches it. Only for hosts on the known list or a
   host a player is sharing right now, and never for addresses that resolve to private,
   loopback or otherwise internal networks. */

const net = require('net');
const dns = require('dns').promises;

let sharp;
try {
    sharp = require('sharp');
} catch {
    sharp = null;
}

/** domain -> name (and optional ping address if the bare domain is not the game address). */
const KNOWN = [
    ['hypixel.net', 'Hypixel', 'mc.hypixel.net'],
    ['donutsmp.net', 'DonutSMP'],
    ['hugosmp.net', 'HugoSMP'],
    ['mccisland.net', 'MCC Island', 'play.mccisland.net'],
    ['gommehd.net', 'GommeHD'],
    ['cubecraft.net', 'CubeCraft', 'play.cubecraft.net'],
    ['wynncraft.com', 'Wynncraft', 'play.wynncraft.com'],
    ['2b2t.org', '2b2t'],
    ['minemen.club', 'Minemen Club'],
    ['manacube.com', 'ManaCube', 'play.manacube.com'],
    ['jartexnetwork.com', 'Jartex Network', 'play.jartexnetwork.com'],
    ['pika-network.net', 'Pika Network', 'play.pika-network.net'],
    ['blocksmc.com', 'BlocksMC'],
    ['lunar.gg', 'Lunar Network'],
    ['mineplex.com', 'Mineplex', 'us.mineplex.com'],
    ['cytooxien.de', 'Cytooxien'],
    ['griefergames.net', 'GrieferGames'],
    ['rewinside.tv', 'Rewinside'],
    ['timolia.de', 'Timolia'],
    ['hglabor.de', 'HGLabor'],
    ['pvp.land', 'PvP Land'],
    ['hoplite.gg', 'Hoplite'],
    ['opblocks.com', 'OPBlocks', 'play.opblocks.com'],
    ['mineville.org', 'Mineville', 'play.mineville.org'],
    ['bedwarspractice.club', 'Bedwars Practice'],
    ['craftrise.tc', 'CraftRise'],
    ['earthmc.net', 'EarthMC', 'play.earthmc.net'],
    ['complexmc.net', 'Complex Gaming', 'hub.complexmc.net'],
].map(([domain, name, ping]) => ({ domain, name, ping: ping || domain }));

const KNOWN_BY_DOMAIN = new Map(KNOWN.map((k) => [k.domain, k]));

const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/** "Mc.Hypixel.net:25565." -> { host: 'mc.hypixel.net', port: 25565 } or null. */
function parseAddress(address) {
    if (typeof address !== 'string') return null;
    let a = address.trim().toLowerCase();
    if (!a || a.length > 260) return null;
    let port = 25565;
    if (a.startsWith('[')) {
        // [IPv6]:port
        const end = a.indexOf(']');
        if (end < 0) return null;
        const rest = a.slice(end + 1);
        if (rest.startsWith(':')) port = Number(rest.slice(1));
        a = a.slice(1, end);
    } else if (a.split(':').length === 2) {
        const [h, p] = a.split(':');
        a = h;
        port = Number(p);
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    a = a.replace(/\.+$/, '');
    if (!a) return null;
    return { host: a, port };
}

/** True if the address is a raw IP, localhost or a single-label LAN name - i.e. not a public domain. */
function isPrivateAddress(address) {
    const p = parseAddress(address);
    if (!p) return true;
    if (net.isIP(p.host)) return true;
    if (!HOST_RE.test(p.host)) return true;
    const last = p.host.slice(p.host.lastIndexOf('.') + 1);
    return ['localhost', 'local', 'lan', 'home', 'internal', 'intranet', 'corp', 'localdomain'].includes(last);
}

/** Known big server for this address (also for subdomains like mc.hypixel.net), or null. */
function knownServer(address) {
    const p = parseAddress(address);
    if (!p || net.isIP(p.host)) return null;
    for (const k of KNOWN) {
        if (p.host === k.domain || p.host.endsWith(`.${k.domain}`)) return k;
    }
    return null;
}

/**
 * What friends may see of this address.
 * Returns { server, address, icon, known } or { private: true }.
 * - server: display name ("Hypixel" or "play.example.net")
 * - address: what "Join" connects to (port only when not 25565)
 * - icon: host key for /servers/icon/:host
 */
function publicServer(address, share) {
    const p = parseAddress(address);
    if (!p) return { private: true };
    const k = knownServer(address);
    const display = p.port === 25565 ? p.host : `${p.host}:${p.port}`;
    if (k) return { server: k.name, address: display, icon: k.domain, known: true };
    if (!share || isPrivateAddress(address)) return { private: true };
    return { server: display, address: display, icon: display, known: false };
}

// ------------------------------------------------------------------ server icons

/** IPv4/IPv6 that must never be pinged (internal, loopback, link-local, CGNAT, multicast ...). */
function isInternalIp(ip) {
    if (net.isIPv4(ip)) {
        const [a, b] = ip.split('.').map(Number);
        return a === 0 || a === 10 || a === 127 || a >= 224
            || (a === 100 && b >= 64 && b <= 127)
            || (a === 169 && b === 254)
            || (a === 172 && b >= 16 && b <= 31)
            || (a === 192 && b === 168)
            || (a === 192 && b === 0)
            || (a === 198 && (b === 18 || b === 19));
    }
    if (net.isIPv6(ip)) {
        const x = ip.toLowerCase();
        if (x === '::' || x === '::1') return true;
        if (x.startsWith('::ffff:')) return isInternalIp(x.slice(7));
        return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(x) || x.startsWith('64:ff9b') || x.startsWith('2001:db8');
    }
    return true;
}

function varint(n) {
    const out = [];
    let v = n >>> 0;
    do {
        let b = v & 0x7f;
        v >>>= 7;
        if (v) b |= 0x80;
        out.push(b);
    } while (v);
    return Buffer.from(out);
}

function packet(id, payload) {
    const body = Buffer.concat([varint(id), payload]);
    return Buffer.concat([varint(body.length), body]);
}

/** Reads a varint from buf at off: { value, size } or null if incomplete. */
function readVarint(buf, off) {
    let value = 0;
    for (let i = 0; i < 5; i++) {
        if (off + i >= buf.length) return null;
        const b = buf[off + i];
        value |= (b & 0x7f) << (7 * i);
        if (!(b & 0x80)) return { value: value >>> 0, size: i + 1 };
    }
    throw new Error('bad varint');
}

const MAX_STATUS_BYTES = 512 * 1024;

/** Minecraft server list ping against one IP: resolves the status JSON. */
function statusPing(ip, port, hostForHandshake, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
        const sock = net.connect({ host: ip, port });
        let buf = Buffer.alloc(0);
        let done = false;
        const finish = (err, val) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            sock.destroy();
            if (err) reject(err); else resolve(val);
        };
        const timer = setTimeout(() => finish(new Error('timeout')), timeoutMs);
        sock.on('error', (e) => finish(e));
        sock.on('close', () => finish(new Error('closed')));
        sock.on('connect', () => {
            const host = Buffer.from(hostForHandshake, 'utf8');
            const portBuf = Buffer.alloc(2);
            portBuf.writeUInt16BE(port);
            const handshake = packet(0, Buffer.concat([varint(767), varint(host.length), host, portBuf, varint(1)]));
            sock.write(Buffer.concat([handshake, packet(0, Buffer.alloc(0))]));
        });
        sock.on('data', (chunk) => {
            buf = Buffer.concat([buf, chunk]);
            if (buf.length > MAX_STATUS_BYTES) return finish(new Error('too large'));
            try {
                const len = readVarint(buf, 0);
                if (!len) return;
                if (len.value > MAX_STATUS_BYTES) return finish(new Error('too large'));
                if (buf.length < len.size + len.value) return;
                let off = len.size;
                const id = readVarint(buf, off);
                off += id.size;
                if (id.value !== 0) return finish(new Error('unexpected packet'));
                const strLen = readVarint(buf, off);
                off += strLen.size;
                const json = buf.toString('utf8', off, off + strLen.value);
                finish(null, JSON.parse(json));
            } catch (e) {
                finish(e);
            }
        });
    });
}

/** Finds where to connect (SRV record first) and refuses internal addresses. */
async function resolveTarget(host, port, lookup = dns) {
    let target = host;
    let targetPort = port;
    if (port === 25565) {
        try {
            const srv = await lookup.resolveSrv(`_minecraft._tcp.${host}`);
            if (srv && srv[0] && srv[0].name) {
                target = srv[0].name.replace(/\.$/, '').toLowerCase();
                targetPort = srv[0].port;
            }
        } catch {
            // no SRV record - use the host itself
        }
    }
    const addrs = await lookup.lookup(target, { all: true });
    if (!addrs.length || addrs.some((a) => isInternalIp(a.address))) throw new Error('internal address');
    return { ip: addrs[0].address, port: targetPort, host: target };
}

/** Fetches a server's favicon as a 64x64 PNG buffer, or null if it has none. */
async function fetchIcon(address, { ping = statusPing, lookup = dns } = {}) {
    const p = parseAddress(address);
    if (!p || net.isIP(p.host)) return null;
    const t = await resolveTarget(p.host, p.port, lookup);
    const status = await ping(t.ip, t.port, t.host);
    const fav = status && typeof status.favicon === 'string' ? status.favicon : '';
    const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(fav);
    if (!m) return null;
    const png = Buffer.from(m[1].replace(/\s/g, ''), 'base64');
    if (png.length < 16 || png.length > 256 * 1024 || png[0] !== 0x89 || png.toString('latin1', 1, 4) !== 'PNG') return null;
    if (!sharp) return png;
    return sharp(png, { limitInputPixels: 1024 * 1024 }).resize(64, 64, { fit: 'cover', kernel: 'nearest' }).png().toBuffer();
}

/** In-memory icon cache: host -> { png|null, at }. */
function iconCache({ okMs = 12 * 3600 * 1000, failMs = 30 * 60 * 1000, max = 500, fetcher = fetchIcon } = {}) {
    const cache = new Map();
    const inflight = new Map();
    return async function get(key, pingAddress) {
        const c = cache.get(key);
        if (c && Date.now() - c.at < (c.png ? okMs : failMs)) return c.png;
        if (inflight.has(key)) return inflight.get(key);
        const job = (async () => {
            let png = null;
            try {
                png = await fetcher(pingAddress || key);
            } catch {
                png = null;
            }
            if (cache.size >= max) cache.delete(cache.keys().next().value);
            cache.set(key, { png, at: Date.now() });
            return png;
        })().finally(() => inflight.delete(key));
        inflight.set(key, job);
        return job;
    };
}

module.exports = {
    KNOWN,
    KNOWN_BY_DOMAIN,
    parseAddress,
    isPrivateAddress,
    knownServer,
    publicServer,
    isInternalIp,
    statusPing,
    resolveTarget,
    fetchIcon,
    iconCache,
};
