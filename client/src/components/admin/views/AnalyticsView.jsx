import { Bar, Doughnut, Line } from 'react-chartjs-2'
import { useMemo } from 'react'
import { BarChart2, CalendarDays, Gamepad2, RefreshCw, Repeat, TrendingUp, UserPlus, Users, Wifi } from 'lucide-react'
import { Button, EmptyState, Panel, StatTile } from '../ui'

/* Charts sit on a #0f0f0f surface, so the old #444/#555 axis colours were all
   but invisible. These options are tuned for the dark panel. */
const AXIS = 'rgba(255,255,255,0.38)'
const GRID = 'rgba(255,255,255,0.05)'

const TOOLTIP = {
  backgroundColor: '#161616',
  borderColor: 'rgba(255,255,255,0.1)',
  borderWidth: 1,
  padding: 10,
  titleColor: '#fff',
  bodyColor: 'rgba(255,255,255,0.7)',
  displayColors: false,
}

export const LINE_OPTS = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'index', intersect: false },
  plugins: {
    legend: { labels: { color: 'rgba(255,255,255,0.6)', boxWidth: 10, boxHeight: 10, padding: 16, usePointStyle: true } },
    tooltip: TOOLTIP,
  },
  scales: {
    x: { ticks: { color: AXIS, maxTicksLimit: 8, font: { size: 10 } }, grid: { display: false }, border: { color: GRID } },
    y: { ticks: { color: AXIS, precision: 0, font: { size: 10 } }, grid: { color: GRID }, border: { display: false }, beginAtZero: true },
  },
}

const STACK_OPTS = {
  ...LINE_OPTS,
  scales: { x: { ...LINE_OPTS.scales.x, stacked: true }, y: { ...LINE_OPTS.scales.y, stacked: true } },
}

export const DONUT_OPTS = {
  responsive: true,
  maintainAspectRatio: false,
  cutout: '68%',
  plugins: {
    legend: { position: 'bottom', labels: { color: 'rgba(255,255,255,0.6)', boxWidth: 9, boxHeight: 9, padding: 14, usePointStyle: true, font: { size: 11 } } },
    tooltip: TOOLTIP,
  },
}

const COLORS = ['#e27602', '#14b8a6', '#8b5cf6', '#3b82f6', '#f43f5e', '#84cc16', '#f59e0b', '#64748b']

/** Launcher and client of the same person are one; this says how the people split up. */
export function onlineHint(live) {
  const both = live.bothUsers ?? 0
  const launcherOnly = Math.max(0, (live.launcherUsers ?? 0) - both)
  return `${launcherOnly} launcher only · ${live.clientOnly ?? 0} client only · ${both} both`
}

/** { '2.3.49': 5 } -> newest version first, everything after the seventh as "Other". */
function versionRows(table) {
  const rows = Object.entries(table || {}).sort((a, b) => b[0].localeCompare(a[0], 'en', { numeric: true }))
  if (rows.length <= 8) return rows
  return [...rows.slice(0, 7), ['Other', rows.slice(7).reduce((sum, r) => sum + r[1], 0)]]
}

function VersionPanel({ title, description, table, empty }) {
  const rows = useMemo(() => versionRows(table), [table])
  const total = rows.reduce((sum, r) => sum + r[1], 0)
  const data = {
    labels: rows.map(([v, n]) => `${v} (${n})`),
    datasets: [{ data: rows.map(r => r[1]), backgroundColor: rows.map((_, i) => COLORS[i % COLORS.length]), borderColor: 'rgba(0,0,0,0.5)', borderWidth: 2 }],
  }
  return (
    <Panel title={title} description={description}>
      <div className="h-72">
        {total > 0
          ? <Doughnut data={data} options={DONUT_OPTS} />
          : <EmptyState className="h-full" icon={TrendingUp} title="No data yet" message={empty} />}
      </div>
    </Panel>
  )
}

