import { motion } from 'framer-motion'
import { Link } from 'react-router-dom'
import {
  Monitor, Puzzle, ArrowRight, Download, Search, Sun, Eye, LayoutDashboard,
  MapPin, Shirt, Users, Sparkles, RefreshCw,
} from 'lucide-react'
import PageShell from '../components/PageShell'
import LuxModDownload from '../components/LuxModDownload'

const MODULES = [
  { icon: Search,          title: 'Zoom & Freelook',  desc: 'Smooth zoom, freelook and freecam for every server.' },
  { icon: Sun,             title: 'Fullbright',       desc: 'See in caves and at night without potions.' },
  { icon: LayoutDashboard, title: 'HUD',              desc: 'Info, armor, potions, keystrokes, CPS, clock and more.' },
  { icon: MapPin,          title: 'Waypoints',        desc: 'Mark places and find your way back.' },
  { icon: Shirt,           title: 'Cosmetics',        desc: 'Capes, wings, shields, emotes and name styles that other Lux players see.' },
  { icon: Users,           title: 'Friends & chat',   desc: 'Friends list, chat and invites right inside the game.' },
]

const fade = (delay = 0) => ({
  initial: { opacity: 0, y: 18 },
  animate: { opacity: 1, y: 0 },
  transition: { duration: 0.5, delay, ease: [0.22, 1, 0.36, 1] },
})

export default function LuxClientMod() {
  return (
    <PageShell>
      {openDownload => (
        <main className="mx-auto max-w-6xl px-5 pb-24 pt-28 lg:px-10">
          {/* Hero */}
          <motion.div {...fade()} className="relative mb-10 overflow-hidden rounded-2xl border border-white/6 bg-[#0f0f0f] p-8 md:p-12">
            <div className="absolute -right-24 -top-24 h-72 w-72 rounded-full bg-primary/10 blur-[100px]" />
            <div className="relative z-10 max-w-3xl">
              <div className="section-label mb-4">Minecraft mod · Fabric</div>
              <h1 className="text-4xl font-black tracking-tight text-white md:text-6xl">
                Lux <span className="text-gradient-static">Client</span>
              </h1>
              <p className="mt-4 text-lg leading-relaxed text-white/45">
                Lux Client is our Minecraft mod: PvP and quality-of-life modules, a Right-Shift menu,
                cosmetics and friends, on any server. Play it with the Lux Launcher or drop the jar into
                any Fabric instance yourself.
              </p>
              <div className="mt-8 flex flex-wrap gap-3">
                <a
                  href="#download"
                  className="shine relative flex items-center gap-2 overflow-hidden rounded-xl bg-primary px-6 py-3 text-sm font-bold text-black shadow-glow-sm transition-all hover:bg-primary-light hover:shadow-glow active:scale-[0.97]"
                >
                  <Download className="h-4 w-4" />
                  Download the mod
                </a>
                <button
                  type="button"
                  onClick={() => openDownload('launcher')}
                  className="flex items-center gap-2 rounded-xl border border-white/8 bg-white/4 px-6 py-3 text-sm font-semibold text-white/70 transition-all hover:border-white/14 hover:bg-white/8 hover:text-white"
                >
                  <Monitor className="h-4 w-4" />
                  Get the Lux Launcher
                </button>
              </div>
            </div>
          </motion.div>

          {/* Launcher vs Client */}
          <motion.section {...fade(0.05)} className="mb-10">
            <h2 className="mb-2 text-2xl font-black tracking-tight text-white">Lux Launcher or Lux Client?</h2>
            <p className="mb-6 max-w-3xl text-sm leading-relaxed text-white/40">
              We split the names: the desktop app is now called <span className="font-semibold text-white/70">Lux Launcher</span>,
              and <span className="font-semibold text-white/70">Lux Client</span> only means the Minecraft mod.
            </p>
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-2xl border border-white/6 bg-[#0f0f0f] p-6">
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-sky-500/10 text-sky-400">
                  <Monitor className="h-5 w-5" />
                </div>
                <h3 className="text-lg font-bold text-white">Lux Launcher</h3>
                <p className="mt-1 text-sm leading-relaxed text-white/40">
                  The desktop app for Windows, Linux and macOS. Manages instances, mods, modpacks, skins and servers.
                  Open the <span className="text-white/70">Client</span> tab to play with Lux Client: the mod is installed and kept up to date for you.
                </p>
                <div className="mt-4 flex flex-col gap-1.5 text-xs text-white/35">
                  <span className="flex items-center gap-2"><RefreshCw className="h-3.5 w-3.5 text-primary/70" /> Mod updates by itself</span>
                  <span className="flex items-center gap-2"><Sparkles className="h-3.5 w-3.5 text-primary/70" /> Other instances you create stay plain, without the mod</span>
                </div>
              </div>
              <div className="rounded-2xl border border-primary/20 bg-[#0f0f0f] p-6">
                <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <Puzzle className="h-5 w-5" />
                </div>
                <h3 className="text-lg font-bold text-white">Lux Client</h3>
                <p className="mt-1 text-sm leading-relaxed text-white/40">
                  The mod on its own, as a Fabric .jar. Use it with any launcher: pick your Minecraft version below,
                  install Fabric Loader and Fabric API, and put the jar into your mods folder.
                </p>
                <div className="mt-4 flex flex-col gap-1.5 text-xs text-white/35">
                  <span className="flex items-center gap-2"><Download className="h-3.5 w-3.5 text-primary/70" /> Works in the official launcher, Prism, Modrinth App and others</span>
                  <span className="flex items-center gap-2"><Eye className="h-3.5 w-3.5 text-primary/70" /> Updates are manual: come back here for new versions</span>
                </div>
              </div>
            </div>
          </motion.section>

          {/* Download */}
          <motion.section {...fade(0.1)} id="download" className="mb-10 scroll-mt-24 rounded-2xl border border-white/6 bg-[#0f0f0f] p-6 md:p-8">
            <h2 className="mb-1 text-2xl font-black tracking-tight text-white">Download Lux Client</h2>
            <p className="mb-6 text-sm text-white/40">Pick your Minecraft version and loader. Only Fabric is supported right now.</p>
            <LuxModDownload />
          </motion.section>

          {/* Modules */}
          <motion.section {...fade(0.15)}>
            <h2 className="mb-6 text-2xl font-black tracking-tight text-white">What&apos;s in the mod</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {MODULES.map(m => (
                <div key={m.title} className="rounded-2xl border border-white/6 bg-[#0f0f0f] p-5">
                  <m.icon className="mb-3 h-5 w-5 text-primary" />
                  <div className="text-sm font-bold text-white">{m.title}</div>
                  <div className="mt-1 text-xs leading-relaxed text-white/40">{m.desc}</div>
                </div>
              ))}
            </div>
            <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2">
              <Link to="/capes" className="inline-flex items-center gap-1.5 text-sm font-semibold text-white/50 transition-colors hover:text-primary">
                Browse capes for Lux Client <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <Link to="/redeem" className="inline-flex items-center gap-1.5 text-sm font-semibold text-white/50 transition-colors hover:text-primary">
                Redeem a code <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </motion.section>
        </main>
      )}
    </PageShell>
  )
}
