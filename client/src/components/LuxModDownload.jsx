import { useEffect, useMemo, useState } from 'react'
import { Download, ExternalLink, Loader2, AlertTriangle, Check, Info } from 'lucide-react'

/* Download picker for the Lux Client mod jar. The list of Minecraft versions comes from
   the public releases of Lux-Client/Lux-Mod-Releases (via /api/lux-mod/downloads, cached on the
   server), so new versions show up without touching the website. */

const LOADERS = [
  { id: 'fabric',   label: 'Fabric',   supported: true },
  { id: 'neoforge', label: 'NeoForge', supported: false },
  { id: 'forge',    label: 'Forge',    supported: false },
]

const RELEASES_PAGE = 'https://github.com/Lux-Client/Lux-Mod-Releases/releases'

let cached = null // one fetch per page load, shared by the page and the download popup

export function loadBuilds() {
  if (!cached) {
    cached = fetch('/api/lux-mod/downloads')
      .then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .catch(err => { cached = null; throw err })
  }
  return cached
}

function javaFor(mc) {
  const major = parseInt(String(mc).split('.')[0], 10)
  if (major >= 26) return 'Java 25'
  const minor = parseInt(String(mc).split('.')[1], 10) || 0
  const patch = parseInt(String(mc).split('.')[2], 10) || 0
  if (minor > 20 || (minor === 20 && patch >= 5)) return 'Java 21'
  return 'Java 17'
}

function formatSize(bytes) {
  if (!bytes) return ''
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`
}

export default function LuxModDownload({ compact = false }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState(false)
  const [mc, setMc] = useState('')
  const [loader, setLoader] = useState('fabric')

  useEffect(() => {
    let alive = true
    loadBuilds()
      .then(d => { if (alive) setData(d) })
      .catch(() => { if (alive) setError(true) })
    return () => { alive = false }
  }, [])

  const builds = data?.builds || []
  const versions = useMemo(() => [...new Set(builds.map(b => b.minecraft))], [builds])

  useEffect(() => {
    if (!mc && versions.length) setMc(versions[0])
  }, [versions, mc])

  const build = builds.find(b => b.minecraft === mc && b.loader === loader)

  if (error) {
    return (
      <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4 text-sm text-amber-200/80">
        <div className="mb-2 flex items-center gap-2 font-semibold">
          <AlertTriangle className="h-4 w-4" />
          The version list could not be loaded right now.
        </div>
        You can still pick the jar for your Minecraft version from the{' '}
        <a href={RELEASES_PAGE} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary hover:underline">
          Lux Client releases on GitHub
        </a>.
      </div>
    )
  }

  if (!data) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-white/6 bg-white/[0.02] p-4 text-sm text-white/70">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading available versions…
      </div>
    )
  }

  if (!versions.length) {
    return (
      <div className="rounded-xl border border-white/6 bg-white/[0.02] p-4 text-sm text-white/70">
        No Lux Client builds are published yet. Check the{' '}
        <a href={RELEASES_PAGE} target="_blank" rel="noopener noreferrer" className="font-semibold text-primary hover:underline">releases page</a>{' '}
        later.
      </div>
    )
  }

  return (
    <div className={`flex flex-col ${compact ? 'gap-4' : 'gap-6'}`}>
      {/* Step 1: Minecraft version */}
      <div>
        <div className="mb-2 text-[11px] font-bold uppercase tracking-[0.12em] text-white/60">1 · Minecraft version</div>
        <div className="flex flex-wrap gap-1.5">
          {versions.map(v => (
            <button
              key={v}
              type="button"
              onClick={() => setMc(v)}
              className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition-all ${
                v === mc
                  ? 'border-primary/50 bg-primary/12 text-primary'
                  : 'border-white/8 bg-white/[0.02] text-white/80 hover:border-white/15 hover:text-white'
              }`}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      {/* Step 2: loader */}
      <div>
        <div className="mb-2 text-[11px] font-bold uppercase tracking-[0.12em] text-white/60">2 · Mod loader</div>
        <div className="flex flex-wrap gap-1.5">
          {LOADERS.map(l => (
            <button
              key={l.id}
              type="button"
              disabled={!l.supported}
              onClick={() => setLoader(l.id)}
              title={l.supported ? undefined : 'Not supported yet'}
              className={`rounded-lg border px-3 py-1.5 text-sm font-semibold transition-all ${
                !l.supported
                  ? 'cursor-not-allowed border-white/5 text-white/60'
                  : l.id === loader
                    ? 'border-primary/50 bg-primary/12 text-primary'
                    : 'border-white/8 bg-white/[0.02] text-white/80 hover:border-white/15 hover:text-white'
              }`}
            >
              {l.label}
              {!l.supported && <span className="ml-1.5 text-[10px] font-medium uppercase tracking-wider">soon</span>}
            </button>
          ))}
        </div>
      </div>

      {/* Step 3: download */}
      <div className="rounded-xl border border-white/8 bg-white/[0.02] p-4">
        {build ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-bold text-white">{build.file}</div>
              <div className="mt-0.5 text-xs text-white/60">
                Lux Client {build.modVersion} · Minecraft {build.minecraft} · Fabric
                {build.size ? ` · ${formatSize(build.size)}` : ''}
              </div>
            </div>
            <a
              href={build.url}
              className="relative flex shrink-0 items-center justify-center gap-2 overflow-hidden rounded-lg bg-primary px-5 py-2.5 text-sm font-bold text-black shadow-glow-sm transition-all hover:bg-primary-light hover:shadow-glow active:scale-[0.97]"
            >
              <Download className="h-4 w-4" />
              Download .jar
            </a>
          </div>
        ) : (
          <div className="text-sm text-white/70">There is no {loader} build for Minecraft {mc} yet.</div>
        )}
      </div>

      {/* What else is needed */}
      <div className="flex flex-col gap-1.5 text-xs leading-relaxed text-white/70">
        <div className="flex items-start gap-2">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary/70" />
          <span>
            {mc === '1.8.9' ? (
              <>
                Fabric itself starts at Minecraft 1.14, so 1.8.9 needs the{' '}
                <a href="https://ornithemc.net/" target="_blank" rel="noopener noreferrer" className="text-white/80 hover:text-primary">Fabric Loader from Ornithe</a>
                {' '}and Java 17 or newer, no Fabric API. The Lux Launcher sets all of this up by itself.
              </>
            ) : (
              <>
                Needs the{' '}
                <a href="https://fabricmc.net/use/installer/" target="_blank" rel="noopener noreferrer" className="text-white/80 hover:text-primary">Fabric Loader</a>{' '}
                and{' '}
                <a href="https://modrinth.com/mod/fabric-api" target="_blank" rel="noopener noreferrer" className="text-white/80 hover:text-primary">Fabric API</a>
                {mc ? ` for Minecraft ${mc}` : ''}{mc ? ` (${javaFor(mc)})` : ''}.
              </>
            )}
          </span>
        </div>
        <div className="flex items-start gap-2">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary/70" />
          <span>Put the jar into the <code className="rounded bg-white/6 px-1 text-white/80">mods</code> folder of your instance and start the game. The menu opens with Right Shift.</span>
        </div>
        <div className="flex items-start gap-2">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-white/60" />
          <span>
            Easier: in the Lux Launcher, the Client tab installs and updates the mod for you.{' '}
            <a href={data.releasesPage || RELEASES_PAGE} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-white/80 hover:text-primary">
              All releases <ExternalLink className="h-3 w-3" />
            </a>
          </span>
        </div>
      </div>
    </div>
  )
}
