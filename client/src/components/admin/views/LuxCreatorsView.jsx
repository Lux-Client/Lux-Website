import { useEffect, useState } from 'react'
import { Award, Plus, RefreshCw, Star, Trash2 } from 'lucide-react'
import { Badge, Button, Cell, EmptyState, Field, Modal, Panel, Row, Switch, Table, TextArea, TextInput } from '../ui'
import { useDialog, useToast } from '../feedback'
import { ItemPicker } from './LuxCodesView'
import { call, fmt } from './luxAdminApi'

/* Partners and creator codes. A partner gets a creator code, the creator dashboard on the
   website, a different Lux icon colour and its partner cosmetics. */

const num = v => String(v).replace(/[^0-9]/g, '')

function CreatorEdit({ c, items, onDone, onCancel }) {
  const toast = useToast()
  const [f, setF] = useState({ code: c.code, commission: c.commission === null ? '' : String(c.commission), items: c.items || [], active: c.active })
  const save = async () => {
    try {
      await call(`/api/lux/admin/creators/${c.id}`, { method: 'PUT', body: { code: f.code, commission: f.commission === '' ? null : Number(f.commission), items: f.items, active: f.active } })
      toast.success('Saved', f.items.length ? `${f.code}: ${f.items.length} partner cosmetic(s), given to the partner for free` : f.code)
      onDone()
    } catch (e) { toast.error('Could not save', e.message) }
  }
  return (
    <div className="flex flex-col gap-4">
      <Field label="Creator code" hint="3-16 letters, numbers or _"><TextInput value={f.code} onChange={v => setF(p => ({ ...p, code: v.toUpperCase() }))} /></Field>
      <Field label="Commission % (empty = default)"><TextInput value={f.commission} onChange={v => setF(p => ({ ...p, commission: num(v) }))} /></Field>
      <Field label="Partner cosmetics" hint="Only this creator gets these cosmetics, for free, as soon as you save (if they are a partner). Everybody else can buy them in the shop. The 1st and 2nd cosmetic here are what milestones mean by '1st/2nd partner cosmetic'.">
        <ItemPicker items={items} value={f.items} onChange={v => setF(p => ({ ...p, items: v }))} />
      </Field>
      <Switch checked={f.active} onChange={v => setF(p => ({ ...p, active: v }))} label="Code active" />
      <div className="flex justify-end gap-2"><Button onClick={onCancel}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></div>
    </div>
  )
}

const LINKS = [
  ['twitch', 'Twitch', 'twitch.tv/name'], ['youtube', 'YouTube', 'youtube.com/@name'], ['tiktok', 'TikTok', 'tiktok.com/@name'],
  ['discord', 'Discord server', 'discord.gg/invite'], ['instagram', 'Instagram', 'instagram.com/name'], ['x', 'X', 'x.com/name'],
]

/** How this partner looks on the public page /partners. */
function PageEdit({ c, items, onDone, onCancel }) {
  const toast = useToast()
  const [f, setF] = useState({ show: true, bio: '', items: [], ...c.page, links: { ...(c.page?.links || {}) }, order: String(c.page?.order || 0) })
  const save = async () => {
    try {
      await call(`/api/lux/admin/creators/${c.id}`, { method: 'PUT', body: { page: { ...f, order: Number(f.order) || 0 } } })
      toast.success('Partners page saved', c.name)
      onDone()
    } catch (e) { toast.error('Could not save', e.message) }
  }
  return (
    <div className="flex flex-col gap-4">
      <Switch checked={f.show} onChange={v => setF(p => ({ ...p, show: v }))} label="Show on the partners page" />
      <Field label="Text" hint={`${f.bio.length} / 400`}><TextArea value={f.bio} onChange={v => setF(p => ({ ...p, bio: v.slice(0, 400) }))} rows={3} placeholder="Who is it and what do they play?" /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        {LINKS.map(([id, label, ph]) => (
          <Field key={id} label={label}><TextInput value={f.links[id] || ''} placeholder={ph} onChange={v => setF(p => ({ ...p, links: { ...p.links, [id]: v } }))} /></Field>
        ))}
      </div>
      <Field label="Cosmetics on the figure" hint="Empty = what the partner is wearing in the game right now.">
        <ItemPicker items={items.filter(i => i.item.startsWith('cosmetic:'))} value={f.items} onChange={v => setF(p => ({ ...p, items: v }))} />
      </Field>
      <Field label="Position" hint="Smaller numbers come first. Same number = the older partner first."><TextInput value={f.order} onChange={v => setF(p => ({ ...p, order: v.replace(/[^0-9-]/g, '').slice(0, 5) }))} /></Field>
      <div className="flex justify-end gap-2"><Button onClick={onCancel}>Cancel</Button><Button variant="primary" onClick={save}>Save</Button></div>
    </div>
  )
}

