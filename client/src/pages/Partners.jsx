import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Instagram, MessageSquare, Music2, Twitch, Users, X, Youtube } from 'lucide-react'
import PageShell from '../components/PageShell'
import MinecraftViewer from '../components/lux/MinecraftViewer'

/* /partners: all Lux partners with their Minecraft skin, cape and cosmetics in 3D, their creator
   code and links. Edited in the admin panel (Creators > Page). */

const DISCORD = 'https://discord.com/invite/zkduHszK2e'
const LINKS = [
  ['twitch', 'Twitch', Twitch], ['youtube', 'YouTube', Youtube], ['tiktok', 'TikTok', Music2],
  ['discord', 'Discord', MessageSquare], ['instagram', 'Instagram', Instagram], ['x', 'X', X],
]

/** Skin of a Minecraft name: { url, slim } (Steve until it is there). */
function useSkin(name, active) {
  const [skin, setSkin] = useState({ url: '/api/lux/skin/MHF_Steve', slim: false })
  useEffect(() => {
    if (!active) return
    let cancelled = false
    let url = null
    fetch(`/api/lux/skin/${encodeURIComponent(name)}`).then(async r => {
      if (!r.ok) return
      const slim = r.headers.get('X-Skin-Model') === 'slim'
      const blob = await r.blob()
      if (cancelled) return
      url = URL.createObjectURL(blob)
      setSkin({ url, slim })
    }).catch(() => {})
    return () => {
      cancelled = true
      if (url) window.setTimeout(() => URL.revokeObjectURL(url), 2000)
    }
  }, [name, active])
  return skin
}

/** 3D only for cards on the screen: browsers allow just a few 3D views at the same time. */
function useVisible() {
  const ref = useRef(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { rootMargin: '80px' })
    io.observe(ref.current)
    return () => io.disconnect()
  }, [])
  return [ref, visible]
}

function Figure({ partner }) {
  const [ref, visible] = useVisible()
  const skin = useSkin(partner.name, visible)
  return (
    <div ref={ref} className="h-[340px] bg-[radial-gradient(circle_at_50%_40%,#2c2c38,#0d0d10_70%)]">
      {visible && <MinecraftViewer skin={skin.url} slim={skin.slim} cape={partner.cape} cosmetics={partner.cosmetics.map(c => c.id)} zoom={false} />}
    </div>
  )
}

function Code({ code }) {
  const [copied, setCopied] = useState(false)
  const copy = () => navigator.clipboard.writeText(code).then(() => {
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1500)
  }).catch(() => {})
  return (
    <button type="button" onClick={copy} title="Copy the creator code"
      className="inline-flex items-center gap-2 rounded-lg bg-primary/15 px-3 py-1.5 font-mono text-sm font-bold tracking-widest text-primary transition hover:bg-primary/25">
      {code} {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  )
}

function Card({ partner }) {
  const links = LINKS.filter(([id]) => partner.links[id])
  return (
    <article className="flex flex-col overflow-hidden rounded-[2rem] border border-white/5 bg-surface/50 transition hover:border-primary/30">
      <Figure partner={partner} />
      <div className="flex flex-1 flex-col gap-4 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-xl font-black text-white">{partner.name}</h2>
          <Code code={partner.code} />
        </div>
        {partner.bio && <p className="whitespace-pre-line text-sm leading-relaxed text-gray-400">{partner.bio}</p>}
        {partner.cosmetics.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {partner.cosmetics.map(c => <span key={c.id} className="rounded-lg border border-white/5 bg-black/30 px-2 py-1 text-[11px] font-semibold text-white/50">{c.name}</span>)}
          </div>
        )}
        {links.length > 0 && (
          <div className="mt-auto flex flex-wrap gap-2 pt-1">
            {links.map(([id, label, Icon]) => (
              <a key={id} href={partner.links[id]} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-2 text-xs font-bold text-gray-200 transition hover:border-primary hover:text-white">
                <Icon className="h-3.5 w-3.5" /> {label}
              </a>
            ))}
          </div>
        )}
      </div>
    </article>
  )
}

export default function Partners() {
  const [list, setList] = useState(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    fetch('/api/lux/partners').then(r => (r.ok ? r.json() : Promise.reject(new Error()))).then(d => setList(d.partners || [])).catch(() => { setFailed(true); setList([]) })
  }, [])

  return (
    <PageShell>
      <main className="mx-auto max-w-6xl px-6 pb-24 pt-32">
        <header className="mx-auto mb-12 max-w-2xl text-center">
          <p className="text-sm font-black uppercase tracking-[0.3em] text-primary">Lux Client</p>
          <h1 className="mt-4 text-4xl font-black tracking-tight text-white">Our partners</h1>
          <p className="mt-3 text-gray-400">These creators play with the Lux Client. Enter one of their codes in the Lux shop to support them. With your very first code you also earn a free cosmetic.</p>
        </header>
        {list === null && <p className="text-center text-gray-500">Loading...</p>}
        {list && list.length === 0 && <p className="text-center text-gray-500">{failed ? 'The partners could not be loaded. Please try again later.' : 'The first partners will be here soon.'}</p>}
        <div className={`grid gap-6 ${list && list.length < 3 ? 'mx-auto max-w-3xl sm:grid-cols-2' : 'sm:grid-cols-2 lg:grid-cols-3'}`}>
          {(list || []).map(p => <Card key={p.name} partner={p} />)}
        </div>
        <section className="mt-12 flex flex-col items-center gap-3 rounded-[2rem] border border-white/5 bg-surface/50 p-8 text-center">
          <Users className="h-6 w-6 text-primary" />
          <h2 className="text-xl font-black text-white">You stream or make videos?</h2>
          <p className="max-w-lg text-sm text-gray-400">Small creators are welcome. Write to us on Discord and become a partner.</p>
          <a href={DISCORD} target="_blank" rel="noopener noreferrer" className="mt-2 rounded-xl bg-primary px-5 py-2.5 font-bold text-black transition hover:opacity-90">Open Discord</a>
        </section>
      </main>
    </PageShell>
  )
}
