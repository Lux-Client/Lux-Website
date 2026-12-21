import { useEffect, useState } from 'react'
import { Award, Check, Copy, Gift, Heart, MonitorPlay, Star, Users, X } from 'lucide-react'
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
        Only one code can be active. It runs out after 14 days, then you can enter it again (or another one).
      </p>
      {players === null && <p className="mt-6 text-gray-500">Loading...</p>}
      {players && players.length === 0 && (
        <p className="mt-6 text-sm text-gray-400">No Minecraft account linked yet. You can also enter the code in the game: Lux shop → Creator code.</p>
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

function Dashboard({ c }) {
  const [overlay, setOverlay] = useState(c.overlay)
  const [saved, setSaved] = useState(0)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      await call('/api/lux/account/creator/overlay', { method: 'PUT', body: { id: c.id, overlay } })
      setSaved(x => x + 1)
    } finally { setBusy(false) }
  }
  const next = c.milestones.find(m => !m.reached)
  const days = Object.entries(c.perDay || {})
  const max = Math.max(1, ...days.map(([, v]) => v))
  return (
    <section className="rounded-[2rem] border border-primary/20 bg-surface/50 p-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.3em] text-primary">Lux Partner</p>
          <h2 className="mt-1 text-2xl font-black text-white">{c.name}</h2>
        </div>
        <div className="flex items-center gap-3">
          <span className="rounded-xl bg-primary/15 px-4 py-2 font-mono text-2xl font-black tracking-widest text-primary">{c.code}</span>
          <CopyButton text={c.code} />
        </div>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-4">
        {[
          [Users, 'Supporters now', fmt(c.supporters)],
          [Star, 'Buyers (all time)', fmt(c.buyers)],
          [Gift, 'This month', `${fmt(c.earnedMonth)} / ${fmt(c.monthlyCap)} ⛃`],
          [Gift, 'Earned in total', `${fmt(c.earnedTotal)} ⛃`],
        ].map(([Icon, label, value]) => (
          <div key={label} className="rounded-2xl border border-white/5 bg-black/30 p-4">
            <p className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-gray-500"><Icon className="h-3.5 w-3.5" /> {label}</p>
            <p className="mt-2 text-xl font-black text-white">{value}</p>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-gray-500">You get {c.commission}% of the Lux Coins your supporters spend (not coins from daily rewards). Coins land on your Minecraft account right away.</p>

      {days.length > 0 && (
        <div className="mt-6">
          <p className="text-xs font-bold uppercase tracking-wider text-gray-500">Last 30 days</p>
          <div className="mt-2 flex h-24 items-end gap-1">
            {days.map(([d, v]) => <div key={d} title={`${d}: ${v}`} className="flex-1 rounded-t bg-primary/70" style={{ height: `${Math.max(4, (v / max) * 100)}%` }} />)}
          </div>
        </div>
      )}

      <h3 className="mt-8 flex items-center gap-2 text-lg font-black text-white"><Award className="h-5 w-5 text-primary" /> Milestones</h3>
      <p className="text-sm text-gray-400">Different players who bought something with your code. Each milestone gives you codes to give away in your stream.</p>
      <div className="mt-4 space-y-3">
        {c.milestones.map(m => {
          const pct = Math.min(100, Math.round((c.buyers / m.buyers) * 100))
          return (
            <div key={m.id} className={`rounded-2xl border p-4 ${m.reached ? 'border-emerald-500/20 bg-emerald-500/[0.05]' : 'border-white/5 bg-black/30'}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold text-white">{m.buyers} buyers → {m.count}× {m.credits ? `${fmt(m.credits)} Lux Coins` : ''}{m.credits && m.names.length ? ' + ' : ''}{m.names.join(', ')}</p>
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
        {next && <p className="text-xs text-gray-500">Next: {next.buyers - c.buyers > 0 ? `${fmt(next.buyers - c.buyers)} more buyers` : 'any moment'}.</p>}
      </div>

      <h3 className="mt-8 flex items-center gap-2 text-lg font-black text-white"><MonitorPlay className="h-5 w-5 text-primary" /> Stream overlays (OBS)</h3>
      <p className="text-sm text-gray-400">
        In OBS: Sources → + → Browser → paste the link, width 1920, height 1080. The background is transparent.
        Colours and text below apply to all 8; you can also add <code className="text-gray-300">?text=...&amp;color=ff8800&amp;pos=tl</code> to one link.
      </p>
      <div className="mt-4 grid gap-3 sm:grid-cols-5">
        <label className="text-xs text-gray-400">Colour<input type="color" value={overlay.color} onChange={e => setOverlay(o => ({ ...o, color: e.target.value }))} className="mt-1 block h-10 w-full rounded-lg bg-transparent" /></label>
        <label className="text-xs text-gray-400">Second colour<input type="color" value={overlay.accent} onChange={e => setOverlay(o => ({ ...o, accent: e.target.value }))} className="mt-1 block h-10 w-full rounded-lg bg-transparent" /></label>
        <label className="text-xs text-gray-400">Text<input value={overlay.text} maxLength={40} onChange={e => setOverlay(o => ({ ...o, text: e.target.value }))} className="mt-1 block w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-white" /></label>
        <label className="text-xs text-gray-400">Small text<input value={overlay.sub} maxLength={60} onChange={e => setOverlay(o => ({ ...o, sub: e.target.value }))} className="mt-1 block w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-white" /></label>
        <label className="text-xs text-gray-400">Corner
          <select value={overlay.pos} onChange={e => setOverlay(o => ({ ...o, pos: e.target.value }))} className="mt-1 block w-full rounded-lg border border-white/10 bg-black/40 px-3 py-2 text-white">
            <option value="tl">Top left</option><option value="tr">Top right</option><option value="bl">Bottom left</option><option value="br">Bottom right</option>
          </select>
        </label>
      </div>
      <button type="button" disabled={busy} onClick={save} className="mt-3 rounded-xl bg-primary px-5 py-2 text-sm font-bold text-black hover:opacity-90 disabled:opacity-40">Save overlay settings</button>
      <div className="mt-5 grid gap-4 md:grid-cols-2">
        {c.overlays.map(o => {
          const url = `${window.location.origin}${o.path}`
          return (
            <div key={o.n} className="overflow-hidden rounded-2xl border border-white/5 bg-black/40">
              <div className="relative aspect-video w-full overflow-hidden bg-[repeating-conic-gradient(#1a1a1a_0_25%,#111_0_50%)] bg-[length:20px_20px]">
                <iframe key={saved} title={o.name} src={o.path} className="absolute left-0 top-0 h-[1080px] w-[1920px] origin-top-left scale-[0.3] border-0 pointer-events-none" />
              </div>
              <div className="flex items-center justify-between gap-2 p-3">
                <p className="text-sm font-semibold text-white">{o.n}. {o.name}</p>
                <CopyButton text={url} label="Copy link" />
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export default function Creator() {
  const auth = useAuth()
  const [creators, setCreators] = useState(null)
  const load = () => call('/api/lux/account/creator').then(d => setCreators(d.creators || [])).catch(() => setCreators([]))
  useEffect(() => { if (auth.loggedIn) load() }, [auth.loggedIn])

  return (
    <PageShell>
      <main className="mx-auto max-w-5xl space-y-8 px-6 pb-24 pt-32">
        <header className="text-center">
          <p className="text-sm font-black uppercase tracking-[0.3em] text-primary">Lux Client</p>
          <h1 className="mt-4 text-4xl font-black tracking-tight text-white">Creator codes</h1>
          <p className="mt-3 text-gray-400">Support your favourite creator - and creators: your dashboard and stream overlays.</p>
        </header>
        {auth.loading && <p className="text-center text-gray-400">Loading...</p>}
        {!auth.loading && !auth.loggedIn && (
          <div className="rounded-[2rem] border border-white/5 bg-surface/50 p-8 text-center">
            <p className="text-gray-400">Sign in with your Lux account first. You can also enter a creator code in the game (Lux shop).</p>
            <a href={`/login?returnTo=${encodeURIComponent('/creator')}`} className="mt-6 inline-block rounded-xl bg-primary px-6 py-3 font-bold text-black hover:opacity-90">Sign in</a>
          </div>
        )}
        {auth.loggedIn && (creators || []).map(c => <Dashboard key={c.id} c={c} />)}
        {auth.loggedIn && <SupportCard />}
        <p className="text-center text-xs text-gray-500">Want to become a Lux Partner? Write to us on <a href="https://pluginhub.de/discord.html" target="_blank" rel="noreferrer" className="text-gray-300 hover:text-white">Discord</a>.</p>
      </main>
    </PageShell>
  )
}
