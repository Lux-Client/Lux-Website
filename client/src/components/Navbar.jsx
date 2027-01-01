import { useState, useEffect } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { motion, AnimatePresence } from 'framer-motion'
import { Download, X, Menu, ChevronRight, Sun, Moon } from 'lucide-react'
import useTheme from '../hooks/useTheme'
import useAuth, { fixPath } from '../hooks/useAuth'

const NAV_LINKS = [
  { to: '/client', label: 'Client' },
  { to: '/launcher', label: 'Launcher' },
  { to: '/capes', label: 'Capes' },
  { to: '/partners', label: 'Partners' },
  { to: '/docs', label: 'Docs' },
  { href: 'https://discord.com/invite/zkduHszK2e', label: 'Discord', external: true },
]

// Pages about the launcher open the download popup on the launcher, all others on Lux Client.
const LAUNCHER_PAGES = /^\/(launcher|extensions|docs|changelog|code|developer)(\/|$)/

function ThemeButton() {
  const { theme, toggle } = useTheme()
  const Icon = theme === 'dark' ? Sun : Moon
  return (
    <button
      type="button"
      onClick={toggle}
      className="flex h-10 w-10 items-center justify-center rounded-xl text-white/70 transition-colors hover:bg-white/5 hover:text-white"
      aria-label={theme === 'dark' ? 'Use the light theme' : 'Use the dark theme'}
    >
      <Icon key={theme} className="h-[18px] w-[18px] animate-icon-in" />
    </button>
  )
}

