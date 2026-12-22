/* "Host World": friends join a Lux player's singleplayer world over the internet.

   The relay listens on one TCP port (25565). Three kinds of connections arrive there:
   - "LUXH <token> <version> [session]\n"  the host's mod (control line). The token is the mod's Lux
     token; the address is always <MinecraftName>.host.pluginhub.de of that player. One address per
     player: a new host connection for the same name replaces the old one (the old world is closed right
     away) - unless it carries the same session: then the same world just reconnected and nobody is kicked.
     Later lines from the host: "INFO <base64 JSON>" (server list text, version, slots), "PLAYERS <n>",
     "PONG", "STOP".
   - "LUXD <id>\n"               a data connection the host's mod opens for one joining player.
   - anything else               a normal Minecraft client. The handshake names the address it typed;
     the relay finds the host for that name, asks the host for a data connection ("OPEN <id>") and
     then just copies bytes both ways. No host online: a red "offline" line in the server list and a
     friendly kick message when joining.

   Protection in front of the server only lets Minecraft traffic through on port 25565. A host that
   connects there with a Minecraft login gets through the opening, but everything after it is silently
   dropped (seen 2026-12-22: worlds "opened" and then died after the timeout, nobody could join). Hosts
   therefore use a WebSocket on the website (wss://<site>/api/lux/host/ws, bytes as binary messages).
   The port refuses hosts by hanging up without an answer; mod 1.43.21 then goes on to the WebSocket by
   itself. LUX_HOST_PORT_HOSTS=on allows hosts on the port again (servers without such a filter).

   Traffic is counted per world and per hour (table lux_host_traffic) for the admin panel. */

const net = require('net');
const crypto = require('crypto');
const { WebSocketServer, createWebSocketStream } = require('ws');
const pool = require('../database/database');

const DOMAIN = (process.env.LUX_HOST_DOMAIN || 'host.pluginhub.de').toLowerCase();
const OPEN_TIMEOUT_MS = 10000;
const HANDSHAKE_TIMEOUT_MS = 8000;
const PING_MS = 20000;
const DEAD_MS = 30000;
/** A lost host line may come back this long before the world is closed and the players are kicked. */
const RESUME_MS = 25000;
const MAX_PLAYERS_PER_WORLD = 50;
/** Not a possible player name (hyphen), so it never collides with a world. */
const RELAY_ADDRESS = `lux-relay.${DOMAIN}`;
const WS_PATH = '/api/lux/host/ws';
const MAX_EVENTS = 60;

async function createHostTables(connection) {
    await connection.query(`
        CREATE TABLE IF NOT EXISTS lux_host_traffic (
            hour_start BIGINT PRIMARY KEY,
            bytes_in BIGINT NOT NULL DEFAULT 0,
            bytes_out BIGINT NOT NULL DEFAULT 0,
            peak_players INTEGER NOT NULL DEFAULT 0,
            peak_worlds INTEGER NOT NULL DEFAULT 0
        )
    `);
}

// ---------------------------------------------------------------- Minecraft protocol bits

function readVarInt(buf, pos) {
    let value = 0;
    let shift = 0;
    for (let i = 0; i < 5; i++) {
        if (pos >= buf.length) return null;
        const b = buf[pos++];
        value |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) return { value, pos };
        shift += 7;
    }
    throw new Error('VarInt too long');
}

function varInt(n) {
    const out = [];
    let v = n >>> 0;
    do {
        let b = v & 0x7f;
        v >>>= 7;
        if (v !== 0) b |= 0x80;
        out.push(b);
    } while (v !== 0);
    return Buffer.from(out);
}

function packet(id, payload) {
    const body = Buffer.concat([varInt(id), payload]);
    return Buffer.concat([varInt(body.length), body]);
}

function mcString(s) {
    const b = Buffer.from(s, 'utf8');
    return Buffer.concat([varInt(b.length), b]);
}

