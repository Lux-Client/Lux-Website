// Lux Client mod download picker: newest jar per Minecraft version from the
// Lux-Mod releases, drafts/prereleases ignored, GitHub failures served from cache.
const { parseLuxModReleases, createLuxModDownloadsHandler } = require('../server/lux/luxModDownloads');

let failed = 0;
const check = (name, ok, detail) => {
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `  -> ${JSON.stringify(detail)}`}`);
    if (!ok) failed += 1;
};

const jar = (mc, v) => ({ name: `Lux-Client-mc${mc}-${v}.jar`, browser_download_url: `https://example.test/${mc}-${v}.jar`, size: 1000 });
const RAW = [
    { tag_name: 'v1.40.0-beta', prerelease: true, draft: false, published_at: '2026-12-14T00:00:00Z', assets: [jar('26.3', '1.40.0-beta')] },
    { tag_name: 'v1.39.1', prerelease: false, draft: true, published_at: '2026-12-13T00:00:00Z', assets: [jar('26.3', '1.39.1')] },
    { tag_name: 'v1.37.2', prerelease: false, draft: false, published_at: '2026-12-09T09:34:55Z', assets: [jar('26.3', '1.37.2'), { name: 'checksums.txt', browser_download_url: 'x' }] },
    { tag_name: 'v1.39.0', prerelease: false, draft: false, published_at: '2026-12-10T19:35:12Z', assets: [jar('26.3', '1.39.0'), jar('1.21.11', '1.39.0'), jar('26.1.1', '1.39.0')] },
    { tag_name: 'v1.30.0', prerelease: false, draft: false, published_at: '2026-10-01T00:00:00Z', assets: [jar('1.20.1', '1.30.0'), jar('1.21.11', '1.30.0'), jar('1.21.8', '1.30.0')] },
];

function fakeRes() {
    return { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
}

async function main() {
    console.log('luxModDownloads');
    const out = parseLuxModReleases(RAW);
    const mcs = out.builds.map(b => b.minecraft);
    check('newest Minecraft version first, sorted numerically', JSON.stringify(mcs) === JSON.stringify(['26.3', '26.1.1', '1.21.11', '1.21.8', '1.20.1']), mcs);
    check('latest mod version ignores drafts and prereleases', out.latestModVersion === '1.39.0', out.latestModVersion);
    const b263 = out.builds.find(b => b.minecraft === '26.3');
    check('26.3 comes from the newest stable release', b263.modVersion === '1.39.0' && b263.file === 'Lux-Client-mc26.3-1.39.0.jar', b263);
    const b1201 = out.builds.find(b => b.minecraft === '1.20.1');
    check('a version missing in newer releases falls back to the last one that has it', b1201.modVersion === '1.30.0', b1201);
    check('all builds are Fabric', out.builds.every(b => b.loader === 'fabric'), out.builds);
    check('non-jar assets are ignored', out.builds.every(b => b.file.endsWith('.jar')));
    check('garbage input gives an empty list', parseLuxModReleases({ message: 'rate limited' }).builds.length === 0);

    let calls = 0;
    let fail = false;
    const handler = createLuxModDownloadsHandler({
        ttlMs: 0,
        fetchImpl: async () => {
            calls += 1;
            if (fail) return { ok: false, status: 403, json: async () => ({}) };
            return { ok: true, json: async () => RAW };
        },
    });
    const r1 = fakeRes();
    await handler({}, r1);
    check('handler returns the parsed list', r1.statusCode === 200 && r1.body.builds.length === 5, r1.body);
    fail = true;
    const r2 = fakeRes();
    await handler({}, r2);
    check('GitHub failure is served from the last good list', r2.statusCode === 200 && r2.body.builds.length === 5 && calls === 2, { status: r2.statusCode, calls });

    const empty = createLuxModDownloadsHandler({ fetchImpl: async () => { throw new Error('offline'); } });
    const r3 = fakeRes();
    await empty({}, r3);
    check('no cache and GitHub down gives 502 with a link to the releases page', r3.statusCode === 502 && /Lux-Mod-Releases\/releases/.test(r3.body.releasesPage), r3);

    if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
    console.log('all luxModDownloads checks passed');
}

main().catch((err) => { console.error(err); process.exit(1); });
