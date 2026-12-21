import { useEffect, useMemo, useState } from 'react'
import { CalendarClock, Package, Plus, RefreshCw, Shuffle, Sparkles, Trash2 } from 'lucide-react'
import { Badge, Button, Cell, EmptyState, Field, Modal, Panel, Row, Switch, Table, TextInput } from '../ui'
import { useDialog, useToast } from '../feedback'
import { ItemPicker } from './LuxCodesView'
import { call, countdown, fmt, fmtDate, fromLocalInput, toLocalInput } from './luxAdminApi'

/* Daily shop: rotation (changes at midnight German time), limited items with a time window,
   and bundles. Every change reaches every open shop in the game within seconds. */

const EMPTY_BUNDLE = { name: '', items: [], discount: '20', startsAt: '', endsAt: '', limited: false, active: true }

function BundleForm({ items, initial, onDone, onCancel }) {
  const toast = useToast()
  const [f, setF] = useState(() => initial ? {
    name: initial.name, items: initial.items.map(i => i.item), discount: String(initial.discount),
    startsAt: toLocalInput(initial.startsAt), endsAt: toLocalInput(initial.until), limited: initial.limited, active: initial.active,
  } : EMPTY_BUNDLE)
  const set = (k, v) => setF(p => ({ ...p, [k]: v }))
  const value = useMemo(() => {
    const by = Object.fromEntries(items.map(i => [i.item, i]))
    return f.items.reduce((s, i) => s + (by[i]?.price ?? by[i]?.value ?? 0), 0)
  }, [f.items, items])
  const price = Math.round(value * (100 - (Number(f.discount) || 0)) / 100)

  const submit = async e => {
    e.preventDefault()
    const body = {
      name: f.name, items: f.items, discount: Number(f.discount) || 0,
      startsAt: fromLocalInput(f.startsAt), endsAt: fromLocalInput(f.endsAt), limited: f.limited, active: f.active,
    }
    try {
      const r = initial
        ? await call(`/api/lux/admin/store/bundles/${initial.id}`, { method: 'PUT', body })
        : await call('/api/lux/admin/store/bundles', { method: 'POST', body })
      toast.success('Bundle saved', f.name)
      onDone(r)
    } catch (err) {
      toast.error('Could not save the bundle', err.message)
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Name"><TextInput value={f.name} onChange={v => set('name', v)} placeholder="2026 Limited Bundle" required /></Field>
      <Field label="Items" hint="Exclusive items (not for sale alone) can only be bought in the bundle.">
        <ItemPicker items={items} value={f.items} onChange={v => set('items', v)} />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Discount %"><TextInput value={f.discount} onChange={v => set('discount', v.replace(/[^0-9]/g, ''))} /></Field>
        <Field label="Price"><div className="py-2 text-sm text-white"><s className="text-white/30">{fmt(value)}</s> {fmt(price)} ⛃</div></Field>
        <Field label="From"><TextInput type="datetime-local" value={f.startsAt} onChange={v => set('startsAt', v)} /></Field>
        <Field label="Until"><TextInput type="datetime-local" value={f.endsAt} onChange={v => set('endsAt', v)} /></Field>
      </div>
      <Switch checked={f.limited} onChange={v => set('limited', v)} label="Limited" description="Shown at the top of the shop start page with a countdown." />
      <Switch checked={f.active} onChange={v => set('active', v)} label="Active" />
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!f.name || f.items.length < 2}>Save</Button>
      </div>
    </form>
  )
}

function WindowForm({ items, onDone, onCancel }) {
  const toast = useToast()
  const [f, setF] = useState({ items: [], startsAt: '', endsAt: '', limited: true, label: 'Limited Edition' })
  const set = (k, v) => setF(p => ({ ...p, [k]: v }))
  const submit = async e => {
    e.preventDefault()
    try {
      let r = null
      for (const item of f.items) {
        r = await call('/api/lux/admin/store/windows', {
          method: 'PUT', body: { item, startsAt: fromLocalInput(f.startsAt), endsAt: fromLocalInput(f.endsAt), limited: f.limited, label: f.label },
        })
      }
      toast.success('Saved')
      onDone(r)
    } catch (err) {
      toast.error('Could not save', err.message)
    }
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Field label="Items"><ItemPicker items={items} value={f.items} onChange={v => set('items', v)} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="In the shop from" hint="Empty = now"><TextInput type="datetime-local" value={f.startsAt} onChange={v => set('startsAt', v)} /></Field>
        <Field label="Leaves the shop" hint="Empty = stays"><TextInput type="datetime-local" value={f.endsAt} onChange={v => set('endsAt', v)} /></Field>
      </div>
      <Field label="Label"><TextInput value={f.label} onChange={v => set('label', v)} /></Field>
      <Switch checked={f.limited} onChange={v => set('limited', v)} label="Limited" description="Top of the start page, badge and countdown." />
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!f.items.length}>Save</Button>
      </div>
    </form>
  )
}

