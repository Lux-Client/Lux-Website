import { useEffect, useState } from 'react'
import { CalendarHeart, Flame, Gift, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { Badge, Button, Cell, EmptyState, Field, Panel, Row, StatTile, Table, TextInput } from '../ui'
import { useDialog, useToast } from '../feedback'
import { ItemPicker } from './LuxCodesView'
import { call, fmt } from './luxAdminApi'

/* Daily rewards: once per German day in the game, streak with tiers, special days for everybody. */

const num = v => String(v).replace(/[^0-9]/g, '')

export default function LuxDailyView() {
  const toast = useToast()
  const dialog = useDialog()
  const [d, setD] = useState(null)
  const [s, setS] = useState(null)
  const [items, setItems] = useState([])
  const [sp, setSp] = useState({ from: '', to: '', coins: '', items: [], note: '' })

  const load = async () => {
    try {
      const r = await call('/api/lux/admin/daily')
      setD(r)
      setS(JSON.parse(JSON.stringify(r.settings)))
    } catch (e) { toast.error('Could not load daily rewards', e.message) }
  }
  useEffect(() => {
    load()
    call('/api/lux/admin/prices').then(r => setItems(r.items || [])).catch(() => {})
  }, [])

  const save = async () => {
    const body = {
      minPlayMinutes: Number(s.minPlayMinutes), bonusEvery: Number(s.bonusEvery), cosmeticChance: Number(s.cosmeticChance), graceEvery: Number(s.graceEvery),
      tiers: s.tiers.map(t => ({ from: Number(t.from), min: Number(t.min), max: Number(t.max), bonusCoins: Number(t.bonusCoins), cosmeticMax: Number(t.cosmeticMax) })),
    }
    try {
      await call('/api/lux/admin/daily/settings', { method: 'PUT', body })
      toast.success('Daily rewards saved', 'Already rolled days keep their reward; new days use the new numbers.')
      load()
    } catch (e) { toast.error('Could not save', e.message) }
  }
  const addSpecial = async () => {
    try {
      await call('/api/lux/admin/daily/special', { method: 'POST', body: { from: sp.from, to: sp.to || sp.from, coins: sp.coins === '' ? 0 : Number(sp.coins), items: sp.items, note: sp.note } })
      toast.success('Special reward saved')
      setSp({ from: '', to: '', coins: '', items: [], note: '' })
      load()
    } catch (e) { toast.error('Could not save', e.message) }
  }
  const removeSpecial = async day => {
    if (!await dialog.confirm({ title: `Remove the special reward of ${day}?`, confirmLabel: 'Remove' })) return
    try {
      await call(`/api/lux/admin/daily/special/${day}`, { method: 'DELETE' })
      load()
    } catch (e) { toast.error('Could not remove', e.message) }
  }
  const setTier = (i, k, v) => setS(p => ({ ...p, tiers: p.tiers.map((t, j) => (j === i ? { ...t, [k]: num(v) } : t)) }))

  if (!d || !s) return <EmptyState icon={RefreshCw} title="Loading…" />
  const today = d.claimsByDay.find(x => x.day === d.today)?.claims || 0
  const names = Object.fromEntries(items.map(i => [i.item, i.name]))

  return (
    <div className="flex flex-col gap-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile icon={CalendarHeart} label="Claimed today" value={fmt(today)} />
        <StatTile icon={Gift} label="Coins given (all time)" value={fmt(d.coinsGiven)} />
        <StatTile icon={Gift} label="Cosmetics given" value={fmt(d.itemsGiven)} />
        <StatTile icon={Flame} label="Longest running streak" value={fmt(d.leaderboard[0]?.streak || 0)} hint={d.leaderboard[0]?.name} />
      </div>

      <Panel title="Rules" description="Coins from daily rewards are bound: players can spend them on themselves, not on gifts. Creators get no commission on them." actions={<Button variant="primary" onClick={save}>Save</Button>}>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="Playtime needed (min)"><TextInput value={String(s.minPlayMinutes)} onChange={v => setS(p => ({ ...p, minPlayMinutes: num(v) }))} /></Field>
          <Field label="Bonus every N days"><TextInput value={String(s.bonusEvery)} onChange={v => setS(p => ({ ...p, bonusEvery: num(v) }))} /></Field>
          <Field label="Bonus = cosmetic chance %"><TextInput value={String(s.cosmeticChance)} onChange={v => setS(p => ({ ...p, cosmeticChance: num(v) }))} /></Field>
          <Field label="1 missed day forgiven every N days"><TextInput value={String(s.graceEvery)} onChange={v => setS(p => ({ ...p, graceEvery: num(v) }))} /></Field>
        </div>
        <div className="mt-4">
          <Table columns={[{ label: 'From streak day' }, { label: 'Coins min' }, { label: 'Coins max' }, { label: 'Bonus coins' }, { label: 'Bonus cosmetic up to' }, { label: '' }]}>
            {s.tiers.map((t, i) => (
              <Row key={i}>
                {['from', 'min', 'max', 'bonusCoins', 'cosmeticMax'].map(k => (
                  <Cell key={k}><TextInput value={String(t[k])} onChange={v => setTier(i, k, v)} /></Cell>
                ))}
                <Cell align="right">{s.tiers.length > 1 && <Button size="sm" variant="subtle" icon={Trash2} onClick={() => setS(p => ({ ...p, tiers: p.tiers.filter((_, j) => j !== i) }))} />}</Cell>
              </Row>
            ))}
          </Table>
          <Button className="mt-3" icon={Plus} onClick={() => setS(p => ({ ...p, tiers: [...p.tiers, { from: 60, min: 200, max: 300, bonusCoins: 1000, cosmeticMax: 3000 }] }))}>Add tier</Button>
        </div>
      </Panel>

      <Panel title="Special days" description="Everybody gets this reward on that day, whatever their streak (it still counts for the streak). Days are German time.">
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label="From"><TextInput type="date" value={sp.from} onChange={v => setSp(p => ({ ...p, from: v }))} /></Field>
          <Field label="To (optional)"><TextInput type="date" value={sp.to} onChange={v => setSp(p => ({ ...p, to: v }))} /></Field>
          <Field label="Coins"><TextInput value={sp.coins} onChange={v => setSp(p => ({ ...p, coins: num(v) }))} /></Field>
          <Field label="Note (shown in the game)"><TextInput value={sp.note} onChange={v => setSp(p => ({ ...p, note: v }))} placeholder="Frohe Weihnachten" /></Field>
        </div>
        <div className="mt-3"><ItemPicker items={items} value={sp.items} onChange={v => setSp(p => ({ ...p, items: v }))} /></div>
        <Button className="mt-3" variant="primary" icon={Plus} disabled={!sp.from || (!sp.coins && !sp.items.length)} onClick={addSpecial}>Save special day</Button>
        <div className="mt-5">
          {d.special.length === 0 ? <EmptyState icon={CalendarHeart} title="No special days" /> : (
            <Table columns={[{ label: 'Day' }, { label: 'Reward' }, { label: 'Note' }, { label: '' }]}>
              {d.special.map(x => (
                <Row key={x.day}>
                  <Cell className="font-mono text-white">{x.day}</Cell>
                  <Cell>{[x.reward.coins ? `${fmt(x.reward.coins)} coins` : null, ...(x.reward.items || []).map(i => names[i] || i)].filter(Boolean).join(' + ')}</Cell>
                  <Cell>{x.note}</Cell>
                  <Cell align="right"><Button size="sm" variant="subtle" icon={Trash2} onClick={() => removeSpecial(x.day)} /></Cell>
                </Row>
              ))}
            </Table>
          )}
        </div>
      </Panel>

      <Panel title="Streak leaderboard (top 10)" description="Also on the website under /leaderboard. Players can hide themselves in the game or in their account.">
        {d.leaderboard.length === 0 ? <EmptyState icon={Flame} title="No streaks yet" /> : (
          <Table columns={[{ label: '#' }, { label: 'Player' }, { label: 'Streak' }, { label: 'Best' }]}>
            {d.leaderboard.map(p => (
              <Row key={p.uuid}><Cell>{p.rank}</Cell><Cell className="text-white">{p.name}</Cell><Cell><Badge tone="warning">{p.streak} days</Badge></Cell><Cell>{p.best}</Cell></Row>
            ))}
          </Table>
        )}
      </Panel>
    </div>
  )
}
