import { useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Award, Check, ChevronRight, Coins, Copy, Gift, Heart, LayoutDashboard, MonitorPlay, Star, Users, X } from 'lucide-react'
import PageShell from '../components/PageShell'
import useAuth from '../hooks/useAuth'

/* /creator: support a creator with a creator code (one at a time, runs out after 14 days) and,
   for partners, the creator dashboard: earnings, milestones with their giveaway codes and the
   8 OBS stream overlays. */

async function call(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'include',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || 'That did not work.')
  return data
}

const fmt = n => Number(n || 0).toLocaleString('de-DE')
const date = ms => new Date(ms).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Berlin' })
const daysLeft = ms => Math.max(0, Math.ceil((ms - Date.now()) / 86400000))

function CopyButton({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      onClick={() => navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) })}
      className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 px-2.5 py-1 text-xs text-gray-300 transition hover:border-primary hover:text-white"
    >
      {done ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />} {done ? 'Copied' : label}
    </button>
  )
}

const hours = ms => {
  const h = ms / 3600000
  return Number.isInteger(h) ? `${h} hour${h === 1 ? '' : 's'}` : `${Math.round(ms / 60000)} minutes`
}

function SupportCard() {
  const [players, setPlayers] = useState(null)
  const [codes, setCodes] = useState({})
  const [error, setError] = useState(null)
  const load = () => call('/api/lux/account/creator-code').then(d => setPlayers(d.players || [])).catch(() => setPlayers([]))
  useEffect(() => { load() }, [])

  const set = async uuid => {
    setError(null)
    try {
      await call('/api/lux/account/creator-code', { method: 'POST', body: { uuid, code: codes[uuid] || '' } })
      setCodes(c => ({ ...c, [uuid]: '' }))
      load()
    } catch (e) { setError(e.message) }
  }
  const remove = async uuid => {
    await call(`/api/lux/account/creator-code/${uuid}`, { method: 'DELETE' }).catch(() => {})
    load()
  }

  return (
    <section className="rounded-[2rem] border border-white/5 bg-surface/50 p-8">
      <h2 className="flex items-center gap-2 text-xl font-black text-white"><Heart className="h-5 w-5 text-primary" /> Support a creator</h2>
      <p className="mt-2 text-sm text-gray-400">
        Enter the creator code of your favourite streamer. Part of the Lux Coins you spend in the shop goes to them - it costs you nothing extra.
        With your very first code you also get one cosmetic of your choice for free after playing for a while.
        Only one code can be active. It runs out after 14 days, then you can enter it again (or another one).
      </p>
      {players === null && <p className="mt-6 text-gray-500">Loading...</p>}
      {players && players.length === 0 && (
        <p className="mt-6 text-sm text-gray-400">No Minecraft account linked yet. You don't need one: enter the code in the game (Lux shop → Creator code).</p>
      )}
      {error && <p className="mt-4 rounded-lg bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
      <div className="mt-6 space-y-4">
        {(players || []).map(p => (
          <div key={p.uuid} className="rounded-2xl border border-white/5 bg-black/30 p-5">
            <p className="text-sm font-semibold text-white">{p.name}</p>
            {p.active ? (
              <div className="mt-3 flex flex-wrap items-center gap-3">
                <span className="rounded-lg bg-primary/15 px-3 py-1.5 font-mono text-lg font-bold tracking-widest text-primary">{p.active.code}</span>
                <span className="text-sm text-gray-400">supports {p.active.creator} · {daysLeft(p.active.expiresAt)} days left (until {date(p.active.expiresAt)})</span>
                <button type="button" onClick={() => remove(p.uuid)} className="ml-auto inline-flex items-center gap-1 text-xs text-gray-500 hover:text-red-300"><X className="h-3.5 w-3.5" /> Remove</button>
              </div>
            ) : <p className="mt-2 text-sm text-gray-500">No creator code active.</p>}
            {p.welcome && !p.welcome.claimed && (
              <p className="mt-3 rounded-xl border border-primary/30 bg-primary/10 p-3 text-sm text-gray-200">
                {p.welcome.ready
                  ? <><b className="text-primary">Your free cosmetic is ready!</b> Open the Lux shop in the game and pick any one you like.</>
                  : <><b className="text-primary">Free cosmetic:</b> play {hours(p.welcome.needMs)} with the Lux Client and pick any cosmetic from the shop for free. Played so far: {Math.floor(p.welcome.playedMs / 60000)} of {Math.round(p.welcome.needMs / 60000)} minutes.</>}
              </p>
            )}
            <div className="mt-3 flex gap-2">
              <input
                value={codes[p.uuid] || ''}
                onChange={e => setCodes(c => ({ ...c, [p.uuid]: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '').slice(0, 16) }))}
                placeholder={p.active ? 'Change code' : 'Creator code'}
                className="flex-1 rounded-xl border border-white/10 bg-black/40 px-4 py-2.5 font-mono tracking-widest text-white outline-none focus:border-primary"
              />
              <button type="button" disabled={(codes[p.uuid] || '').length < 3} onClick={() => set(p.uuid)} className="rounded-xl bg-primary px-5 font-bold text-black transition hover:opacity-90 disabled:opacity-40">
                {p.active ? 'Change' : 'Use'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

const SECTIONS = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard, text: 'Your code and the most important numbers at a glance.' },
  { id: 'earnings', label: 'Earnings', icon: Coins, text: 'Lux Coins from your supporters, per day and per month.' },
  { id: 'milestones', label: 'Milestones', icon: Award, text: 'Goals for your community and the giveaway codes you earned.' },
  { id: 'obs', label: 'OBS overlays', icon: MonitorPlay, text: '8 animated stream overlays with your code, ready for OBS.' },
  { id: 'support', label: 'Support a creator', icon: Heart, text: 'The creator code you use yourself.' },
]

const OVERLAY_INFO = {
  1: 'Card in a corner with your code, glowing border and sparks.',
  2: 'Full-width bar at the bottom, the right text keeps changing.',
  3: 'Golden pill that shows you are a Lux Partner.',
  4: 'Endless ticker along the bottom edge.',
  5: 'Card that cycles through 4 messages with a progress bar. Always the same size, long texts get smaller.',
  6: 'Pops in for 15 seconds every 2 minutes (faster here in the preview).',
  7: 'Floating download card with the website and your code.',
  8: 'Tiny tag with only your code, for a clean layout.',
}

// Backdrop behind the transparent overlays, so the preview looks like a stream.
const BACKDROP = 'bg-[url(/resources/overlay-preview.jpg)] bg-cover bg-center'

function OverlayFrame({ o, reload, scale = 0.3 }) {
  const ref = useRef(null)
  const [s, setS] = useState(scale)
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const fit = () => setS(el.clientWidth / 1920)
    fit()
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return (
    <div ref={ref} className={`relative aspect-video w-full overflow-hidden ${BACKDROP}`}>
      <iframe key={reload} title={o.name} src={`${o.path}?preview=1`} style={{ transform: `scale(${s})` }} className="pointer-events-none absolute left-0 top-0 h-[1080px] w-[1920px] origin-top-left border-0" />
    </div>
  )
}

function Stat({ icon: Icon, label, value }) {
  return (
    <div className="rounded-2xl border border-white/5 bg-black/30 p-4">
      <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500"><Icon className="h-3.5 w-3.5" /> {label}</p>
      <p className="mt-2 text-xl font-black text-white">{value}</p>
    </div>
  )
}

function Overview({ c }) {
  const next = c.milestones.find(m => !m.reached)
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat icon={Users} label="Supporters now" value={fmt(c.supporters)} />
        <Stat icon={Star} label="Buyers (all time)" value={fmt(c.buyers)} />
        <Stat icon={Coins} label="This month" value={`${fmt(c.earnedMonth)} / ${fmt(c.monthlyCap)}`} />
        <Stat icon={Gift} label="Earned in total" value={fmt(c.earnedTotal)} />
      </div>
      {next && (
        <div className="rounded-2xl border border-white/5 bg-black/30 p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-gray-500">Next milestone</p>
          <p className="mt-1 font-semibold text-white">{fmt(c.buyers)} / {fmt(next.buyers)} buyers</p>
          <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/5"><div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, Math.round((c.buyers / next.buyers) * 100))}%` }} /></div>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {SECTIONS.filter(x => x.id !== 'overview').map(x => (
          <Link key={x.id} to={`/creator/${x.id}`} className="group flex items-start gap-4 rounded-2xl border border-white/5 bg-black/30 p-5 transition hover:-translate-y-0.5 hover:border-primary/40 hover:bg-primary/[0.04]">
            <span className="grid h-11 w-11 flex-none place-items-center rounded-xl bg-primary/15 text-primary"><x.icon className="h-5 w-5" /></span>
            <span className="flex-1">
              <span className="flex items-center gap-1 font-bold text-white">{x.label} <ChevronRight className="h-4 w-4 text-gray-500 transition group-hover:translate-x-0.5 group-hover:text-primary" /></span>
              <span className="mt-1 block text-sm text-gray-400">{x.text}</span>
            </span>
          </Link>
        ))}
      </div>
    </div>
  )
}

function Earnings({ c }) {
  const days = Object.entries(c.perDay || {})
  const max = Math.max(1, ...days.map(([, v]) => v))
  const pct = Math.min(100, Math.round((c.earnedMonth / Math.max(1, c.monthlyCap)) * 100))
  return (
    <div className="space-y-6">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat icon={Coins} label="This month" value={fmt(c.earnedMonth)} />
        <Stat icon={Gift} label="Earned in total" value={fmt(c.earnedTotal)} />
        <Stat icon={Star} label="Purchases with your code" value={fmt(c.purchases)} />
      </div>
      <div className="rounded-2xl border border-white/5 bg-black/30 p-5">
        <div className="flex items-center justify-between text-sm"><span className="font-semibold text-white">Monthly cap</span><span className="text-gray-400">{fmt(c.earnedMonth)} / {fmt(c.monthlyCap)} Lux Coins</span></div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-white/5"><div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} /></div>
        <p className="mt-3 text-xs text-gray-500">You get {c.commission}% of the Lux Coins your supporters spend (not coins from daily rewards). Coins land on your Minecraft account right away.</p>
      </div>
      <div className="rounded-2xl border border-white/5 bg-black/30 p-5">
        <p className="text-xs font-bold uppercase tracking-wider text-gray-500">Last 30 days</p>
        {days.length === 0 ? <p className="mt-3 text-sm text-gray-500">No sales yet. Show your code in the stream with an overlay.</p> : (
          <div className="mt-3 flex h-40 items-end gap-1">
            {days.map(([d, v]) => <div key={d} title={`${d}: ${v}`} className="flex-1 rounded-t bg-primary/70 transition hover:bg-primary" style={{ height: `${Math.max(4, (v / max) * 100)}%` }} />)}
          </div>
        )}
      </div>
    </div>
  )
}

function Milestones({ c }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-400">Different players who bought something with your code. Each milestone gives you codes to give away in your stream.</p>
      {c.milestones.map(m => {
        const pct = Math.min(100, Math.round((c.buyers / m.buyers) * 100))
        return (
          <div key={m.id} className={`rounded-2xl border p-4 ${m.reached ? 'border-emerald-500/20 bg-emerald-500/[0.05]' : 'border-white/5 bg-black/30'}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold text-white">{fmt(m.buyers)} buyers</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {m.credits > 0 && <span className="rounded-lg bg-primary/15 px-2.5 py-1 text-xs font-bold text-primary">{m.count}× {fmt(m.credits)} Lux Coins</span>}
                  {m.names.map(n => <span key={n} className="rounded-lg bg-white/10 px-2.5 py-1 text-xs font-bold text-white">{m.count}× {n}</span>)}
                  {m.missingPartnerItem && <span className="rounded-lg bg-amber-500/10 px-2.5 py-1 text-xs text-amber-300">{m.count}× your partner cosmetic (not assigned yet)</span>}
                </div>
                <p className="mt-1 text-[11px] text-gray-500">{m.count} giveaway codes, each code gives everything listed.</p>
              </div>
              {m.reached ? <span className="text-xs font-bold text-emerald-300">Reached {date(m.reachedAt)}</span> : <span className="text-xs text-gray-500">{fmt(c.buyers)} / {fmt(m.buyers)}</span>}
            </div>
            {!m.reached && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/5"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${pct}%` }} /></div>}
            {m.codes && (
              <div className="mt-3">
                <div className="flex flex-wrap gap-1.5">
                  {m.codes.map(x => (
                    <span key={x.code} className={`rounded-md px-2 py-1 font-mono text-xs ${x.used ? 'bg-white/5 text-gray-600 line-through' : 'bg-white/10 text-gray-200'}`}>{x.code}</span>
                  ))}
                </div>
                <div className="mt-2"><CopyButton text={m.codes.filter(x => !x.used).map(x => x.code).join('\n')} label="Copy unused codes" /></div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

function Obs({ c }) {
  const [overlay, setOverlay] = useState(c.overlay)
  const [saved, setSaved] = useState(0)
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState(1)
  const save = async () => {
    setBusy(true)
    try {
      await call('/api/lux/account/creator/overlay', { method: 'PUT', body: { id: c.id, overlay } })
      setSaved(x => x + 1)
    } finally { setBusy(false) }
  }
  const sel = c.overlays.find(o => o.n === pick) || c.overlays[0]
  const field = 'mt-1 block w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-white'
  return (
    <div className="space-y-6">
      <div className="overflow-hidden rounded-2xl border border-white/5 bg-black/40">
        <OverlayFrame o={sel} reload={saved} />
        <div className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div>
            <p className="font-bold text-white">{sel.n}. {sel.name}</p>
            <p className="text-sm text-gray-400">{OVERLAY_INFO[sel.n]}</p>
          </div>
          <CopyButton text={`${window.location.origin}${sel.path}`} label="Copy OBS link" />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {c.overlays.map(o => (
          <button key={o.n} type="button" onClick={() => setPick(o.n)} className={`overflow-hidden rounded-xl border text-left transition ${o.n === pick ? 'border-primary' : 'border-white/5 hover:border-white/20'}`}>
            <OverlayFrame o={o} reload={saved} />
            <p className="truncate bg-black/40 px-3 py-2 text-xs font-semibold text-white">{o.n}. {o.name}</p>
          </button>
        ))}
      </div>

      <div className="rounded-2xl border border-white/5 bg-black/30 p-5">
        <p className="font-bold text-white">Style (for all 8 overlays)</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-5">
          <label className="text-xs text-gray-400">Colour<input type="color" value={overlay.color} onChange={e => setOverlay(o => ({ ...o, color: e.target.value }))} className="mt-1 block h-10 w-full rounded-lg bg-transparent" /></label>
          <label className="text-xs text-gray-400">Second colour<input type="color" value={overlay.accent} onChange={e => setOverlay(o => ({ ...o, accent: e.target.value }))} className="mt-1 block h-10 w-full rounded-lg bg-transparent" /></label>
          <label className="text-xs text-gray-400">Text<input value={overlay.text} maxLength={40} onChange={e => setOverlay(o => ({ ...o, text: e.target.value }))} className={field} /></label>
          <label className="text-xs text-gray-400">Small text<input value={overlay.sub} maxLength={60} onChange={e => setOverlay(o => ({ ...o, sub: e.target.value }))} className={field} /></label>
          <label className="text-xs text-gray-400">Corner
            <select value={overlay.pos} onChange={e => setOverlay(o => ({ ...o, pos: e.target.value }))} className={field}>
              <option value="tl">Top left</option><option value="tr">Top right</option><option value="bl">Bottom left</option><option value="br">Bottom right</option>
            </select>
          </label>
        </div>
        <button type="button" disabled={busy} onClick={save} className="mt-4 rounded-xl bg-primary px-5 py-2 text-sm font-bold text-black hover:opacity-90 disabled:opacity-40">{busy ? 'Saving...' : 'Save and update previews'}</button>
      </div>

      <div className="rounded-2xl border border-white/5 bg-black/30 p-5 text-sm text-gray-400">
        <p className="font-bold text-white">How to add it in OBS</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          <li>Copy the link of an overlay.</li>
          <li>OBS: Sources → + → Browser, paste the link as URL.</li>
          <li>Width 1920, height 1080. The background is transparent, only the overlay shows.</li>
        </ol>
        <p className="mt-2">One link can be changed on its own with <code className="text-gray-300">?text=...&amp;color=ff8800&amp;pos=tl</code>.</p>
      </div>
    </div>
  )
}

function Dashboard({ creators, section }) {
  const [idx, setIdx] = useState(0)
  const c = creators[Math.min(idx, creators.length - 1)]
  const current = SECTIONS.find(x => x.id === section) || SECTIONS[0]
  return (
    <div className="grid gap-6 lg:grid-cols-[220px_1fr]">
      <aside className="lg:sticky lg:top-28 lg:self-start">
        {creators.length > 1 && (
          <select value={idx} onChange={e => setIdx(Number(e.target.value))} className="mb-3 w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-sm text-white">
            {creators.map((x, i) => <option key={x.id} value={i}>{x.name}</option>)}
          </select>
        )}
        <nav className="flex gap-1 overflow-x-auto lg:flex-col">
          {SECTIONS.map(x => (
            <Link key={x.id} to={x.id === 'overview' ? '/creator' : `/creator/${x.id}`}
              className={`flex flex-none items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm font-semibold transition ${x.id === current.id ? 'bg-primary/15 text-primary' : 'text-gray-400 hover:bg-white/5 hover:text-white'}`}>
              <x.icon className="h-4 w-4" /> {x.label}
            </Link>
          ))}
        </nav>
      </aside>
      <section className="min-w-0 rounded-[2rem] border border-primary/20 bg-surface/50 p-6 sm:p-8">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
          <div>
            <p className="text-xs font-black uppercase tracking-[0.3em] text-primary">Lux Partner · {c.name}</p>
            <h2 className="mt-1 text-2xl font-black text-white">{current.label}</h2>
          </div>
          <div className="flex items-center gap-3">
            <span className="rounded-xl bg-primary/15 px-4 py-2 font-mono text-xl font-black tracking-widest text-primary">{c.code}</span>
            <CopyButton text={c.code} />
          </div>
        </div>
        {current.id === 'overview' && <Overview c={c} />}
        {current.id === 'earnings' && <Earnings c={c} />}
        {current.id === 'milestones' && <Milestones c={c} />}
        {current.id === 'obs' && <Obs key={c.id} c={c} />}
        {current.id === 'support' && <SupportCard />}
      </section>
    </div>
  )
}

export default function Creator() {
  const auth = useAuth()
  const { section } = useParams()
  const [creators, setCreators] = useState(null)
  const load = () => call('/api/lux/account/creator').then(d => setCreators(d.creators || [])).catch(() => setCreators([]))
  useEffect(() => { if (auth.loggedIn) load() }, [auth.loggedIn])

  return (
    <PageShell>
      <main className={`mx-auto space-y-8 px-6 pb-24 pt-32 ${creators && creators.length ? 'max-w-6xl' : 'max-w-5xl'}`}>
        <header className="text-center">
          <p className="text-sm font-black uppercase tracking-[0.3em] text-primary">Lux Client</p>
          <h1 className="mt-4 text-4xl font-black tracking-tight text-white">{creators && creators.length ? 'Creator dashboard' : 'Creator codes'}</h1>
          <p className="mt-3 text-gray-400">{creators && creators.length ? 'Everything for your stream: earnings, giveaways and OBS overlays.' : 'Support your favourite creator with a creator code.'}</p>
        </header>
        {auth.loading && <p className="text-center text-gray-400">Loading...</p>}
        {!auth.loading && !auth.loggedIn && (
          <div className="rounded-[2rem] border border-white/5 bg-surface/50 p-8 text-center">
            <p className="text-lg font-bold text-white">No Lux account needed</p>
            <p className="mt-2 text-gray-400">Just enter the creator code in the game: open the Lux shop and click <b className="text-gray-200">Creator code</b>. That is all.</p>
            <p className="mt-4 text-xs text-gray-500">Only if you want to set it here on the website, sign in, so we know which Minecraft account it is for. Creators sign in here for their dashboard.</p>
            <a href={`/login?returnTo=${encodeURIComponent('/creator')}`} className="mt-4 inline-block rounded-xl border border-white/10 px-5 py-2 text-sm font-bold text-gray-200 hover:border-primary hover:text-white">Sign in (optional)</a>
          </div>
        )}
        {auth.loggedIn && creators && creators.length > 0 && <Dashboard creators={creators} section={section} />}
        {auth.loggedIn && creators && creators.length === 0 && <SupportCard />}
        <p className="text-center text-xs text-gray-500">Want to become a Lux Partner? Write to us on <a href="https://discord.com/invite/zkduHszK2e" target="_blank" rel="noreferrer" className="text-gray-300 hover:text-white">Discord</a>.</p>
      </main>
    </PageShell>
  )
}
