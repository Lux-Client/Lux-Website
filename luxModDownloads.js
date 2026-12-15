// Lux Client mod jars for the website download picker.
//
// The mod itself is closed source; every build is published as a release on the public
// GitHub repo Lux-Client/Lux-Mod-Releases with one jar per Minecraft version, named
// Lux-Client-mc<minecraft>-<mod version>.jar. Not every release carries every Minecraft
// version (hotfixes sometimes ship for a few only), so for each Minecraft version we
// offer the newest release that actually has a jar for it. The list is read from the
// releases, never hardcoded, so a new Minecraft version shows up as soon as it is released.

const RELEASES_URL = 'https://api.github.com/repos/Lux-Client/Lux-Mod-Releases/releases?per_page=30';
const CACHE_TTL_MS = 10 * 60 * 1000;
const ALL_RELEASES_PAGE = 'https://github.com/Lux-Client/Lux-Mod-Releases/releases';

const JAR_RE = /^Lux-?Client-mc(\d+(?:\.\d+)+)-(.+)\.jar$/i;

function detectLoader(name) {
    const n = name.toLowerCase();
    if (n.includes('neoforge')) return 'neoforge';
    if (n.includes('forge')) return 'forge';
    if (n.includes('quilt')) return 'quilt';
    return 'fabric'; // every Lux Client build so far is Fabric
}

function compareVersions(a, b) {
    const pa = String(a).split(/[.+-]/).map(x => parseInt(x, 10) || 0);
    const pb = String(b).split(/[.+-]/).map(x => parseInt(x, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d;
    }
    return 0;
}

// raw: the array GitHub returns for /releases. Returns the newest jar per
// (Minecraft version, loader), newest Minecraft version first.
function parseLuxModReleases(raw) {
    const releases = (Array.isArray(raw) ? raw : [])
        .filter(r => r && !r.draft && !r.prerelease)
        .sort((a, b) => String(b.published_at || '').localeCompare(String(a.published_at || '')));

    const picked = new Map();
    for (const rel of releases) {
        const tag = String(rel.tag_name || '');
        for (const asset of rel.assets || []) {
            const m = JAR_RE.exec(String(asset.name || ''));
            if (!m || !asset.browser_download_url) continue;
            const minecraft = m[1];
            const loader = detectLoader(asset.name);
            const key = `${minecraft}|${loader}`;
            if (picked.has(key)) continue; // a newer release already has this one
            picked.set(key, {
                minecraft,
                loader,
                modVersion: tag.replace(/^v/i, '') || m[2],
                tag,
                file: asset.name,
                url: asset.browser_download_url,
                size: asset.size || 0,
                publishedAt: rel.published_at || null,
                releaseUrl: rel.html_url || ALL_RELEASES_PAGE,
            });
        }
    }

    const builds = [...picked.values()].sort((a, b) =>
        compareVersions(b.minecraft, a.minecraft) || a.loader.localeCompare(b.loader));
    const latest = releases.find(r => (r.assets || []).some(a => JAR_RE.test(String(a.name || ''))));
    return {
        latestModVersion: latest ? String(latest.tag_name || '').replace(/^v/i, '') : null,
        builds,
        releasesPage: ALL_RELEASES_PAGE,
    };
}

// Express handler with a small cache: GitHub allows 60 unauthenticated calls an hour
// per server IP, and every visitor of the download picker would otherwise use one.
function createLuxModDownloadsHandler({ fetchImpl = globalThis.fetch, ttlMs = CACHE_TTL_MS } = {}) {
    let cache = { data: null, at: 0 };
    return async function luxModDownloads(req, res) {
        try {
            if (cache.data && Date.now() - cache.at < ttlMs) return res.json(cache.data);
            const response = await fetchImpl(RELEASES_URL, {
                headers: { 'User-Agent': 'Lux-Website/1.0', Accept: 'application/vnd.github+json' },
            });
            if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
            const data = parseLuxModReleases(await response.json());
            cache = { data, at: Date.now() };
            res.json(data);
        } catch (err) {
            console.error('[Lux Mod Downloads] Error fetching releases:', err.message || err);
            if (cache.data) return res.json(cache.data);
            res.status(502).json({ error: 'Failed to fetch Lux Client releases', releasesPage: ALL_RELEASES_PAGE });
        }
    };
}

module.exports = { parseLuxModReleases, createLuxModDownloadsHandler, compareVersions };
