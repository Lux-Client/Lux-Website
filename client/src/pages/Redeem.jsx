import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Coins, Gift, ShoppingBag, Ticket } from 'lucide-react'
import PageShell from '../components/PageShell'
import useAuth from '../hooks/useAuth'

/* Redeem a Lux code on the website. Cosmetics and credits belong to a Minecraft account, so the
   code goes to one of the Minecraft accounts linked to this website account. Links like
   /redeem?code=WINTER2026 fill the code in. */

const clean = v => v.toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32)

export default function Redeem() {
  const auth = useAuth()
  const [params] = useSearchParams()
  const [code, setCode] = useState(() => clean(params.get('code') || ''))
  const [players, setPlayers] = useState(null)
  const [uuid, setUuid] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)

  useEffect(() => {
    if (!auth.loggedIn) return
    fetch('/api/lux/account', { credentials: 'include' })
      .then(r => (r.ok ? r.json() : { players: [] }))
      .then(d => {
        const list = [...(d.players || [])].sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0))
        setPlayers(list)
        if (list[0]) setUuid(list[0].uuid)
      })
      .catch(() => setPlayers([]))
  }, [auth.loggedIn])

  const submit = async e => {
    e.preventDefault()
    if (code.length < 3) return
    setBusy(true)
    setError(null)
    setResult(null)
    try {
      const res = await fetch('/api/lux/account/redeem', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, uuid }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'That did not work.')
      setResult(data)
      setCode('')
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const shell = children => (
    <PageShell>
      <main className="mx-auto max-w-lg px-6 pb-24 pt-32">
        <header className="mb-10 text-center">
          <p className="text-sm font-black uppercase tracking-[0.3em] text-primary">Lux Client</p>
          <h1 className="mt-4 text-4xl font-black tracking-tight text-white">Redeem a code</h1>
          <p className="mt-3 text-gray-400">Get Lux Credits, cosmetics and more for your Minecraft account.</p>
        </header>
        <div className="rounded-[2rem] border border-white/5 bg-surface/50 p-8">{children}</div>
        <p className="mt-6 text-center text-xs text-gray-500">
          You can also redeem codes in the game: open the Lux shop and click <span className="text-gray-300">Redeem code</span>.
        </p>
      </main>
    </PageShell>
  )

  if (auth.loading) return shell(<p className="text-center text-gray-400">Loading...</p>)

  if (!auth.loggedIn) {
    const back = `/redeem${code ? `?code=${encodeURIComponent(code)}` : ''}`
    return shell(
      <div className="text-center">
        <p className="text-gray-400">Sign in with your Lux account first. The code is then added to your linked Minecraft account.</p>
        <a href={`/login?returnTo=${encodeURIComponent(back)}`} className="mt-6 inline-block rounded-xl bg-primary px-6 py-3 font-bold text-black transition hover:opacity-90">
          Sign in
        </a>
      </div>
    )
  }

  if (players && players.length === 0) {
    return shell(
      <div className="text-center">
        <Ticket className="mx-auto mb-4 h-10 w-10 text-white/20" />
        <h2 className="text-lg font-bold text-white">No Minecraft account linked yet</h2>
        <p className="mt-2 text-sm text-gray-400">
          Start Minecraft with Lux Client and click <span className="text-gray-200">Connect your Lux account</span> on the title screen.
          After that you can redeem codes here - or right in the game.
        </p>
        <Link to="/client" className="mt-6 inline-block rounded-xl border border-white/10 px-5 py-2.5 text-sm font-medium text-gray-300 transition hover:border-white/25 hover:text-white">
          Get Lux Client
        </Link>
      </div>
    )
  }

  return shell(
    <>
      {result && (
        <div className="mb-6 rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.07] p-5">
          <p className="flex items-center gap-2 font-bold text-emerald-300"><Gift className="h-4 w-4" /> Code redeemed for {result.player?.name}!</p>
          <ul className="mt-3 space-y-1.5 text-sm text-gray-200">
            {result.reward.credits > 0 && (
              <li className="flex items-center gap-2"><Coins className="h-4 w-4 text-amber-400" /> +{result.reward.credits.toLocaleString()} Lux Credits (now {Number(result.credits).toLocaleString()})</li>
            )}
            {result.reward.freeShop && <li className="flex items-center gap-2"><ShoppingBag className="h-4 w-4 text-primary" /> The whole cosmetic shop is now free for you</li>}
            {(result.reward.names || []).map((n, i) => <li key={i} className="flex items-center gap-2"><Gift className="h-4 w-4 text-primary" /> {n}</li>)}
          </ul>
          <p className="mt-3 text-xs text-gray-400">It shows up in the game within a few seconds (Lux shop - Mine).</p>
        </div>
      )}
      <form onSubmit={submit}>
        <label htmlFor="redeem-code" className="block text-sm font-medium text-gray-300">Code</label>
        <input
          id="redeem-code"
          value={code}
          onChange={e => setCode(clean(e.target.value))}
          placeholder="WINTER2026"
          autoComplete="off"
          autoFocus
          className="mt-3 w-full rounded-xl border border-white/10 bg-black/40 px-4 py-4 text-center font-mono text-2xl tracking-[0.2em] text-white outline-none transition focus:border-primary"
        />
        {players && players.length > 1 && (
          <>
            <label htmlFor="redeem-player" className="mt-5 block text-sm font-medium text-gray-300">For Minecraft account</label>
            <select
              id="redeem-player"
              value={uuid}
              onChange={e => setUuid(e.target.value)}
              className="mt-2 w-full rounded-xl border border-white/10 bg-black/40 px-4 py-3 text-white outline-none focus:border-primary"
            >
              {players.map(p => <option key={p.uuid} value={p.uuid}>{p.name}</option>)}
            </select>
          </>
        )}
        {players && players.length === 1 && (
          <p className="mt-4 text-center text-xs text-gray-500">For your Minecraft account <span className="font-semibold text-gray-300">{players[0].name}</span></p>
        )}
        {error && <p className="mt-4 rounded-lg bg-red-500/10 p-3 text-sm text-red-300">{error}</p>}
        <button
          type="submit"
          disabled={busy || code.length < 3 || players === null}
          className="mt-5 w-full rounded-xl bg-primary px-4 py-3 font-bold text-black transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {busy ? 'Redeeming...' : 'Redeem'}
        </button>
      </form>
    </>
  )
}