export default function Navbar({ onDownload }) {
  const location = useLocation()
  const auth = useAuth()
  const download = () => onDownload(LAUNCHER_PAGES.test(location.pathname) ? 'launcher' : 'client')
  const [scrolled, setScrolled] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => { setMobileOpen(false) }, [location.pathname])

  const NavLink = ({ item }) => {
    const active = location.pathname === item.to
    const cls = `nav-link relative rounded-xl px-3.5 py-2 text-[15px] font-semibold transition-colors ${active ? 'bg-white/8 text-white' : 'text-white/70 hover:bg-white/5 hover:text-white'}`
    return item.external
      ? <a href={item.href} target="_blank" rel="noopener noreferrer" className={cls}>{item.label}</a>
      : <Link to={item.to} className={cls}>{item.label}</Link>
  }

  return (
    <>
      <nav
        className={`fixed inset-x-0 top-0 z-[100] border-b transition-colors duration-300 ${
          scrolled ? 'border-white/10 bg-background/90 backdrop-blur-xl' : 'border-transparent'
        }`}
      >
        <div className="mx-auto flex h-[68px] max-w-6xl items-center justify-between gap-4 px-5 lg:px-8">
          <Link to="/" className="logo flex shrink-0 items-center gap-2.5" aria-label="Lux, start page">
            <img src="/resources/lux_mark.png" alt="" width="34" height="34" className="h-[34px] w-[34px]" />
            <span className="text-xl font-extrabold tracking-tight text-white">Lux</span>
          </Link>

          {/* Desktop nav */}
          <div className="hidden items-center gap-0.5 lg:flex">
            {NAV_LINKS.map(item => <NavLink key={item.label} item={item} />)}
          </div>

          {/* Desktop actions */}
          <div className="hidden items-center gap-1 lg:flex">
            <ThemeButton />
            {auth.loggedIn ? (
              <Link to="/dashboard" className="flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-[15px] font-semibold text-white/80 transition-colors hover:bg-white/5 hover:text-white">
                <img src={fixPath(auth.user?.avatar || auth.user?.avatar_url)} alt="" className="h-7 w-7 rounded-full object-cover" />
                <span className="max-w-[110px] truncate">{auth.user?.username}</span>
              </Link>
            ) : (
              <a href={auth.loginUrl} className="rounded-xl px-3.5 py-2 text-[15px] font-semibold text-white/70 transition-colors hover:bg-white/5 hover:text-white">
                Sign in
              </a>
            )}
            <button type="button" onClick={download} className="btn-primary ml-2 px-4 py-2.5">
              <Download className="h-4 w-4" /> Download
            </button>
          </div>

          <div className="flex items-center gap-1 lg:hidden">
            <ThemeButton />
          {/* Mobile hamburger */}
          <button
            onClick={() => setMobileOpen(v => !v)}
            className="flex h-10 w-10 items-center justify-center rounded-lg text-white/80 transition-colors hover:bg-white/6 hover:text-white lg:hidden"
            aria-label="Toggle menu"
          >
            {mobileOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
          </div>
        </div>
      </nav>

      {/* Mobile drawer */}
      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              key="backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 z-[90] bg-black/60 backdrop-blur-sm lg:hidden"
              onClick={() => setMobileOpen(false)}
            />
            <motion.div
              key="drawer"
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 28, stiffness: 280 }}
              className="fixed right-0 top-0 z-[95] flex h-full w-72 flex-col border-l border-white/8 bg-surface px-5 py-6 lg:hidden"
            >
              <div className="mb-8 flex items-center justify-between">
                <span className="text-sm font-bold text-white/60 uppercase tracking-widest">Menu</span>
                <button
                  onClick={() => setMobileOpen(false)}
                  className="flex h-8 w-8 items-center justify-center rounded-lg text-white/70 hover:bg-white/6 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex flex-col gap-1">
                {NAV_LINKS.map(item => (
                  item.external ? (
                    <a
                      key={item.label}
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between rounded-xl px-3 py-3 text-sm font-semibold text-white/80 transition-colors hover:bg-white/5 hover:text-white"
                    >
                      {item.label}
                      <ChevronRight className="h-3.5 w-3.5 opacity-40" />
                    </a>
                  ) : (
                    <Link
                      key={item.label}
                      to={item.to}
                      className="flex items-center justify-between rounded-xl px-3 py-3 text-sm font-semibold text-white/80 transition-colors hover:bg-white/5 hover:text-white"
                    >
                      {item.label}
                      <ChevronRight className="h-3.5 w-3.5 opacity-40" />
                    </Link>
                  )
                ))}
              </div>

              <div className="mt-auto flex flex-col gap-3 border-t border-white/6 pt-6">
                {auth.loggedIn ? (
                  <>
                    <Link to="/dashboard" className="flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-semibold text-white/80 hover:bg-white/5 hover:text-white">
                      <img src={fixPath(auth.user?.avatar || auth.user?.avatar_url)} alt="" className="h-7 w-7 rounded-full border border-primary/30" />
                      {auth.user?.username}
                    </Link>
                    <Link to="/developer/home" className="rounded-xl px-3 py-2.5 text-sm font-semibold text-white/70 hover:bg-white/5 hover:text-white">
                      Developer area
                    </Link>
                    <a href={auth.logoutUrl} className="rounded-xl px-3 py-2.5 text-sm font-medium text-red-400/60 hover:bg-white/5 hover:text-red-400">Logout</a>
                  </>
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <a href={auth.loginUrl} className="rounded-xl border border-white/8 px-3 py-3 text-center text-sm font-semibold text-white/80 hover:bg-white/5 hover:text-white">
                      Sign in
                    </a>
                    <a href={auth.registerUrl} className="rounded-xl border border-white/8 bg-white/4 px-3 py-3 text-center text-sm font-semibold text-white/80 hover:bg-white/8 hover:text-white">
                      Sign up
                    </a>
                  </div>
                )}
                <button
                  onClick={() => { setMobileOpen(false); download() }}
                  className="flex items-center justify-center gap-2 rounded-xl bg-primary py-3 text-sm font-bold text-black shadow-glow-sm hover:bg-primary-light"
                >
                  <Download className="h-4 w-4" />
                  Download
                </button>
              </div>
            </motion.div>
          </>
        )}
      </AnimatePresence>
    </>
  )
}