export default function LuxCreatorsView() {
  const toast = useToast()
  const dialog = useDialog()
  const [d, setD] = useState(null)
  const [s, setS] = useState(null)
  const [items, setItems] = useState([])
  const [player, setPlayer] = useState('')
  const [code, setCode] = useState('')
  const [edit, setEdit] = useState(null)
  const [page, setPage] = useState(null)

  const load = async () => {
    try {
      const r = await call('/api/lux/admin/creators')
      setD(r)
      setS(JSON.parse(JSON.stringify(r.settings)))
    } catch (e) { toast.error('Could not load creators', e.message) }
  }
  useEffect(() => {
    load()
    call('/api/lux/admin/prices').then(r => setItems(r.items || [])).catch(() => {})
  }, [])

  const addPartner = async () => {
    try {
      await call('/api/lux/admin/creators/partner', { method: 'PUT', body: { player, code: code || undefined, partner: true } })
      toast.success('Partner added', player)
      setPlayer(''); setCode('')
      load()
    } catch (e) { toast.error('Could not add the partner', e.message) }
  }
  const deleteCreator = async c => {
    if (!await dialog.confirm({
      title: `Delete ${c.name} as creator?`,
      message: `This deletes the creator for good: the code ${c.code}, its supporters, milestones and stats, and the partner status. Coins they already earned stay on their account. This cannot be undone.`,
      confirmLabel: 'Delete', tone: 'danger',
    })) return
    try {
      await call(`/api/lux/admin/creators/${c.id}`, { method: 'DELETE' })
      toast.success(`${c.name} deleted`)
      load()
    } catch (e) { toast.error('Could not delete', e.message) }
  }
  const saveSettings = async () => {
    try {
      await call('/api/lux/admin/creators-settings', {
        method: 'PUT',
        body: {
          days: Number(s.days), commission: Number(s.commission), monthlyCap: Number(s.monthlyCap), welcomeMinutes: Number(s.welcomeMinutes) || 120,
          milestones: s.milestones.map(m => ({ id: m.id, buyers: Number(m.buyers), count: Number(m.count), credits: Number(m.credits || 0), partnerItem: m.partnerItem === '' || m.partnerItem === null || m.partnerItem === undefined ? null : m.partnerItem === 'all' ? 'all' : Number(m.partnerItem), items: m.items || [] })),
        },
      })
      toast.success('Creator settings saved')
      load()
    } catch (e) { toast.error('Could not save', e.message) }
  }
  const setM = (i, k, v) => setS(p => ({ ...p, milestones: p.milestones.map((m, j) => (j === i ? { ...m, [k]: v } : m)) }))

  if (!d || !s) return <EmptyState icon={RefreshCw} title="Loading…" />

  return (
    <div className="flex flex-col gap-5">
      <Panel title="Add a partner" description="The player must have started the Lux Client once. The creator code is the Minecraft name unless you type one.">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Minecraft name"><TextInput value={player} onChange={setPlayer} placeholder="OP" /></Field>
          <Field label="Creator code (optional)"><TextInput value={code} onChange={v => setCode(v.toUpperCase())} /></Field>
          <Button variant="primary" icon={Plus} disabled={!player} onClick={addPartner}>Make partner</Button>
        </div>
      </Panel>

      <Panel title="Creators" description={<>The button "Page" changes how a partner looks on the public <a href="/partners" target="_blank" rel="noreferrer" className="text-primary hover:underline">partners page</a>.</>}
        actions={<Button icon={RefreshCw} onClick={load}>Reload</Button>}>
        {d.creators.length === 0 ? <EmptyState icon={Star} title="No creators yet" /> : (
          <Table columns={[{ label: 'Creator' }, { label: 'Code' }, { label: 'Supporters now' }, { label: 'Buyers' }, { label: 'Earned (month / all)' }, { label: 'Milestones' }, { label: 'Partner cosmetics' }, { label: '' }]}>
            {d.creators.map(c => (
              <Row key={c.id}>
                <Cell className="text-white">{c.name} {!c.active && <Badge>Off</Badge>}</Cell>
                <Cell><Badge tone="warning">{c.code}</Badge> <span className="text-[10px] text-white/30">{c.commission}%</span></Cell>
                <Cell>{fmt(c.supporters)}</Cell>
                <Cell>{fmt(c.buyers)}</Cell>
                <Cell>{fmt(c.earnedMonth)} / {fmt(c.earnedTotal)} ⛃</Cell>
                <Cell>{c.milestones.filter(m => m.reached).length} / {c.milestones.length}</Cell>
                <Cell>
                  {(c.items || []).length === 0 ? <span className="text-white/30">none</span> : (
                    <div className="flex flex-wrap gap-1">{c.items.map(id => <Badge key={id} tone="success">{(items.find(i => i.item === id) || {}).name || id}</Badge>)}</div>
                  )}
                </Cell>
                <Cell align="right">
                  <div className="flex justify-end gap-1">
                    <Button size="sm" onClick={() => setPage(c)}>{c.page?.show === false ? 'Page (hidden)' : 'Page'}</Button>
                    <Button size="sm" onClick={() => setEdit(c)}>Edit</Button>
                    <Button size="sm" variant="subtle" icon={Trash2} onClick={() => deleteCreator(c)}>Delete</Button>
                  </div>
                </Cell>
              </Row>
            ))}
          </Table>
        )}
      </Panel>

      <Panel title="Rules for all creators" actions={<Button variant="primary" onClick={saveSettings}>Save</Button>}
        description="A player's creator code runs out after the given days. Commission only on normal coins (not bound daily coins). Milestones count different players who bought with the code; reaching one creates redeem codes for the creator to give away.">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Code runs out after (days)"><TextInput value={String(s.days)} onChange={v => setS(p => ({ ...p, days: num(v) }))} /></Field>
          <Field label="Default commission %"><TextInput value={String(s.commission)} onChange={v => setS(p => ({ ...p, commission: num(v) }))} /></Field>
          <Field label="Max coins per creator per month"><TextInput value={String(s.monthlyCap)} onChange={v => setS(p => ({ ...p, monthlyCap: num(v) }))} /></Field>
          <Field label="Free cosmetic after (minutes played)" hint="Once per player, after their first creator code. The creator gets their share of its price."><TextInput value={String(s.welcomeMinutes ?? 120)} onChange={v => setS(p => ({ ...p, welcomeMinutes: num(v) }))} /></Field>
        </div>
        <div className="mt-4">
          <p className="mb-2 text-xs text-white/40">Each milestone creates redeem codes for the creator to give to viewers. A code can hold Lux Coins and cosmetics.</p>
          <div className="flex flex-col gap-3">
            {s.milestones.map((m, i) => (
              <div key={i} className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-3">
                <div className="grid gap-3 sm:grid-cols-4">
                  <Field label="Name (id)"><TextInput value={m.id} onChange={v => setM(i, 'id', v)} /></Field>
                  <Field label="Different buyers needed"><TextInput value={String(m.buyers)} onChange={v => setM(i, 'buyers', num(v))} /></Field>
                  <Field label="Number of codes"><TextInput value={String(m.count)} onChange={v => setM(i, 'count', num(v))} /></Field>
                  <Field label="Lux Coins per code"><TextInput value={String(m.credits || 0)} onChange={v => setM(i, 'credits', num(v))} /></Field>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <Field label="Creator's own partner cosmetic in each code" hint="Partner cosmetics are set per creator (Edit button above), e.g. OP's shield and trail.">
                    <select className="w-full rounded-lg border border-white/10 bg-black/30 px-2 py-1.5 text-sm text-white"
                      value={m.partnerItem === null || m.partnerItem === undefined ? '' : String(m.partnerItem)}
                      onChange={e => setM(i, 'partnerItem', e.target.value === '' ? null : e.target.value === 'all' ? 'all' : Number(e.target.value))}>
                      <option value="">None</option>
                      <option value="0">1st partner cosmetic (e.g. shield)</option>
                      <option value="1">2nd partner cosmetic (e.g. trail)</option>
                      <option value="2">3rd partner cosmetic (e.g. kill effect)</option>
                      <option value="3">4th partner cosmetic (e.g. hit effect)</option>
                      <option value="all">All partner cosmetics</option>
                    </select>
                  </Field>
                  <Field label="Same cosmetics for every creator (optional)">
                    <ItemPicker items={items} value={m.items || []} onChange={v => setM(i, 'items', v)} />
                  </Field>
                </div>
                <div className="mt-2 flex justify-end"><Button size="sm" variant="subtle" icon={Trash2} onClick={() => setS(p => ({ ...p, milestones: p.milestones.filter((_, j) => j !== i) }))}>Remove</Button></div>
              </div>
            ))}
          </div>
          <Button className="mt-3" icon={Award} onClick={() => setS(p => ({ ...p, milestones: [...p.milestones, { id: `m${Date.now() % 100000}`, buyers: 200, count: 20, credits: 500, partnerItem: null, items: [] }] }))}>Add milestone</Button>
        </div>
      </Panel>

      <Modal open={Boolean(page)} onClose={() => setPage(null)} title={page ? `Partners page: ${page.name}` : ''} width="max-w-xl">
        {page && <PageEdit c={page} items={items} onCancel={() => setPage(null)} onDone={() => { setPage(null); load() }} />}
      </Modal>
      <Modal open={Boolean(edit)} onClose={() => setEdit(null)} title={edit ? `Creator ${edit.name}` : ''} width="max-w-xl">
        {edit && <CreatorEdit c={edit} items={items} onCancel={() => setEdit(null)} onDone={() => { setEdit(null); load() }} />}
      </Modal>
    </div>
  )
}