/** Parses the first packet (handshake). Returns null if more bytes are needed. */
function parseHandshake(buf) {
    const len = readVarInt(buf, 0);
    if (!len) return null;
    if (len.value <= 0 || len.value > 1024) throw new Error('bad handshake length');
    if (buf.length < len.pos + len.value) return null;
    let pos = len.pos;
    const id = readVarInt(buf, pos);
    if (id.value !== 0) throw new Error('not a handshake');
    pos = id.pos;
    const protocol = readVarInt(buf, pos);
    pos = protocol.pos;
    const strLen = readVarInt(buf, pos);
    pos = strLen.pos;
    const address = buf.slice(pos, pos + strLen.value).toString('utf8');
    pos += strLen.value + 2; // port
    const next = readVarInt(buf, pos);
    return { protocol: protocol.value, address, nextState: next ? next.value : 0, end: next ? next.pos : pos };
}

/** "Alice.host.pluginhub.de." / "alice.host.pluginhub.de\0FML3\0" -> "alice" (or null). */
function nameFromAddress(address) {
    let a = String(address || '').split('\0')[0].trim().toLowerCase();
    if (a.endsWith('.')) a = a.slice(0, -1);
    if (!a.endsWith('.' + DOMAIN)) return null;
    const name = a.slice(0, -(DOMAIN.length + 1));
    return /^[a-z0-9_]{1,16}$/.test(name) ? name : null;
}

function addressOf(name) {
    return `${name}.${DOMAIN}`;
}

// ---------------------------------------------------------------- server list entry of a running world

/** "INFO" line of the host: checked and cut, or null if it is broken. */
function parseInfo(base64) {
    try {
        const o = JSON.parse(Buffer.from(base64, 'base64').toString('utf8'));
        const text = (v, max) => String(v == null ? '' : v).slice(0, max);
        const number = (v, max) => Math.max(0, Math.min(max, Math.floor(Number(v)) || 0));
        return {
            motd: text(o.motd, 200).split('\n').slice(0, 2).join('\n').replace(/[\u0000-\u0009\u000b-\u001f]/g, ''),
            version: text(o.version, 32),
            protocol: Number.isInteger(o.protocol) ? o.protocol : 0, // snapshots are above 2^30
            slots: number(o.slots, 1000),
            any: o.any === true // the host accepts other Minecraft versions (ViaFabric)
        };
    } catch {
        return null;
    }
}

function onlineStatus(world, hs) {
    const info = world.info;
    return {
        version: { name: info.version || 'Lux Host', protocol: info.any || !info.protocol ? hs.protocol : info.protocol },
        // the host itself plays too
        players: { max: info.slots + 1, online: world.hostPlayers + 1 },
        description: { text: info.motd || `${world.name}'s world` }
    };
}

// ---------------------------------------------------------------- the relay

