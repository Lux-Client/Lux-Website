import { useEffect, useMemo, useState } from 'react'
import { Check, Coins, Copy, Download, Gift, Plus, RefreshCw, ShoppingBag, Ticket, Trash2, Users, X } from 'lucide-react'
import { Badge, Button, Cell, EmptyState, Field, Modal, Panel, Row, SearchField, SegmentedControl, Switch, Table, TextInput } from '../ui'
import { useDialog, useToast } from '../feedback'

/* Redeem codes: a code gives Lux Credits, shop items (also ones that are not for sale) and/or
   the whole shop. Limits: uses per Minecraft account, max. different accounts, start and end.
   Players type it in the mod (shop -> "Redeem code") or on the website (/redeem). */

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

const fmt = n => Number(n || 0).toLocaleString()
const fmtDate = ms => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—')
/** ms -> value for <input type="datetime-local"> (local time) */
const toLocalInput = ms => {
  if (!ms) return ''
  const d = new Date(ms)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
const fromLocalInput = v => (v ? new Date(v).getTime() : null)

function status(c, now) {
  if (!c.active) return { tone: 'neutral', label: 'Off' }
  if (c.startsAt && now < c.startsAt) return { tone: 'info', label: 'Not started' }
  if (c.expiresAt && now >= c.expiresAt) return { tone: 'danger', label: 'Expired' }
  if (c.maxPlayers !== null && c.players >= c.maxPlayers) return { tone: 'warning', label: 'Used up' }
  return { tone: 'success', label: 'Active' }
}

function copy(text, toast, what = 'Code') {
  navigator.clipboard?.writeText(text).then(() => toast.success(`${what} copied`)).catch(() => {})
}

const EMPTY = {
  mode: 'own', code: '', prefix: '', amount: '10', note: '', credits: '', items: [], freeShop: false,
  perPlayer: '1', maxPlayers: '', startsAt: '', expiresAt: '',
}

export function ItemPicker({ items, value, onChange }) {
  const [q, setQ] = useState('')
  const byId = useMemo(() => Object.fromEntries((items || []).map(i => [i.item, i])), [items])
  const shown = useMemo(() => (items || [])
    .filter(i => !value.includes(i.item))
    .filter(i => !q || `${i.name} ${i.item} ${i.category}`.toLowerCase().includes(q.toLowerCase()))
    .slice(0, 40), [items, value, q])
  const pick = id => {
    if (!value.includes(id)) onChange([...value, id])
    setQ('')
  }
  return (
    <div className="flex flex-col gap-2">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map(id => (
            <span key={id} className="inline-flex items-center gap-1.5 rounded-lg border border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-semibold text-white">
              {byId[id]?.name || id}
              {byId[id] && byId[id].price === null && <span className="text-[9px] uppercase text-primary">exclusive</span>}
              <button type="button" onClick={() => onChange(value.filter(v => v !== id))} className="text-white/40 hover:text-white"><X className="h-3 w-3" /></button>
            </span>
          ))}
        </div>
      )}
      <SearchField value={q} onChange={setQ} placeholder="Search items to add…" />
      {q && (
        <div className="max-h-48 overflow-y-auto rounded-xl border border-white/[0.06] bg-black/30">
          {shown.length === 0 && <p className="px-3 py-2 text-xs text-white/30">Nothing found.</p>}
          {shown.map(i => (
            <button
              key={i.item}
              type="button"
              // on touch devices the tap is taken on pointer down: when the keyboard closes the
              // modal moves, and the later click would land somewhere else (iPad Safari)
              onPointerDown={e => { e.preventDefault(); pick(i.item) }}
              onClick={() => pick(i.item)}
              className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-xs hover:bg-white/[0.05]"
            >
              <span><span className="font-semibold text-white">{i.name}</span> <span className="font-mono text-[10px] text-white/25">{i.item}</span></span>
              <span className="text-white/30">{i.category} · {i.price === null ? 'not for sale' : `${fmt(i.price)} ⛃`}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function CodeForm({ items, initial, onDone, onCancel }) {
  const toast = useToast()
  const editing = Boolean(initial?.id)
  const [f, setF] = useState(() => initial ? {
    ...EMPTY, mode: 'own', code: initial.code, note: initial.note, credits: initial.credits ? String(initial.credits) : '',
    items: initial.items, freeShop: initial.freeShop, perPlayer: String(initial.perPlayer),
    maxPlayers: initial.maxPlayers === null ? '' : String(initial.maxPlayers),
    startsAt: toLocalInput(initial.startsAt), expiresAt: toLocalInput(initial.expiresAt),
  } : EMPTY)
  const [busy, setBusy] = useState(false)
  const set = (k, v) => setF(p => ({ ...p, [k]: v }))
  const num = v => v.replace(/[^0-9]/g, '')

  const submit = async e => {
    e.preventDefault()
    setBusy(true)
    const body = {
      note: f.note, credits: f.credits === '' ? 0 : Number(f.credits), items: f.items, freeShop: f.freeShop,
      perPlayer: f.perPlayer === '' ? 1 : Number(f.perPlayer), maxPlayers: f.maxPlayers === '' ? null : Number(f.maxPlayers),
      startsAt: fromLocalInput(f.startsAt), expiresAt: fromLocalInput(f.expiresAt),
    }
    try {
      if (editing) {
        await call(`/api/lux/admin/codes/${initial.id}`, { method: 'PUT', body })
        toast.success('Code saved', initial.code)
        onDone(null)
      } else {
        if (f.mode === 'own') body.code = f.code
        else if (f.mode === 'random') { body.prefix = f.prefix }
        else { body.prefix = f.prefix; body.amount = Number(f.amount || 1) }
        const r = await call('/api/lux/admin/codes', { method: 'POST', body })
        toast.success(r.codes.length === 1 ? 'Code created' : `${r.codes.length} codes created`, r.codes.length === 1 ? r.codes[0].code : '')
        onDone(r.codes)
      }
    } catch (err) {
      toast.error('Could not save the code', err.message)
    } finally {
      setBusy(false)
    }
  }

  const gives = (Number(f.credits) || 0) > 0 || f.items.length > 0 || f.freeShop
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {!editing && (
        <SegmentedControl
          items={[{ id: 'own', label: 'Own code' }, { id: 'random', label: 'Random code' }, { id: 'bulk', label: 'Many single codes' }]}
          value={f.mode}
          onChange={v => setF(p => ({ ...p, mode: v, maxPlayers: v === 'bulk' && p.maxPlayers === '' ? '1' : p.maxPlayers }))}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        {editing ? (
          <Field label="Code"><TextInput value={f.code} disabled className="font-mono opacity-60" /></Field>
        ) : f.mode === 'own' ? (
          <Field label="Code" hint="3–32 letters, digits, - or _. Not case-sensitive.">
            <TextInput value={f.code} onChange={v => set('code', v.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))} placeholder="WINTER2026" className="font-mono" required />
          </Field>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Prefix" hint="optional, e.g. GIVEAWAY">
              <TextInput value={f.prefix} onChange={v => set('prefix', v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12))} className="font-mono" />
            </Field>
            {f.mode === 'bulk' && (
              <Field label="How many" hint="up to 500">
                <TextInput value={f.amount} onChange={v => set('amount', num(v).slice(0, 3))} inputMode="numeric" />
              </Field>
            )}
          </div>
        )}
        <Field label="Note (only for admins)">
          <TextInput value={f.note} onChange={v => set('note', v)} placeholder="e.g. YouTube giveaway December" maxLength={200} />
        </Field>
      </div>

      <div className="rounded-xl border border-white/[0.06] bg-white/[0.015] p-4">
        <p className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em] text-white/40"><Gift className="h-3.5 w-3.5" /> What the code gives</p>
        <div className="flex flex-col gap-4">
          <Field label="Lux Credits" hint="Added every time the code is redeemed.">
            <TextInput value={f.credits} onChange={v => set('credits', num(v).slice(0, 8))} inputMode="numeric" placeholder="0" />
          </Field>
          <Field label="Items" hint="Items the player already owns are skipped. Items that are not for sale work too (exclusive code cosmetics).">
            <ItemPicker items={items} value={f.items} onChange={v => set('items', v)} />
          </Field>
          <Switch checked={f.freeShop} onChange={v => set('freeShop', v)} label="Whole shop for free" description="Unlocks every cosmetic, emote and name style, like the playtime reward." />
        </div>
      </div>

      <div className="rounded-xl border border-white/[0.06] bg-white/[0.015] p-4">
        <p className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em] text-white/40"><Users className="h-3.5 w-3.5" /> Limits</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Uses per player" hint="How often one Minecraft account can redeem it.">
            <TextInput value={f.perPlayer} onChange={v => set('perPlayer', num(v).slice(0, 4))} inputMode="numeric" />
          </Field>
          <Field label="Max. players" hint={f.mode === 'bulk' && !editing ? 'Per code. Empty = no limit.' : 'Different accounts in total. Empty = no limit.'}>
            <TextInput value={f.maxPlayers} onChange={v => set('maxPlayers', num(v).slice(0, 9))} inputMode="numeric" placeholder="no limit" />
          </Field>
          <Field label="Starts" hint="Empty = right away.">
            <TextInput type="datetime-local" value={f.startsAt} onChange={v => set('startsAt', v)} />
          </Field>
          <Field label="Expires" hint="Empty = never.">
            <TextInput type="datetime-local" value={f.expiresAt} onChange={v => set('expiresAt', v)} />
          </Field>
        </div>
      </div>

      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" icon={Check} disabled={busy || !gives || (!editing && f.mode === 'own' && f.code.length < 3)}>
          {editing ? 'Save' : f.mode === 'bulk' ? `Create ${f.amount || 1} codes` : 'Create code'}
        </Button>
      </div>
    </form>
  )
}

function Rewards({ c, names }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {c.credits > 0 && <Badge tone="warning"><Coins className="h-3 w-3" />{fmt(c.credits)}</Badge>}
      {c.freeShop && <Badge tone="info"><ShoppingBag className="h-3 w-3" />Whole shop</Badge>}
      {c.items.slice(0, 3).map(i => <span key={i} className="rounded-md bg-white/[0.06] px-1.5 py-0.5 text-[11px] text-white/70">{names[i] || i}</span>)}
      {c.items.length > 3 && <span className="text-[11px] text-white/35">+{c.items.length - 3}</span>}
    </div>
  )
}

function UsesModal({ code, names, onClose }) {
  const [uses, setUses] = useState(null)
  useEffect(() => {
    if (!code) return
    setUses(null)
    call(`/api/lux/admin/codes/${code.id}/uses`).then(d => setUses(d.uses || [])).catch(() => setUses([]))
  }, [code])
  return (
    <Modal open={Boolean(code)} onClose={onClose} title={code ? `Who redeemed ${code.code}` : ''} width="max-w-2xl"
      description="Newest first. What a player got stays theirs, even if the code is deleted.">
      {uses === null ? <p className="text-sm text-white/40">Loading…</p> : uses.length === 0 ? (
        <p className="text-sm text-white/40">Nobody yet.</p>
      ) : (
        <div className="max-h-[60vh] overflow-y-auto">
          <Table columns={[{ label: 'Player' }, { label: 'Got' }, { label: 'Where' }, { label: 'When', align: 'right' }]}>
            {uses.map((u, i) => (
              <Row key={i}>
                <Cell><span className="font-semibold text-white">{u.name || u.uuid}</span></Cell>
                <Cell><Rewards c={u} names={names} /></Cell>
                <Cell>{u.source === 'web' ? 'Website' : 'Game'}</Cell>
                <Cell align="right" className="whitespace-nowrap text-xs">{fmtDate(u.at)}</Cell>
              </Row>
            ))}
          </Table>
        </div>
      )}
    </Modal>
  )
}

export default function LuxCodesView() {
  const toast = useToast()
  const dialog = useDialog()
  const [codes, setCodes] = useState(null)
  const [serverNow, setServerNow] = useState(Date.now())
  const [items, setItems] = useState([])
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState(null)
  const [created, setCreated] = useState(null)
  const [usesOf, setUsesOf] = useState(null)

  const load = async () => {
    try {
      const d = await call('/api/lux/admin/codes')
      setCodes(d.codes || [])
      setServerNow(d.now || Date.now())
    } catch (e) {
      toast.error('Could not load codes', e.message)
      setCodes([])
    }
  }
  useEffect(() => {
    load()
    call('/api/lux/admin/prices').then(d => setItems(d.items || [])).catch(() => {})
  }, [])

  const names = useMemo(() => Object.fromEntries(items.map(i => [i.item, i.name])), [items])

  const filtered = useMemo(() => (codes || [])
    .filter(c => filter === 'all' || (filter === 'active' ? status(c, serverNow).label === 'Active' : status(c, serverNow).label !== 'Active'))
    .filter(c => !query || `${c.code} ${c.note} ${c.items.map(i => names[i] || i).join(' ')}`.toLowerCase().includes(query.toLowerCase())),
  [codes, filter, query, names, serverNow])

  const counts = useMemo(() => {
    const all = codes || []
    const active = all.filter(c => status(c, serverNow).label === 'Active').length
    return { all: all.length, active, inactive: all.length - active }
  }, [codes, serverNow])

  const toggle = async c => {
    try {
      await call(`/api/lux/admin/codes/${c.id}`, { method: 'PUT', body: { active: !c.active } })
      load()
    } catch (e) {
      toast.error('Could not change the code', e.message)
    }
  }

  const remove = async c => {
    const ok = await dialog.confirm({
      title: `Delete ${c.code}?`,
      description: 'Nobody can redeem it anymore. Players keep what they already got.',
      confirmLabel: 'Delete', tone: 'danger',
    })
    if (!ok) return
    try {
      await call(`/api/lux/admin/codes/${c.id}`, { method: 'DELETE' })
      toast.success('Code deleted')
      load()
    } catch (e) {
      toast.error('Could not delete the code', e.message)
    }
  }

  const removeBatch = async batch => {
    const n = (codes || []).filter(c => c.batch === batch).length
    const ok = await dialog.confirm({ title: `Delete all ${n} codes of this batch?`, description: 'Players keep what they already got.', confirmLabel: 'Delete all', tone: 'danger' })
    if (!ok) return
    try {
      const r = await call(`/api/lux/admin/codes/batch/${batch}`, { method: 'DELETE' })
      toast.success(`${r.deleted} codes deleted`)
      load()
    } catch (e) {
      toast.error('Could not delete the codes', e.message)
    }
  }

  const download = list => {
    const blob = new Blob([list.map(c => c.code).join('\n') + '\n'], { type: 'text/plain' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `lux-codes-${new Date().toISOString().slice(0, 10)}.txt`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <>
      <Panel
        className="overflow-visible"
        title="Redeem codes"
        description="Players type a code in the Lux Client shop (“Redeem code”) or on the website at /redeem and get credits, items or the whole shop."
        actions={(
          <div className="flex items-center gap-2">
            <SearchField value={query} onChange={setQuery} placeholder="Search codes…" />
            <Button icon={RefreshCw} onClick={load}>Reload</Button>
            <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>New code</Button>
          </div>
        )}
      >
        {codes === null ? (
          <p className="text-sm text-white/40">Loading…</p>
        ) : codes.length === 0 ? (
          <EmptyState icon={Ticket} title="No codes yet" message="Create a code for a giveaway, an event or a stream."
            action={<Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>New code</Button>} />
        ) : (
          <div className="flex flex-col gap-4">
            <SegmentedControl
              items={[{ id: 'all', label: 'All', count: counts.all }, { id: 'active', label: 'Active', count: counts.active }, { id: 'inactive', label: 'Off / expired / used up', count: counts.inactive }]}
              value={filter}
              onChange={setFilter}
            />
            <Table columns={[{ label: 'Code' }, { label: 'Gives' }, { label: 'Used' }, { label: 'Valid' }, { label: '', align: 'right' }]}>
              {filtered.map(c => {
                const s = status(c, serverNow)
                return (
                  <Row key={c.id}>
                    <Cell>
                      <button type="button" onClick={() => copy(c.code, toast)} className="group/code flex items-center gap-1.5 font-mono font-bold text-white hover:text-primary" title="Copy">
                        {c.code}<Copy className="h-3 w-3 text-white/20 group-hover/code:text-primary" />
                      </button>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <Badge tone={s.tone}>{s.label}</Badge>
                        {c.batch && <button type="button" onClick={() => setQuery(c.batch)} className="text-[10px] text-white/30 hover:text-white" title="Show this batch">batch {c.batch.slice(0, 6)}</button>}
                        {c.note && <span className="text-[11px] text-white/35">{c.note}</span>}
                      </div>
                    </Cell>
                    <Cell><Rewards c={c} names={names} /></Cell>
                    <Cell className="whitespace-nowrap">
                      <button type="button" onClick={() => setUsesOf(c)} className="text-left hover:text-white" title="Who redeemed it?">
                        <span className="font-bold text-white">{fmt(c.players)}</span>
                        <span className="text-white/35"> / {c.maxPlayers === null ? '∞' : fmt(c.maxPlayers)} players</span>
                        <span className="block text-[11px] text-white/30">{fmt(c.uses)} uses · {c.perPlayer}× per player</span>
                      </button>
                    </Cell>
                    <Cell className="whitespace-nowrap text-xs">
                      {c.startsAt && <span className="block text-white/40">from {fmtDate(c.startsAt)}</span>}
                      <span className={c.expiresAt ? '' : 'text-white/30'}>{c.expiresAt ? `until ${fmtDate(c.expiresAt)}` : 'no end'}</span>
                    </Cell>
                    <Cell align="right">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button size="sm" variant={c.active ? 'ghost' : 'success'} onClick={() => toggle(c)}>{c.active ? 'Turn off' : 'Turn on'}</Button>
                        <Button size="sm" onClick={() => setEditing(c)}>Edit</Button>
                        <Button size="sm" variant="danger" icon={Trash2} onClick={() => remove(c)} title="Delete" />
                      </div>
                    </Cell>
                  </Row>
                )
              })}
            </Table>
            {query && filtered.length > 1 && filtered.every(c => c.batch && c.batch === filtered[0].batch) && (
              <div className="flex justify-end gap-2">
                <Button icon={Download} onClick={() => download(filtered)}>Download batch (.txt)</Button>
                <Button variant="danger" icon={Trash2} onClick={() => removeBatch(filtered[0].batch)}>Delete batch</Button>
              </div>
            )}
          </div>
        )}
      </Panel>

      <Modal open={creating || Boolean(editing)} onClose={() => { setCreating(false); setEditing(null) }}
        title={editing ? `Edit ${editing.code}` : 'New redeem code'} width="max-w-2xl">
        <div className="max-h-[75vh] overflow-y-auto pr-1">
          <CodeForm
            key={editing ? editing.id : 'new'}
            items={items}
            initial={editing}
            onCancel={() => { setCreating(false); setEditing(null) }}
            onDone={list => { setCreating(false); setEditing(null); if (list) setCreated(list); load() }}
          />
        </div>
      </Modal>

      <Modal open={Boolean(created)} onClose={() => setCreated(null)} title={created && created.length > 1 ? `${created.length} codes created` : 'Code created'}
        description="Share it with your players. They redeem it in the Lux Client shop or at /redeem on the website."
        footer={created && (
          <>
            {created.length > 1 && <Button icon={Download} onClick={() => download(created)}>Download .txt</Button>}
            <Button icon={Copy} onClick={() => copy(created.map(c => c.code).join('\n'), toast, created.length > 1 ? 'Codes' : 'Code')}>Copy</Button>
            <Button variant="primary" onClick={() => setCreated(null)}>Done</Button>
          </>
        )}>
        {created && (
          <div className="max-h-64 overflow-y-auto rounded-xl border border-white/[0.06] bg-black/30 p-3 font-mono text-sm font-bold text-white">
            {created.map(c => <div key={c.id}>{c.code}</div>)}
          </div>
        )}
      </Modal>

      <UsesModal code={usesOf} names={names} onClose={() => setUsesOf(null)} />
    </>
  )
}
