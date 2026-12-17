import { useEffect, useState } from 'react'
import { Ban, Check, Flag, Image as ImageIcon, Mic, RefreshCw, RotateCcw, X } from 'lucide-react'
import { Badge, Button, EmptyState, Panel, SegmentedControl } from '../ui'
import { useDialog, useToast } from '../feedback'

/* Reports from the Lux friends chat (mod and launcher). Each report keeps a copy of the
   last 30 messages between both players, so it still makes sense if messages get deleted. */

async function call(url, options = {}) {
  const res = await fetch(url, {
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`)
  return data
}

const REASONS = {
  spam: 'Spam',
  harassment: 'Harassment',
  inappropriate: 'Inappropriate content',
  scam: 'Scam',
  other: 'Other',
}

const when = ms => (ms ? new Date(ms).toLocaleString() : '')

function Snapshot({ report }) {
  const [open, setOpen] = useState(false)
  const msgs = report.messages || []
  if (!msgs.length) return <p className="text-xs text-white/30">No messages between them.</p>
  const shown = open ? msgs : msgs.slice(-6)
  const nameOf = uuid => (uuid === report.reported.uuid ? report.reported.name : uuid === report.reporter.uuid ? report.reporter.name : '?')
  return (
    <div className="space-y-1 rounded-lg border border-white/[0.06] bg-black/30 p-3">
      {!open && msgs.length > shown.length && (
        <button type="button" className="mb-1 text-[11px] text-white/40 hover:text-white/80" onClick={() => setOpen(true)}>
          Show all {msgs.length} messages
        </button>
      )}
      {shown.map(m => {
        const bad = m.from === report.reported.uuid
        return (
          <div key={m.id} className="flex gap-2 text-xs leading-relaxed">
            <span className="shrink-0 tabular-nums text-white/25">{new Date(m.at).toLocaleString([], { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
            <span className={`shrink-0 font-semibold ${bad ? 'text-red-300' : 'text-white/60'}`}>{nameOf(m.from)}</span>
            <span className="min-w-0 break-words text-white/80">
              {m.voice && <span className="mr-1 inline-flex items-center gap-1 text-white/40"><Mic className="h-3 w-3" />voice message</span>}
              {m.images && m.images.length > 0 && (
                <span className="mr-1 inline-flex flex-wrap gap-1 align-middle">
                  {m.images.map(id => (
                    <a key={id} href={`/api/lux/admin/friend-reports/${report.id}/image/${id}`} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded bg-white/[0.06] px-1.5 py-0.5 text-white/50 hover:text-white">
                      <ImageIcon className="h-3 w-3" />picture
                    </a>
                  ))}
                </span>
              )}
              {m.text}
              {m.edited > 0 && <span className="ml-1 text-white/30">(edited)</span>}
            </span>
          </div>
        )
      })}
    </div>
  )
}

export default function LuxReportsView({ onCount }) {
  const toast = useToast()
  const dialog = useDialog()
  const [status, setStatus] = useState('open')
  const [data, setData] = useState({ open: 0, reports: [] })
  const [loading, setLoading] = useState(false)

  const load = async (s = status) => {
    setLoading(true)
    try {
      const d = await call(`/api/lux/admin/friend-reports?status=${s}`)
      setData(d)
      onCount?.(d.open)
    } catch (e) {
      toast.error('Could not load reports', e.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load(status) }, [status])

  const setReport = async (r, next) => {
    let note = ''
    if (next !== 'open') {
      const values = await dialog.prompt({
        title: next === 'resolved' ? 'Mark as handled?' : 'Dismiss report?',
        description: next === 'resolved' ? 'For example after a warning or a ban.' : 'Nothing against the rules happened.',
        fields: [{ name: 'note', label: 'Note (only for admins)', placeholder: next === 'resolved' ? 'Warned / banned' : 'No violation' }],
        confirmLabel: next === 'resolved' ? 'Handled' : 'Dismiss',
      })
      if (!values) return
      note = values.note || ''
    }
    try {
      await call(`/api/lux/admin/friend-reports/${r.id}`, { method: 'POST', body: { status: next, note } })
      toast.success(next === 'open' ? 'Report reopened' : next === 'resolved' ? 'Report handled' : 'Report dismissed')
      load()
    } catch (e) {
      toast.error('Action failed', e.message)
    }
  }

  const ban = async r => {
    const values = await dialog.prompt({
      title: `Ban ${r.reported.name} from friends & chat?`,
      description: 'They can no longer add friends, write messages or send invites. Friends see them as offline.',
      fields: [{ name: 'reason', label: 'Reason (shown to the player)', placeholder: REASONS[r.reason] || 'Spam' }],
      confirmLabel: 'Ban',
      tone: 'danger',
    })
    if (!values) return
    try {
      await call(`/api/lux/admin/players/${r.reported.uuid}/social-ban`, { method: 'POST', body: { reason: values.reason || REASONS[r.reason] } })
      await call(`/api/lux/admin/friend-reports/${r.id}`, { method: 'POST', body: { status: 'resolved', note: `Banned: ${values.reason || REASONS[r.reason]}` } })
      toast.success(`${r.reported.name} banned from friends & chat`)
      load()
    } catch (e) {
      toast.error('Action failed', e.message)
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-3">
        <div className="flex-1">
          <SegmentedControl
            value={status}
            onChange={setStatus}
            items={[
              { id: 'open', label: 'Open', count: data.open },
              { id: 'resolved', label: 'Handled' },
              { id: 'dismissed', label: 'Dismissed' },
              { id: 'all', label: 'All' },
            ]}
          />
        </div>
        <Button icon={RefreshCw} onClick={() => load()} disabled={loading}>Refresh</Button>
      </div>

      {data.reports.length === 0 && (
        <EmptyState icon={Flag} title={status === 'open' ? 'No open reports' : 'Nothing here'}
          message="Players can report others from the friends chat in the Lux mod and the Lux Launcher." />
      )}

      {data.reports.map(r => (
        <Panel
          key={r.id}
          title={<span className="flex flex-wrap items-center gap-2">
            <span className="text-red-300">{r.reported.name || r.reported.uuid}</span>
            <span className="text-xs font-normal text-white/30">reported by</span>
            <span>{r.reporter.name || r.reporter.uuid}</span>
          </span>}
          description={when(r.at)}
          actions={<div className="flex flex-wrap items-center gap-2">
            <Badge tone="warning">{REASONS[r.reason] || r.reason}</Badge>
            {r.reported.reports > 1 && <Badge tone="danger">{r.reported.reports} reports total</Badge>}
            {r.reported.banned && <Badge tone="danger">Banned</Badge>}
            {r.status !== 'open' && <Badge tone={r.status === 'resolved' ? 'success' : 'neutral'}>{r.status === 'resolved' ? 'Handled' : 'Dismissed'}</Badge>}
          </div>}
        >
          <div className="space-y-3">
            {r.details && <p className="whitespace-pre-wrap text-sm text-white/80">“{r.details}”</p>}
            <Snapshot report={r} />
            {r.status !== 'open' && (r.note || r.handledBy) && (
              <p className="text-xs text-white/40">{r.handledBy ? `${r.handledBy}, ${when(r.handledAt)}` : ''}{r.note ? ` – ${r.note}` : ''}</p>
            )}
            <div className="flex flex-wrap gap-2">
              {r.status === 'open' ? (
                <>
                  {!r.reported.banned && <Button size="sm" variant="danger" icon={Ban} onClick={() => ban(r)}>Ban from friends & chat</Button>}
                  <Button size="sm" icon={Check} onClick={() => setReport(r, 'resolved')}>Handled</Button>
                  <Button size="sm" icon={X} onClick={() => setReport(r, 'dismissed')}>Dismiss</Button>
                </>
              ) : (
                <Button size="sm" icon={RotateCcw} onClick={() => setReport(r, 'open')}>Reopen</Button>
              )}
            </div>
          </div>
        </Panel>
      ))}
    </div>
  )
}