function createRelay({ tokenPlayer, log = () => {}, portHosts = process.env.LUX_HOST_PORT_HOSTS === 'on', resumeMs = RESUME_MS }) {
    const worlds = new Map(); // lower name -> world
    const pending = new Map(); // id -> { world, player, buffered, timer }
    const total = { in: 0, out: 0 };
    let rate = { in: 0, out: 0 };
    let last = { in: 0, out: 0, at: Date.now() };
    const hours = new Map(); // hour start -> { in, out, players, worlds }
    let server = null;
    const events = []; // newest last, shown in the admin panel
    const event = (text) => {
        const lastEvent = events[events.length - 1];
        if (lastEvent && lastEvent.text === text) {
            lastEvent.at = Date.now();
            lastEvent.times++;
        } else {
            events.push({ at: Date.now(), text, times: 1 });
            if (events.length > MAX_EVENTS) events.shift();
        }
        log(`[LuxHost] ${text}`);
    };

    const hourKey = (t = Date.now()) => Math.floor(t / 3600000) * 3600000;
    function bucket() {
        const k = hourKey();
        let b = hours.get(k);
        if (!b) {
            b = { in: 0, out: 0, players: 0, worlds: 0, dirty: true };
            hours.set(k, b);
        }
        return b;
    }
    function count(world, dir, n) {
        total[dir] += n;
        world[dir === 'in' ? 'bytesIn' : 'bytesOut'] += n;
        const b = bucket();
        b[dir] += n;
        b.dirty = true;
    }
    function peaks() {
        const b = bucket();
        let players = 0;
        for (const w of worlds.values()) players += w.players.size;
        b.players = Math.max(b.players, players);
        b.worlds = Math.max(b.worlds, worlds.size);
        b.dirty = true;
    }

    function closeWorld(world, reason) {
        if (worlds.get(world.key) === world) worlds.delete(world.key);
        clearTimeout(world.goneTimer);
        try {
            world.control.end(`BYE ${reason}\n`);
        } catch {
            // gone
        }
        setTimeout(() => world.control.destroy(), 1000).unref();
        for (const s of world.players) s.destroy();
        world.players.clear();
        for (const [id, p] of pending) {
            if (p.world === world) {
                clearTimeout(p.timer);
                p.player.destroy();
                pending.delete(id);
            }
        }
        event(`${world.name}: world closed (${reason})`);
    }

    /** Server list entry: answers the status request and the ping after it, then hangs up. */
    function sendStatus(socket, hs, buffered, status) {
        socket.write(packet(0, mcString(JSON.stringify(status))));
        let buf = buffered.slice(hs.end); // status request, maybe already the ping
        const read = (d) => {
            buf = Buffer.concat([buf, d]);
            try {
                for (;;) {
                    const len = readVarInt(buf, 0);
                    if (!len || buf.length < len.pos + len.value) return;
                    const id = readVarInt(buf, len.pos);
                    if (id.value === 1) {
                        socket.end(packet(1, buf.slice(id.pos, id.pos + 8)));
                        return;
                    }
                    buf = buf.slice(len.pos + len.value);
                }
            } catch {
                socket.destroy();
            }
        };
        socket.on('data', read);
        read(Buffer.alloc(0));
        socket.resume();
        setTimeout(() => socket.destroy(), 5000).unref();
    }

    function offline(socket, hs, buffered, text) {
        if (hs.nextState === 1) {
            sendStatus(socket, hs, buffered, {
                version: { name: 'Lux Host', protocol: hs.protocol },
                players: { max: 0, online: 0 },
                description: { text: 'Lux Host World\n', color: 'gold', extra: [{ text, color: 'red' }] }
            });
        } else {
            socket.end(packet(0, mcString(JSON.stringify({ text, color: 'red' }))));
        }
    }

    function handleControl(socket, line, rest, via) {
        const [, token, version, session] = line.split(' ');
        socket.pause();
        Promise.resolve(tokenPlayer(token)).then((player) => {
            if (!player || !player.name) {
                event(`Host refused: not signed in with Lux (${via})`);
                socket.end('ERR Not signed in with Lux.\n');
                return;
            }
            const key = player.name.toLowerCase();
            const old = worlds.get(key);
            const resumed = !!(old && session && old.session === session);
            if (old && !resumed) closeWorld(old, 'replaced');
            const world = resumed ? old : {
                key, name: player.name, uuid: player.uuid, players: new Set(), version: version || '?', session,
                since: Date.now(), bytesIn: 0, bytesOut: 0, hostPlayers: 0, info: null
            };
            if (resumed) {
                clearTimeout(world.goneTimer);
                world.goneTimer = null;
                world.control.destroy(); // no longer the world's line, see gone()
            }
            world.control = socket;
            world.via = via;
            world.seen = Date.now();
            worlds.set(key, world);
            peaks();
            socket.write(`OK ${addressOf(key)}\n`);
            event(`${player.name}: ${resumed ? 'host reconnected' : 'world opened'} (${via}, mod ${world.version})`);
            let buf = rest.toString('utf8');
            const onLine = (l) => {
                if (world.control !== socket) return;
                world.seen = Date.now();
                if (l.startsWith('PLAYERS ')) world.hostPlayers = Number(l.slice(8)) || 0;
                if (l.startsWith('INFO ')) world.info = parseInfo(l.slice(5)) || world.info;
                if (l === 'STOP') closeWorld(world, 'stopped');
            };
            socket.on('data', (d) => {
                buf += d.toString('utf8');
                let i;
                while ((i = buf.indexOf('\n')) >= 0) {
                    onLine(buf.slice(0, i).trim());
                    buf = buf.slice(i + 1);
                }
                if (buf.length > 4096) buf = '';
            });
            const gone = () => {
                if (worlds.get(key) !== world || world.control !== socket || world.goneTimer) return;
                if (!world.session) {
                    closeWorld(world, 'host left');
                    return;
                }
                event(`${world.name}: connection to the host lost, waiting for it to come back`);
                world.goneTimer = setTimeout(() => closeWorld(world, 'host left'), resumeMs);
                world.goneTimer.unref();
            };
            socket.on('close', gone);
            socket.on('error', gone);
            socket.resume();
        }).catch((e) => {
            event(`Host sign-in failed: ${e.message}`);
            socket.destroy();
        });
    }

    function handleData(socket, line, rest) {
        const id = line.split(' ')[1];
        const p = pending.get(id);
        if (!p) {
            socket.destroy();
            return;
        }
        pending.delete(id);
        clearTimeout(p.timer);
        const world = p.world;
        const player = p.player;
        if (rest.length) {
            count(world, 'out', rest.length);
            player.write(rest);
        }
        socket.write(p.buffered);
        count(world, 'in', p.buffered.length);
        world.players.add(player);
        peaks();
        player.on('data', (d) => {
            count(world, 'in', d.length);
            if (!socket.write(d)) {
                player.pause();
                socket.once('drain', () => player.resume());
            }
        });
        socket.on('data', (d) => {
            count(world, 'out', d.length);
            if (!player.write(d)) {
                socket.pause();
                player.once('drain', () => socket.resume());
            }
        });
        const end = () => {
            world.players.delete(player);
            player.destroy();
            socket.destroy();
        };
        player.on('close', end);
        player.on('error', end);
        socket.on('close', end);
        socket.on('error', end);
        player.resume();
    }

    function handlePlayer(socket, buffered, hs) {
        const name = nameFromAddress(hs.address);
        const world = name ? worlds.get(name) : null;
        if (!world) {
            offline(socket, hs, buffered, name ? 'This world is not online right now.' : 'Unknown address.');
            return;
        }
        if (hs.nextState === 1 && world.info) {
            sendStatus(socket, hs, buffered, onlineStatus(world, hs));
            return;
        }
        if (world.players.size >= MAX_PLAYERS_PER_WORLD) {
            offline(socket, hs, buffered, 'This world is full.');
            return;
        }
        socket.pause();
        const id = crypto.randomBytes(8).toString('hex');
        const timer = setTimeout(() => {
            pending.delete(id);
            event(`${world.name}: a player could not join, the host opened no data connection`);
            offline(socket, hs, buffered, 'The host is not responding.');
        }, OPEN_TIMEOUT_MS);
        pending.set(id, { world, player: socket, buffered, timer });
        world.control.write(`OPEN ${id}\n`);
    }

    function onConnection(socket, via = 'port 25565') {
        if (socket.setNoDelay) socket.setNoDelay(true);
        let buf = Buffer.alloc(0);
        let wrapped = 0; // 1 = Minecraft handshake to RELAY_ADDRESS seen, 2 = its login start seen too
        const timer = setTimeout(() => {
            if (!buf.length && !wrapped) event(`A connection sent no data for ${HANDSHAKE_TIMEOUT_MS / 1000} s (${via}) - dropped by a filter in front of the server?`);
            socket.destroy();
        }, HANDSHAKE_TIMEOUT_MS);
        const onData = (d) => {
            buf = Buffer.concat([buf, d]);
            try {
                if (wrapped === 1) {
                    const len = readVarInt(buf, 0);
                    if (!len) return;
                    if (len.value <= 0 || len.value > 1024) throw new Error('bad login start');
                    if (buf.length < len.pos + len.value) return;
                    buf = buf.slice(len.pos + len.value);
                    wrapped = 2;
                }
                if (wrapped === 2 && buf.length < 4) return;
                if (buf.length >= 4 && (buf.slice(0, 4).toString() === 'LUXH' || buf.slice(0, 4).toString() === 'LUXD')) {
                    const nl = buf.indexOf(10);
                    if (nl < 0) {
                        if (buf.length > 512) socket.destroy();
                        return;
                    }
                    clearTimeout(timer);
                    socket.off('data', onData);
                    if (!portHosts && via !== 'WebSocket') {
                        socket.destroy(); // the mod goes on to the WebSocket
                        return;
                    }
                    const line = buf.slice(0, nl).toString('utf8').trim();
                    const rest = buf.slice(nl + 1);
                    if (line.startsWith('LUXH')) handleControl(socket, line, rest, wrapped ? `${via}, Minecraft login` : via);
                    else handleData(socket, line, rest);
                    return;
                }
                if (wrapped) throw new Error('no relay line');
                if (buf[0] === 0xfe) {
                    socket.destroy(); // very old server list ping
                    return;
                }
                const hs = parseHandshake(buf);
                if (!hs) {
                    if (buf.length > 2048) socket.destroy();
                    return;
                }
                if (hs.nextState === 2 && hs.address.toLowerCase() === RELAY_ADDRESS) {
                    wrapped = 1;
                    buf = buf.slice(hs.end);
                    if (buf.length) onData(Buffer.alloc(0));
                    return;
                }
                clearTimeout(timer);
                socket.off('data', onData);
                handlePlayer(socket, buf, hs);
            } catch {
                socket.destroy();
            }
        };
        socket.on('data', onData);
        socket.on('error', () => socket.destroy());
    }

    // keep-alive, rate and dead hosts
    const tick = setInterval(() => {
        const t = Date.now();
        const dt = Math.max(1, (t - last.at) / 1000);
        rate = { in: Math.round((total.in - last.in) / dt), out: Math.round((total.out - last.out) / dt) };
        last = { in: total.in, out: total.out, at: t };
        for (const w of [...worlds.values()]) {
            if (t - w.seen > DEAD_MS) closeWorld(w, 'timeout');
            else w.control.write('PING\n');
        }
        peaks();
    }, PING_MS / 4);
    tick.unref();

    async function flush() {
        for (const [hour, b] of hours) {
            if (!b.dirty) continue;
            b.dirty = false;
            try {
                const [rows] = await pool.query('SELECT hour_start FROM lux_host_traffic WHERE hour_start = ?', [hour]);
                if (rows.length) {
                    await pool.query('UPDATE lux_host_traffic SET bytes_in = ?, bytes_out = ?, peak_players = ?, peak_worlds = ? WHERE hour_start = ?',
                        [b.in, b.out, b.players, b.worlds, hour]);
                } else {
                    await pool.query('INSERT INTO lux_host_traffic (hour_start, bytes_in, bytes_out, peak_players, peak_worlds) VALUES (?, ?, ?, ?, ?) RETURNING hour_start',
                        [hour, b.in, b.out, b.players, b.worlds]);
                }
            } catch (e) {
                console.error('[LuxHost] traffic save failed:', e.message);
                b.dirty = true;
            }
            if (hour < hourKey() - 3 * 3600000) hours.delete(hour);
        }
    }
    const flusher = setInterval(flush, 60000);
    flusher.unref();

    return {
        listen(port, cb) {
            server = net.createServer((s) => onConnection(s));
            server.on('error', (e) => log(`[LuxHost] relay error: ${e.message}`));
            server.listen(port, () => cb && cb(server.address().port));
            return server;
        },
        /** Second way in for hosts: a WebSocket on the web server (works wherever the website works). */
        attachWebSocket(httpServer) {
            const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 256 * 1024 });
            httpServer.on('upgrade', (req, socket, head) => {
                if (String(req.url).split('?')[0] !== WS_PATH) return; // Socket.IO
                wss.handleUpgrade(req, socket, head, (ws) => onConnection(createWebSocketStream(ws), 'WebSocket'));
            });
        },
        close() {
            for (const w of [...worlds.values()]) closeWorld(w, 'server stops');
            clearInterval(tick);
            clearInterval(flusher);
            if (server) server.close();
        },
        flush,
        rate: () => rate,
        total: () => ({ ...total }),
        events: () => [...events].reverse(),
        /** What the host told about its world ({ version, protocol, any, ... }), or null. */
        info: (name) => {
            const w = worlds.get(String(name).toLowerCase());
            return w ? w.info : null;
        },
        worlds: () => [...worlds.values()].map((w) => ({
            name: w.name, address: addressOf(w.key), players: w.players.size, reportedPlayers: w.hostPlayers,
            bytesIn: w.bytesIn, bytesOut: w.bytesOut, since: w.since, version: w.version, via: w.via
        })),
        closeWorld: (name) => {
            const w = worlds.get(String(name).toLowerCase());
            if (!w) return false;
            closeWorld(w, 'closed by admin');
            return true;
        }
    };
}