export default function AnalyticsView({ liveStats, usage, uniqueMachines, todaysLaunches, activityChart, onResetStats }) {
  const u = usage || { days: [], week: 0, month: 0, newWeek: 0, returning: { of: 0, stayed: 0 } }
  const today = u.days[u.days.length - 1]
  const since = u.since ? new Date(u.since).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : null
  const label = day => new Date(`${day}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
  const daysChart = {
    labels: u.days.map(d => label(d.day)),
    datasets: [
      { label: 'Came back', data: u.days.map(d => Math.max(0, d.active - d.fresh)), backgroundColor: 'rgba(226,118,2,0.8)', borderRadius: 4, maxBarThickness: 36 },
      { label: 'New', data: u.days.map(d => d.fresh), backgroundColor: 'rgba(20,184,166,0.8)', borderRadius: 4, maxBarThickness: 36 },
    ],
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile icon={Wifi}         label="Active users"    value={liveStats.activeUsers || 0}  color="#10b981" hint={onlineHint(liveStats)} live />
        <StatTile icon={Gamepad2}     label="In game"         value={liveStats.playingUsers || 0} color="#3b82f6" hint={`${liveStats.clientUsers ?? 0} with Lux Client`} live />
        <StatTile icon={Users}        label="Today"           value={today?.active ?? 0} color="#e27602" hint={`${today?.played ?? 0} of them played`} />
        <StatTile icon={BarChart2}    label="Launches today"  value={todaysLaunches} color="#f59e0b" hint="Games started from the launcher" />
        <StatTile icon={CalendarDays} label="Last 7 days"     value={u.week}  color="#8b5cf6" hint={`${u.month} people in the last 30 days`} />
        <StatTile icon={UserPlus}     label="New this week"   value={u.newWeek} color="#14b8a6" hint="First time in the last 7 days" />
        <StatTile
          icon={Repeat} label="Stayed for a week" color="#f43f5e"
          value={u.returning.of ? `${Math.round(u.returning.stayed / u.returning.of * 100)}%` : '–'}
          hint={u.returning.of ? `${u.returning.stayed} of ${u.returning.of} new people still used Lux after 7 days` : 'Needs at least a week of data'}
        />
        <StatTile icon={TrendingUp}   label="Launcher installs" value={uniqueMachines.toLocaleString()} color="#64748b" hint="Different PCs, all time" />
      </div>

      <Panel title="People per day" description={`Everyone who opened the launcher or the client, counted once a day.${since ? ` Counted since ${since}.` : ''}`}>
        <div className="h-72">
          {u.days.some(d => d.active > 0)
            ? <Bar data={daysChart} options={STACK_OPTS} />
            : <EmptyState className="h-full" icon={TrendingUp} title="Counting has just started" message="The first day appears as soon as somebody opens Lux." />}
        </div>
      </Panel>

      <Panel title="Live activity" description="Sampled every time the server broadcasts an update — the last 20 samples.">
        <div className="h-72">
          {activityChart.labels.length > 1
            ? <Line data={activityChart} options={LINE_OPTS} />
            : <EmptyState className="h-full" icon={TrendingUp} title="Collecting samples" message="The graph fills in as realtime updates arrive." />}
        </div>
      </Panel>

      <div className="grid gap-5 lg:grid-cols-2 xl:grid-cols-3">
        <VersionPanel
          title="Launcher versions" description="One vote per person: the version they used last. Last 30 days."
          table={u.launcherVersions} empty="Fills up as launchers connect."
        />
        <VersionPanel
          title="Lux Client versions" description="One vote per person: the mod version they used last. Last 30 days."
          table={u.modVersions} empty="The mod does not report its own version yet."
        />
        <VersionPanel
          title="Minecraft versions" description="The version each person last played with Lux Client. Last 30 days."
          table={u.gameVersions} empty="Fills up as people play with Lux Client."
        />
      </div>

      <Panel
        title="Danger zone"
        description="Irreversible. Analytics history cannot be restored once cleared."
        className="border-red-500/20"
      >
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-bold text-white">Reset all analytics</p>
            <p className="mt-0.5 text-xs text-white/[0.38]">
              Wipes daily numbers, launch history, versions and machine identifiers.
            </p>
          </div>
          <Button size="lg" variant="danger" icon={RefreshCw} onClick={onResetStats}>Reset analytics</Button>
        </div>
      </Panel>
    </div>
  )
}
