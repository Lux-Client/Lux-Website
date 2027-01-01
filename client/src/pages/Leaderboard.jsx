import { useEffect, useState } from 'react'
import { Flame, Trophy } from 'lucide-react'
import PageShell from '../components/PageShell'
import useAuth from '../hooks/useAuth'

/* /leaderboard: the 10 longest running daily-reward streaks. Players can hide themselves here
   (for their linked Minecraft accounts) or in the game. */

export default function Leaderboard() {
  const auth = useAuth()
  const [list, setList] = useState(null)
  const [mine, setMine] = useState(null)

  const load = () => fetch('/api/lux/leaderboard/streaks').then(r => r.json()).then(d => setList(d.players || [])).catch(() => setList([]))
  const loadMine = () => fetch('/api/lux/account/daily', { credentials: 'include' }).then(r => (r.ok ? r.json() : { players: [] })).then(d => setMine(d.players || [])).catch(() => setMine([]))
  useEffect(() => { load() }, [])
  useEffect(() => { if (auth.loggedIn) loadMine() }, [auth.loggedIn])

  const toggle = async p => {
    await fetch('/api/lux/account/daily/leaderboard', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uuid: p.uuid, hidden: !p.leaderboardHidden }),
    }).catch(() => {})
    loadMine()
    load()
  }

  const medal = ['text-amber-300', 'text-gray-300', 'text-orange-400']
  return (
    <PageShell>
      <main className="mx-auto max-w-2xl px-6 pb-24 pt-32">
        <header className="mb-10 text-center">
          <p className="text-sm font-extrabold uppercase tracking-[0.3em] text-primary">Lux Client</p>
          <h1 className="mt-4 text-4xl font-extrabold tracking-tight text-white">Streak leaderboard</h1>
          <p className="mt-3 text-gray-400">Pick up your daily reward in the game every day (bottom right in the menu). The longest streaks right now:</p>
        </header>
        <div className="rounded-[2rem] border border-white/5 bg-surface/50 p-6">
          {list === null && <p className="text-center text-gray-500">Loading...</p>}
          {list && list.length === 0 && <p className="text-center text-gray-500">No streaks yet - be the first!</p>}
          <ol className="space-y-2">
            {(list || []).map(p => (
              <li key={p.uuid} className="lift flex items-center gap-4 rounded-2xl border border-white/5 bg-well px-4 py-3">
                <span className={`w-8 text-center text-lg font-extrabold ${medal[p.rank - 1] || 'text-gray-500'}`}>{p.rank <= 3 ? <Trophy className="mx-auto h-5 w-5" /> : p.rank}</span>
                <span className="flex-1 font-semibold text-white">{p.name}</span>
                <span className="flex items-center gap-1.5 font-extrabold text-orange-400"><Flame className="h-4 w-4" /> {p.streak}</span>
                <span className="w-24 text-right text-xs text-gray-500">best {p.best}</span>
              </li>
            ))}
          </ol>
        </div>
        {auth.loggedIn && mine && mine.length > 0 && (
          <div className="mt-6 rounded-[2rem] border border-white/5 bg-surface/50 p-6">
            <h2 className="font-bold text-white">Your accounts</h2>
            {mine.map(p => (
              <div key={p.uuid} className="mt-3 flex items-center justify-between gap-3 text-sm">
                <span className="text-gray-300">{p.name} · streak {p.streak} · best {p.best}</span>
                <label className="flex cursor-pointer items-center gap-2 text-gray-400">
                  <input type="checkbox" checked={!p.leaderboardHidden} onChange={() => toggle(p)} /> Show me in the leaderboard
                </label>
              </div>
            ))}
          </div>
        )}
      </main>
    </PageShell>
  )
}
