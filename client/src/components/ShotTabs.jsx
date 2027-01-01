import { useId, useRef, useState } from 'react'
import Shot from './Shot'

/** One big screenshot with tabs above it. tabs: [{ id, label, shot, alt, title, text }] */
export default function ShotTabs({ tabs, width, height, label }) {
  const [active, setActive] = useState(0)
  const base = useId()
  const buttons = useRef([])
  const tab = tabs[active]

  const onKey = e => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (!step) return
    e.preventDefault()
    const next = (active + step + tabs.length) % tabs.length
    setActive(next)
    buttons.current[next]?.focus()
  }

  return (
    <div>
      <div role="tablist" aria-label={label} onKeyDown={onKey} className="-mx-5 mb-6 flex gap-1 overflow-x-auto px-5 [scrollbar-width:none] sm:mx-0 sm:px-0">
        {tabs.map((t, i) => (
          <button
            key={t.id}
            ref={el => { buttons.current[i] = el }}
            type="button"
            role="tab"
            id={`${base}-${t.id}`}
            aria-selected={i === active}
            aria-controls={`${base}-panel`}
            tabIndex={i === active ? 0 : -1}
            onClick={() => setActive(i)}
            className={`shrink-0 rounded-xl px-4 py-2.5 text-[15px] font-semibold transition-colors ${
              i === active ? 'bg-white/10 text-white' : 'text-white/70 hover:bg-white/5 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`${base}-panel`} aria-labelledby={`${base}-${tab.id}`}>
        <div className="overflow-hidden rounded-2xl bg-surface-3 shadow-shot ring-1 ring-white/10" style={{ aspectRatio: `${width} / ${height}` }}>
          <Shot key={tab.shot} name={tab.shot} alt={tab.alt} width={width} height={height} />
        </div>
        <div className="mt-6 grid gap-2 md:grid-cols-[1fr_2fr] md:gap-8">
          <h3 className="text-xl font-bold text-white">{tab.title}</h3>
          <p className="max-w-[38rem] text-[17px] leading-relaxed text-white/70">{tab.text}</p>
        </div>
      </div>
    </div>
  )
}
