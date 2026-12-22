import { useEffect, useState } from 'react'
import { Bell, Send, Trash2 } from 'lucide-react'
import { Badge, Button, Field, Panel, Switch, TextInput } from '../ui'
import { useDialog, useToast } from '../feedback'
import { call, fmtDate } from './luxAdminApi'

/* Discord messages with a ping when something new has to be moderated (server: modNotify.js).
   The webhook address is a secret, so the server only returns a shortened form of it. */

const API = '/api/admin/webhook'

export default function ModWebhookView() {
  const toast = useToast()
  const dialog = useDialog()
  const [data, setData] = useState(null)
  const [error, setError] = useState(null)
  const [url, setUrl] = useState('')
  const [userId, setUserId] = useState('')
  const [busy, setBusy] = useState(false)

  const show = d => { setData(d); setUserId(d.userId || ''); setUrl('') }

  useEffect(() => {
    call(API).then(show).catch(e => setError(e.message))
  }, [])

  const run = async (fn, done) => {
    setBusy(true)
    try {
      show(await fn())
      if (done) toast.success(done)
    } catch (e) {
      toast.error(e.message)
    } finally {
      setBusy(false)
    }
  }

  const save = () => run(() => call(API, { method: 'PUT', body: { userId, ...(url.trim() ? { url } : {}) } }), 'Saved')
  const patch = body => run(() => call(API, { method: 'PUT', body }))
  const test = () => run(() => call(`${API}/test`, { method: 'POST' }), 'Test message sent - check your Discord channel')
  const remove = async () => {
    const ok = await dialog.confirm({ title: 'Remove the webhook?', message: 'No more messages are sent to Discord until a new webhook is saved.', confirmLabel: 'Remove', tone: 'danger' })
    if (ok) run(() => call(API, { method: 'PUT', body: { url: '' } }), 'Webhook removed')
  }

  if (error) return <Panel><p className="text-sm text-red-400">{error}</p></Panel>
  if (!data) return <Panel><p className="text-sm text-white/30">Loading…</p></Panel>

  return (
    <div className="flex flex-col gap-5">
      <Panel
        title="Discord webhook"
        description="Where the messages go and who is pinged. Things that arrive within a few seconds become one message."
        actions={
          <>
            <Badge tone={data.configured && data.enabled ? 'success' : 'neutral'}>{!data.configured ? 'Not set up' : data.enabled ? 'Active' : 'Paused'}</Badge>
            <Button icon={Send} onClick={test} disabled={busy || !data.configured}>Send test</Button>
            {data.configured && <Button icon={Trash2} variant="danger" onClick={remove} disabled={busy}>Remove</Button>}
          </>
        }
        footer={
          <p className="text-xs text-white/40">
            Last message: {fmtDate(data.lastSentAt)}
            {data.lastError && <span className="text-red-400"> · {data.lastError}</span>}
          </p>
        }
      >
        <form className="flex flex-col gap-4" onSubmit={e => { e.preventDefault(); save() }}>
          <Field label="Webhook address" hint="Discord: channel settings > Integrations > Webhooks > New Webhook > Copy Webhook URL. Keep it secret: everybody who has it can write in the channel.">
            <TextInput value={url} onChange={setUrl} type="password" autoComplete="off" spellCheck={false} placeholder={data.urlHint ? `Saved: ${data.urlHint}` : 'https://discord.com/api/webhooks/...'} />
          </Field>
          <Field label="Your Discord user ID (for the ping)" hint="A ping needs the number, not the name. Discord: Settings > Advanced > Developer Mode on, then right-click your name > Copy User ID. Empty = no ping.">
            <TextInput value={userId} onChange={setUserId} inputMode="numeric" placeholder="e.g. 123456789012345678" />
          </Field>
          <div>
            <Button type="submit" variant="primary" disabled={busy || (!url.trim() && userId.trim() === (data.userId || ''))}>Save</Button>
          </div>
        </form>
      </Panel>

      <Panel title="What you want to hear about" description="Changes are saved right away.">
        <div className="flex flex-col gap-2">
          <Switch checked={data.enabled} onChange={v => patch({ enabled: v })} label="Discord messages" description="Main switch for all messages below." />
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {data.events.map(e => (
              <Switch key={e.id} checked={e.on} onChange={v => patch({ events: { [e.id]: v } })} label={e.label} />
            ))}
          </div>
        </div>
      </Panel>

      <p className="flex items-center gap-2 text-xs text-white/30">
        <Bell className="h-3.5 w-3.5" /> Chat messages are never sent to Discord, only who was reported and why.
      </p>
    </div>
  )
}
