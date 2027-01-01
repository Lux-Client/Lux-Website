import { useEffect, useState } from 'react'
import { loadBuilds } from './LuxModDownload'

const REPO = 'Lux-Client/Lux-Client'
const INSTALLER = /\.(exe|deb|rpm|appimage|dmg)$/i
const CACHE = 'lux-download-count'

/* Counted in the mod's own lists (Modules.ALL, Catalog, Emotes, SkyDesigns), version 1.44.23.
   Raise them together with a release that adds more. */
const MODULES = 100
const COSMETICS = 265
const EMOTES = 65

/** All installer downloads on GitHub, over all releases. Kept for the visit: GitHub allows 60 calls an hour. */
async function countDownloads() {
  try {
    const kept = Number(sessionStorage.getItem(CACHE))
    if (kept) return kept
  } catch { /* no storage */ }
  let total = 0
  for (let page = 1; page <= 10; page++) {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=100&page=${page}`)
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    const releases = await r.json()
    for (const rel of releases) for (const a of rel.assets || []) if (INSTALLER.test(a.name)) total += a.download_count || 0
    if (releases.length < 100) break
  }
  try { sessionStorage.setItem(CACHE, String(total)) } catch { /* no storage */ }
  return total
}

export default function Stats() {
  const [downloads, setDownloads] = useState(null)
  const [versions, setVersions] = useState(null)

  useEffect(() => {
    let alive = true
    countDownloads().then(n => { if (alive) setDownloads(n) }).catch(() => {})
    loadBuilds()
      .then(d => { if (alive) setVersions([...new Set((d.builds || []).map(b => b.minecraft))]) })
      .catch(() => {})
    return () => { alive = false }
  }, [])

  // A number we could not load is left out. Never show a made-up one.
  const stats = [
    { value: MODULES, label: 'modules in the client' },
    { value: COSMETICS + EMOTES, label: 'cosmetics and emotes' },
    versions?.length ? { value: versions.length, label: `Minecraft versions, ${versions[versions.length - 1]} to ${versions[0]}` } : null,
    downloads ? { value: downloads.toLocaleString('en-US'), label: 'launcher downloads, updates included' } : null,
  ].filter(Boolean)

  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-8 md:flex md:justify-between">
      {stats.map(s => (
        <div key={s.label} className="flex flex-col-reverse justify-end md:max-w-[13rem]">
          <dt className="mt-1 text-[15px] leading-snug text-white/70">{s.label}</dt>
          <dd className="text-4xl font-extrabold tracking-tight text-white md:text-5xl">{s.value}</dd>
        </div>
      ))}
    </dl>
  )
}
