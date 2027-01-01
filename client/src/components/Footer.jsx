import { Link } from 'react-router-dom'

const COLUMNS = [
  {
    heading: 'Product',
    links: [
      { label: 'Lux Launcher', to: '/launcher' },
      { label: 'Lux Client mod', to: '/client' },
      { label: 'Capes', to: '/capes' },
      { label: 'Streak leaderboard', to: '/leaderboard' },
      { label: 'Partners', to: '/partners' },
      { label: 'Creator codes', to: '/creator' },
      { label: 'Extensions', to: '/extensions' },
      { label: 'Changelog', to: '/changelog' },
    ],
  },
  {
    heading: 'Resources',
    links: [
      { label: 'Documentation', to: '/docs' },
      { label: 'GitHub', href: 'https://github.com/Lux-Client/Lux-Client', external: true },
      { label: 'Discord and support', href: 'https://discord.com/invite/zkduHszK2e', external: true },
    ],
  },
  {
    heading: 'Legal',
    links: [
      { label: 'Privacy Policy', to: '/privacy' },
      { label: 'Imprint', to: '/imprint' },
      { label: 'Analytics Opt-Out', to: '/opt-out' },
    ],
  },
]

function ColLink({ item }) {
  const cls = 'footer-link inline-block text-[15px] text-white/70 transition-colors hover:text-white'
  return item.external
    ? <a href={item.href} target="_blank" rel="noopener noreferrer" className={cls}>{item.label}</a>
    : <Link to={item.to} className={cls}>{item.label}</Link>
}

export default function Footer() {
  return (
    <footer className="border-t border-white/10">
      <div className="mx-auto max-w-6xl px-5 py-14 lg:px-8">
        <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_1fr]">
          <div>
            <Link to="/" className="inline-flex items-center gap-2.5">
              <img src="/resources/lux_mark.png" alt="" width="30" height="30" className="h-[30px] w-[30px]" />
              <span className="text-lg font-extrabold text-white">Lux</span>
            </Link>
            <p className="mt-4 max-w-[17rem] text-[15px] leading-relaxed text-white/70">A free Minecraft client and launcher for Windows and Linux.</p>
          </div>
          {COLUMNS.map(col => (
            <nav key={col.heading} aria-label={col.heading}>
              <h3 className="mb-4 text-[15px] font-bold text-white">{col.heading}</h3>
              <ul className="flex flex-col gap-2.5">
                {col.links.map(item => <li key={item.label}><ColLink item={item} /></li>)}
              </ul>
            </nav>
          ))}
        </div>
        <div className="mt-12 flex flex-col justify-between gap-2 border-t border-white/10 pt-6 text-sm text-white/65 sm:flex-row">
          <p>&copy; {new Date().getFullYear()} Lux Launcher &amp; Lux Client · Fernsehheft &amp; Mobilestars</p>
          <p>Not an official Minecraft product. Not affiliated with Mojang or Microsoft.</p>
        </div>
      </div>
    </footer>
  )
}
