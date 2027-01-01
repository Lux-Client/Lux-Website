import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Check, Copy, Gift, Instagram, MessageSquare, Music2, Package, Shirt, Twitch, Users, X, Youtube } from 'lucide-react'
import PageShell from '../components/PageShell'
import MinecraftViewer from '../components/lux/MinecraftViewer'

/* /partners: all Lux partners with their Minecraft skin. A click opens /partners/<name>: the cape the
   partner is wearing, all of its partner cosmetics to try out in 3D, the creator code and the links.
   Edited in the admin panel (Creators: "Page" for text and links, "Edit" for the cosmetics). */

const DISCORD = 'https://discord.com/invite/zkduHszK2e'
const LINKS = [
  ['twitch', 'Twitch', Twitch], ['youtube', 'YouTube', Youtube], ['tiktok', 'TikTok', Music2],
  ['discord', 'Discord', MessageSquare], ['instagram', 'Instagram', Instagram], ['x', 'X', X],
]
const STAGE = 'dark bg-[radial-gradient(circle_at_50%_40%,#2c2c38,#0d0d10_70%)]'

function usePartners() {
  const [state, setState] = useState({ list: null, failed: false })
  useEffect(() => {
    let cancelled = false
    fetch('/api/lux/partners').then(r => (r.ok ? r.json() : Promise.reject(new Error())))
      .then(d => { if (!cancelled) setState({ list: d.partners || [], failed: false }) })
      .catch(() => { if (!cancelled) setState({ list: [], failed: true }) })
    return () => { cancelled = true }
  }, [])
  return state
}