export default function LuxStoreView() {
  const toast = useToast()
  const dialog = useDialog()
  const [d, setD] = useState(null)
  const [items, setItems] = useState([])
  const [bundle, setBundle] = useState(null)
  const [windowOpen, setWindowOpen] = useState(false)
  const [poolAdd, setPoolAdd] = useState([])
  const [rot, setRot] = useState([])
  const [settings, setSettings] = useState({ size: '8', discount: '20' })
  const [, tick] = useState(0)

  const load = async () => {
    try {
      const r = await call('/api/lux/admin/store')
      setD(r)
      setRot(r.rotation?.items || [])
      setSettings({ size: String(r.settings.size), discount: String(r.settings.discount) })
    } catch (e) {
      toast.error('Could not load the shop', e.message)
    }
  }
  useEffect(() => {
    load()
    call('/api/lux/admin/prices').then(r => setItems(r.items || [])).catch(() => {})
    const t = setInterval(() => tick(x => x + 1), 30000)
    return () => clearInterval(t)
  }, [])

  const apply = r => { if (r) setD(p => ({ ...p, ...r })) }

  const saveSettings = async () => {
    try {
      await call('/api/lux/admin/store/settings', { method: 'PUT', body: { size: Number(settings.size) || 0, discount: Number(settings.discount) || 0 } })
      toast.success('Rotation settings saved', 'Today\'s automatic pick was rolled again.')
      load()
    } catch (e) { toast.error('Could not save', e.message) }
  }
  const setPool = async (list, inPool) => {
    try {
      apply(await call('/api/lux/admin/store/pool', { method: 'PUT', body: { items: list, inPool } }))
      setPoolAdd([])
      load()
    } catch (e) { toast.error('Could not change the pool', e.message) }
  }
  const saveRotation = async () => {
    try {
      apply(await call('/api/lux/admin/store/rotation', { method: 'PUT', body: { day: d.today, items: rot, size: Number(settings.size) || 0, discount: Number(settings.discount) || 0 } }))
      toast.success('Today\'s shop saved')
    } catch (e) { toast.error('Could not save', e.message) }
  }
  const removeWindow = async item => {
    if (!await dialog.confirm({ title: 'Remove the time window?', message: 'The item is then normally for sale again (or not at all if it is exclusive).', confirmLabel: 'Remove' })) return
    try {
      await call(`/api/lux/admin/store/windows/${encodeURIComponent(item)}`, { method: 'DELETE' })
      load()
    } catch (e) { toast.error('Could not remove', e.message) }
  }
  const removeBundle = async b => {
    if (!await dialog.confirm({ title: `Delete ${b.name}?`, message: 'Players keep what they bought.', confirmLabel: 'Delete', tone: 'danger' })) return
    try {
      apply(await call(`/api/lux/admin/store/bundles/${b.id}`, { method: 'DELETE' }))
    } catch (e) { toast.error('Could not delete', e.message) }
  }

  if (!d) return <EmptyState icon={RefreshCw} title="Loading…" />
  const now = Date.now()

  return (
    <div className="flex flex-col gap-5">
      <Panel
        title={`Today's shop (${d.today})`}
        description={`Changes at midnight German time - in ${countdown(d.nextReset - now)}. Open shops in the game refresh by themselves.`}
        actions={<Button icon={RefreshCw} onClick={load}>Reload</Button>}
      >
        <div className="grid gap-4 md:grid-cols-[1fr_auto]">
          <Field label="Items today" hint={d.rotation?.manual ? 'Set by hand.' : 'Picked automatically. Change it to set today by hand.'}>
            <ItemPicker items={items.filter(i => i.price !== null)} value={rot} onChange={setRot} />
          </Field>
          <div className="flex flex-col gap-3">
            <Field label="Items per day"><TextInput value={settings.size} onChange={v => setSettings(s => ({ ...s, size: v.replace(/[^0-9]/g, '') }))} /></Field>
            <Field label="Daily discount %"><TextInput value={settings.discount} onChange={v => setSettings(s => ({ ...s, discount: v.replace(/[^0-9]/g, '') }))} /></Field>
            <Button icon={Shuffle} onClick={saveSettings}>Save + roll again</Button>
            <Button variant="primary" onClick={saveRotation}>Save today</Button>
          </div>
        </div>
      </Panel>

      <Panel
        title="Rotation pool"
        description="Items in the pool can ONLY be bought on days when they are in the daily shop. Empty pool = every paid cosmetic/emote can be picked for the discount, and nothing is locked."
      >
        <div className="flex flex-wrap gap-1.5">
          {(d.pool || []).length === 0 && <span className="text-xs text-white/30">Pool is empty.</span>}
          {(d.pool || []).map(p => (
            <Badge key={p.item} tone="info">{p.name} <button type="button" className="ml-1 text-white/40 hover:text-white" onClick={() => setPool([p.item], false)}>×</button></Badge>
          ))}
        </div>
        <div className="mt-3 flex flex-col gap-2">
          <ItemPicker items={items.filter(i => i.price !== null)} value={poolAdd} onChange={setPoolAdd} />
          {poolAdd.length > 0 && <Button icon={Plus} onClick={() => setPool(poolAdd, true)}>Add {poolAdd.length} to the pool</Button>}
        </div>
      </Panel>

      <Panel
        title="Limited items and time windows"
        description="An item with a window can only be bought in that time. Limited ones are shown at the top of the start page."
        actions={<Button icon={CalendarClock} onClick={() => setWindowOpen(true)}>Add window</Button>}
      >
        {(d.windows || []).length === 0 ? <EmptyState icon={Sparkles} title="No time windows" /> : (
          <Table columns={[{ label: 'Item' }, { label: 'From' }, { label: 'Until' }, { label: 'State' }, { label: '', align: 'right' }]}>
            {d.windows.map(w => {
              const live = (!w.startsAt || now >= w.startsAt) && (!w.endsAt || now < w.endsAt)
              return (
                <Row key={w.item}>
                  <Cell><span className="font-semibold text-white">{w.name}</span> {w.limited && <Badge tone="warning">{w.label || 'Limited'}</Badge>}</Cell>
                  <Cell>{fmtDate(w.startsAt)}</Cell>
                  <Cell>{fmtDate(w.endsAt)}</Cell>
                  <Cell>{live ? <Badge tone="success">In the shop{w.endsAt ? ` · ${countdown(w.endsAt - now)}` : ''}</Badge> : <Badge>{w.startsAt && now < w.startsAt ? 'Not yet' : 'Over'}</Badge>}</Cell>
                  <Cell align="right"><Button size="sm" variant="subtle" icon={Trash2} onClick={() => removeWindow(w.item)} /></Cell>
                </Row>
              )
            })}
          </Table>
        )}
      </Panel>

      <Panel
        title="Bundles"
        description="Price = items the player does not own yet, minus the discount. The game shows the old price crossed out and a preview of every item."
        actions={<Button icon={Package} onClick={() => setBundle({})}>New bundle</Button>}
      >
        {(d.bundles || []).length === 0 ? <EmptyState icon={Package} title="No bundles" /> : (
          <Table columns={[{ label: 'Bundle' }, { label: 'Items' }, { label: 'Price' }, { label: 'Time' }, { label: '', align: 'right' }]}>
            {d.bundles.map(b => (
              <Row key={b.id}>
                <Cell><span className="font-semibold text-white">{b.name}</span> {b.limited && <Badge tone="warning">Limited</Badge>} {!b.active && <Badge>Off</Badge>}</Cell>
                <Cell>{b.items.map(i => i.name).join(', ')}</Cell>
                <Cell><s className="text-white/30">{fmt(b.original)}</s> {fmt(b.price)} ⛃ (−{b.discount}%)</Cell>
                <Cell>{fmtDate(b.startsAt)} – {fmtDate(b.until)}</Cell>
                <Cell align="right">
                  <div className="flex justify-end gap-1">
                    <Button size="sm" onClick={() => setBundle(b)}>Edit</Button>
                    <Button size="sm" variant="subtle" icon={Trash2} onClick={() => removeBundle(b)} />
                  </div>
                </Cell>
              </Row>
            ))}
          </Table>
        )}
      </Panel>

      <Modal open={Boolean(bundle)} onClose={() => setBundle(null)} title={bundle?.id ? 'Edit bundle' : 'New bundle'} width="max-w-xl">
        {bundle && <BundleForm items={items} initial={bundle.id ? bundle : null} onCancel={() => setBundle(null)} onDone={r => { apply(r); setBundle(null) }} />}
      </Modal>
      <Modal open={windowOpen} onClose={() => setWindowOpen(false)} title="Time window" width="max-w-xl">
        {windowOpen && <WindowForm items={items} onCancel={() => setWindowOpen(false)} onDone={() => { setWindowOpen(false); load() }} />}
      </Modal>
    </div>
  )
}
