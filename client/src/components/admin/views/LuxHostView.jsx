import { useEffect, useState } from 'react'
import { Bar } from 'react-chartjs-2'
import { ArrowDown, ArrowUp, Globe, Power, RefreshCw, Users } from 'lucide-react'
import { Button, EmptyState, Panel, StatTile } from '../ui'
import { useDialog, useToast } from '../feedback'
import { call, fmtDate } from './luxAdminApi'

/* "Host World": friends join a player's singleplayer world through the relay on this server
   (<name>.host.pluginhub.de, port 25565). Shows the traffic right now, per hour/day and this month. */

export function bytes(n) {
  n = Number(n || 0)
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(i === 0 ? 0 : n < 10 ? 2 : 1)} ${u[i]}`
}

const rate = n => `${bytes(n)}/s`

function TrafficChart({ rows, label }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-white/30">No traffic yet.</p>
  const data = {
    labels: rows.map(r => label(r)),
    datasets: [
      { label: 'In (players → host)', data: rows.map(r => r.in / 1048576), backgroundColor: 'rgba(226,118,2,0.75)', stack: 's' },
      { label: 'Out (host → players)', data: rows.map(r => r.out / 1048576), backgroundColor: 'rgba(255,200,120,0.45)', stack: 's' },
    ],
  }
  const options = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { labels: { color: 'rgba(255,255,255,0.6)' } }, tooltip: { callbacks: { label: c => `${c.dataset.label}: ${c.raw.toFixed(1)} MB` } } },
    scales: {
      x: { stacked: true, ticks: { color: 'rgba(255,255,255,0.4)', maxRotation: 0, autoSkip: true }, grid: { display: false } },
      y: { stacked: true, ticks: { color: 'rgba(255,255,255,0.4)', callback: v => `${v} MB` }, grid: { color: 'rgba(255,255,255,0.05)' } },
    },
  }
  return <div className="h-56"><Bar data={data} options={options} /></div>
}

export default function LuxHostView() {
  const toast = useToast()
  const dialog = useDialog()
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)

  const load = () => call('/api/lux/admin/host').then(d => { setData(d); setError(null) }).catch(e => setError(e.message))

  useEffect(() => {
    load()
    const t = setInterval(load, 5000)
    return () => clearInterval(t)
  }, [])

  const close = async (w) => {
    const ok = await dialog.confirm({ title: `Close ${w.name}'s world?`, message: `Everybody on ${w.address} is disconnected. The host can start hosting again.`, confirmLabel: 'Close world', tone: 'danger' })
    if (!ok) return
    try {
      await call(`/api/lux/admin/host/${encodeURIComponent(w.name)}/close`, { method: 'POST' })
      toast.success('World closed')
      load()
    } catch (e) {
      toast.error('Could not close the world', e.message)
    }
  }

  if (error) return <EmptyState icon={Globe} title="Host World" message={error} action={<Button icon={RefreshCw} onClick={load}>Retry</Button>} />
  if (!data) return <p className="text-sm text-white/40">Loading …</p>

  const players = data.worlds.reduce((a, w) => a + w.players, 0)
  const today = data.days.length ? data.days[data.days.length - 1] : { in: 0, out: 0 }
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <StatTile icon={ArrowDown} label="In right now" value={rate(data.rate.in)} live />
        <StatTile icon={ArrowUp} label="Out right now" value={rate(data.rate.out)} live />
        <StatTile icon={Globe} label="Open worlds" value={data.worlds.length} />
        <StatTile icon={Users} label="Players joined" value={players} />
        <StatTile icon={ArrowUp} label="This month" value={bytes(data.month.in + data.month.out)} hint={`today ${bytes(today.in + today.out)}`} />
      </div>

      <Panel title="Open worlds" description={`Addresses: <name>.${data.domain} (port 25565). A world only runs while its host plays.`}>
        {data.worlds.length === 0 ? (
          <p className="py-4 text-center text-sm text-white/30">Nobody is hosting right now.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-white/40">
              <tr><th className="py-2">Host</th><th>Address</th><th>Players</th><th>Traffic</th><th>Since</th><th>Mod</th><th /></tr>
            </thead>
            <tbody>
              {data.worlds.map(w => (
                <tr key={w.name} className="border-t border-white/[0.06]">
                  <td className="py-2 font-semibold text-white">{w.name}</td>
                  <td className="font-mono text-xs text-white/60">{w.address}</td>
                  <td>{w.players}</td>
                  <td className="text-white/70">{bytes(w.bytesIn + w.bytesOut)}</td>
                  <td className="text-white/50">{fmtDate(w.since)}</td>
                  <td className="text-white/40" title={w.via}>{w.version}</td>
                  <td className="text-right"><Button size="sm" variant="danger" icon={Power} onClick={() => close(w)}>Close</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>

      <Panel title="Recent events" description="Worlds opened and closed, refused hosts and failed connections since the last server start.">
        {(data.events || []).length === 0 ? (
          <p className="py-4 text-center text-sm text-white/30">Nothing has happened yet.</p>
        ) : (
          <ul className="max-h-64 overflow-y-auto text-sm">
            {data.events.map((e, i) => (
              <li key={i} className="flex gap-3 border-t border-white/[0.06] py-1.5 first:border-t-0">
                <span className="shrink-0 text-white/40">{fmtDate(e.at)}</span>
                <span className="text-white/70">{e.text}{e.times > 1 ? ` (${e.times}x)` : ''}</span>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel title="Last 48 hours" description="Traffic per hour (MB). Peak players per hour in the tooltip of the table below.">
        <TrafficChart rows={data.hours} label={r => new Date(r.hour).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' })} />
      </Panel>

      <Panel title="Last 31 days" description="Traffic per day (MB) - show this to your hoster.">
        <TrafficChart rows={data.days} label={r => r.day.slice(5)} />
        <table className="mt-4 w-full text-sm">
          <thead className="text-left text-xs text-white/40"><tr><th className="py-1">Day</th><th>In</th><th>Out</th><th>Total</th><th>Peak players</th></tr></thead>
          <tbody>
            {[...data.days].reverse().map(d => (
              <tr key={d.day} className="border-t border-white/[0.06] text-white/70">
                <td className="py-1">{d.day}</td><td>{bytes(d.in)}</td><td>{bytes(d.out)}</td><td className="text-white">{bytes(d.in + d.out)}</td><td>{d.players}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
    </div>
  )
}