// ---------------------------------------------------------------- admin routes

/** ctx: { requireAdmin, wrap, HttpError, tokenPlayer } */
function attachHost(router, ctx) {
    const { requireAdmin, wrap, HttpError } = ctx;
    const relay = createRelay({ tokenPlayer: ctx.tokenPlayer, log: (m) => console.log(m) });

    router.get('/admin/host', wrap(async (req, res) => {
        requireAdmin(req);
        await relay.flush();
        const since = Date.now() - 31 * 86400000;
        const [rows] = await pool.query('SELECT * FROM lux_host_traffic WHERE hour_start >= ? ORDER BY hour_start', [since]);
        const hours = rows.map((r) => ({
            hour: Number(r.hour_start), in: Number(r.bytes_in), out: Number(r.bytes_out),
            players: Number(r.peak_players), worlds: Number(r.peak_worlds)
        }));
        const days = new Map();
        for (const h of hours) {
            const d = new Date(h.hour).toISOString().slice(0, 10);
            const v = days.get(d) || { day: d, in: 0, out: 0, players: 0 };
            v.in += h.in;
            v.out += h.out;
            v.players = Math.max(v.players, h.players);
            days.set(d, v);
        }
        const monthStart = new Date();
        monthStart.setUTCDate(1);
        monthStart.setUTCHours(0, 0, 0, 0);
        const [m] = await pool.query('SELECT bytes_in, bytes_out FROM lux_host_traffic WHERE hour_start >= ?', [monthStart.getTime()]);
        const month = m.reduce((a, r) => ({ in: a.in + Number(r.bytes_in), out: a.out + Number(r.bytes_out) }), { in: 0, out: 0 });
        res.json({
            domain: DOMAIN, rate: relay.rate(), worlds: relay.worlds(), events: relay.events(),
            hours: hours.filter((h) => h.hour >= Date.now() - 48 * 3600000), days: [...days.values()], month
        });
    }));

    router.post('/admin/host/:name/close', wrap(async (req, res) => {
        requireAdmin(req);
        if (!relay.closeWorld(req.params.name)) throw new HttpError(404, 'This world is not online.');
        res.json({ ok: true });
    }));

    return relay;
}

module.exports = { attachHost, createRelay, createHostTables, nameFromAddress, parseHandshake, packet, mcString, varInt, DOMAIN, RELAY_ADDRESS, WS_PATH };