/** Skin of a Minecraft name: { url, slim } (Steve until it is there). */
function useSkin(name, active) {
  const [skin, setSkin] = useState({ url: '/api/lux/skin/MHF_Steve', slim: false })
  useEffect(() => {
    if (!active) return undefined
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
  const [ref, visible] = useVisible()
  const skin = useSkin(partner.name, visible)
  return (
    <Link to={`/partners/${encodeURIComponent(partner.name)}`}
      className="group flex flex-col overflow-hidden rounded-[2rem] border border-white/5 bg-surface/50 transition hover:-translate-y-1 hover:border-primary/40">
      {/* the whole card is the link, so the figure only turns by itself here */}
      <div ref={ref} className={`pointer-events-none h-[320px] ${STAGE}`}>
        {visible && <MinecraftViewer skin={skin.url} slim={skin.slim} zoom={false} />}
      </div>
      <div className="flex items-center justify-between gap-3 p-6">
        <div className="min-w-0">
          <h2 className="truncate text-xl font-extrabold text-white">{partner.name}</h2>
          {partner.items.length > 0 && <p className="mt-0.5 text-xs font-semibold text-gray-500">{partner.items.length} partner {partner.items.length === 1 ? 'cosmetic' : 'cosmetics'}</p>}
        </div>
        <ArrowRight className="h-5 w-5 shrink-0 text-gray-500 transition group-hover:translate-x-1 group-hover:text-primary" />
      </div>
    </Link>
  )
}

export default function Partners() {
  const { list, failed } = usePartners()
  return (
    <PageShell>
      <main className="mx-auto max-w-6xl px-6 pb-24 pt-32">
        <header className="mx-auto mb-12 max-w-2xl text-center">
          <p className="text-sm font-extrabold uppercase tracking-[0.3em] text-primary">Lux Client</p>
          <h1 className="mt-4 text-4xl font-extrabold tracking-tight text-white">Our partners</h1>
          <p className="mt-3 text-gray-400">These creators play with the Lux Client. Enter one of their codes in the Lux shop to support them. With your very first code you also earn a free cosmetic.</p>
        </header>
        {list === null && <p className="text-center text-gray-500">Loading...</p>}
        {list && list.length === 0 && <p className="text-center text-gray-500">{failed ? 'The partners could not be loaded. Please try again later.' : 'The first partners will be here soon.'}</p>}
        <div className="flex flex-wrap justify-center gap-6">
          {(list || []).map(p => <div key={p.name} className="w-full max-w-sm sm:w-[calc(50%-0.75rem)] lg:w-[calc(33.333%-1rem)]"><Card partner={p} /></div>)}
        </div>
        <section className="mt-12 flex flex-col items-center gap-3 rounded-[2rem] border border-white/5 bg-surface/50 p-8 text-center">
          <Users className="h-6 w-6 text-primary" />
          <h2 className="text-xl font-extrabold text-white">You stream or make videos?</h2>
          <p className="max-w-lg text-sm text-gray-400">Small creators are welcome. Write to us on Discord and become a partner.</p>
          <a href={DISCORD} target="_blank" rel="noopener noreferrer" className="mt-2 rounded-xl bg-primary px-5 py-2.5 font-bold text-black transition hover:opacity-90">Open Discord</a>
        </section>
      </main>
    </PageShell>
  )
}

function Section({ icon: Icon, title, children }) {
  return (
    <section className="rounded-3xl border border-white/5 bg-surface/50 p-6">
      <h2 className="mb-4 flex items-center gap-2 text-sm font-extrabold text-white"><Icon className="h-4 w-4 text-primary" /> {title}</h2>
      {children}
    </section>
  )
}

function Overview({ partner }) {
  const skin = useSkin(partner.name, true)
  const [shown, setShown] = useState(null) // partner cosmetic on the figure, null = just skin and cape
  const [kind, id] = shown ? shown.split(':') : []
  const links = LINKS.filter(([key]) => partner.links[key])
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[1.1fr_1fr]">
      <div className={`relative h-[440px] overflow-hidden rounded-[2rem] border border-white/5 sm:h-[560px] lg:sticky lg:top-28 ${STAGE}`}>
        <MinecraftViewer skin={skin.url} slim={skin.slim} zoom={false} cape={partner.cape?.image || null}
          cosmetic={kind === 'cosmetic' ? id : null} emote={kind === 'emote' ? id : null} />
        <p className="pointer-events-none absolute inset-x-0 bottom-4 text-center text-xs font-semibold text-white/70">Drag to turn</p>
      </div>
      <div className="flex flex-col gap-5">
        <header>
          <p className="text-sm font-extrabold uppercase tracking-[0.3em] text-primary">Lux Partner</p>
          <h1 className="mt-2 break-words text-4xl font-extrabold tracking-tight text-white">{partner.name}</h1>
          {partner.bio && <p className="mt-3 whitespace-pre-line leading-relaxed text-gray-400">{partner.bio}</p>}
          {links.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-2">
              {links.map(([key, label, Icon]) => (
                <a key={key} href={partner.links[key]} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 px-3 py-2 text-xs font-bold text-gray-200 transition hover:border-primary hover:text-white">
                  <Icon className="h-3.5 w-3.5" /> {label}
                </a>
              ))}
            </div>
          )}
        </header>
        <Section icon={Gift} title="Creator code">
          <div className="flex flex-wrap items-center gap-4">
            <Code code={partner.code} />
            <p className="min-w-[12rem] flex-1 text-sm text-gray-400">Enter it in the Lux shop to support {partner.name}. It costs you nothing.</p>
          </div>
        </Section>
        {partner.items.length > 0 && (
          <Section icon={Package} title={partner.bundle || 'Partner cosmetics'}>
            <p className="-mt-2 mb-4 text-sm text-gray-400">Click one to see it on the figure.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {partner.items.map(i => (
                <button key={i.item} type="button" aria-pressed={shown === i.item} onClick={() => setShown(s => (s === i.item ? null : i.item))}
                  className={`rounded-2xl border px-4 py-3 text-left transition ${shown === i.item ? 'border-primary bg-primary/10' : 'border-white/8 bg-well hover:border-white/25'}`}>
                  <span className="block text-sm font-bold text-white">{i.name}</span>
                  <span className="mt-0.5 block text-xs text-gray-500">{i.category}</span>
                </button>
              ))}
            </div>
          </Section>
        )}
        {partner.cape && (
          <Section icon={Shirt} title="Wearing this cape">
            <div className="flex items-center justify-between gap-4 text-sm">
              <span className="text-gray-400">{partner.cape.name || 'Own design'}</span>
              {partner.cape.id && <Link to={`/capes/${partner.cape.id}`} className="font-bold text-primary hover:underline">Open cape</Link>}
            </div>
          </Section>
        )}
      </div>
    </div>
  )
}

export function PartnerPage() {
  const { name } = useParams()
  const { list, failed } = usePartners()
  const partner = (list || []).find(p => p.name.toLowerCase() === name.toLowerCase())
  return (
    <PageShell>
      <main className="mx-auto max-w-6xl px-6 pb-24 pt-32">
        <Link to="/partners" className="mb-6 inline-flex items-center gap-2 text-sm font-bold text-gray-400 transition hover:text-white"><ArrowLeft className="h-4 w-4" /> All partners</Link>
        {list === null && <p className="text-center text-gray-500">Loading...</p>}
        {list && !partner && <p className="py-20 text-center text-gray-500">{failed ? 'The partner could not be loaded. Please try again later.' : `${name} is not a Lux partner.`}</p>}
        {partner && <Overview key={partner.name} partner={partner} />}
      </main>
    </PageShell>
  )
}
