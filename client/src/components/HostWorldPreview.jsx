import { motion } from 'framer-motion'
import { Copy, Globe, Signal } from 'lucide-react'

const ADDRESS = 'alex.host.pluginhub.de'
const card = 'rounded-2xl border border-white/10 bg-[#0e0e0e] shadow-[0_30px_90px_rgba(0,0,0,0.7)]'

/** Drawn example of Host World: the host's side on top, the friend's server list below. */
export default function HostWorldPreview() {
  return (
    <div
      role="img"
      aria-label={`Example: Alex opens a world with Lux Client and gets the address ${ADDRESS}. A friend adds it to the normal Minecraft server list and joins.`}
      className="relative mx-auto w-full max-w-lg"
    >
      <div className="absolute -inset-6 rounded-3xl bg-gradient-to-br from-primary/10 via-transparent to-transparent blur-2xl" />

      <div className={`relative p-5 sm:p-6 ${card}`}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <span className="text-sm font-bold text-white">You, with Lux Client</span>
          <span className="flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            World open
          </span>
        </div>
        <div className="mb-1.5 text-xs text-white/50">Your address, always the same</div>
        <div className="flex items-center gap-2 rounded-xl border border-white/8 bg-black/40 p-2 pl-4">
          <span className="min-w-0 flex-1 break-all font-mono text-[13px] text-primary-light sm:text-sm">{ADDRESS}</span>
          <span className="flex shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 py-2 text-xs font-bold text-black">
            <Copy className="h-3.5 w-3.5" />
            Copy
          </span>
        </div>
      </div>

      <div className="relative mx-auto h-8 w-px bg-primary/40">
        <motion.span
          className="absolute -left-[3px] h-[7px] w-[7px] rounded-full bg-primary"
          animate={{ top: ['0%', '100%'], opacity: [0, 1, 0] }}
          transition={{ duration: 1.6, repeat: Infinity, ease: 'easeInOut' }}
        />
      </div>

      <div className={`relative p-5 sm:p-6 ${card}`}>
        <div className="mb-4 flex items-center justify-between gap-3">
          <span className="text-sm font-bold text-white">Your friend, normal Minecraft</span>
          <span className="text-xs font-semibold text-white/50">No mod</span>
        </div>
        <div className="flex items-center gap-4 rounded-xl border border-white/8 bg-black/40 p-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
            <Globe className="h-6 w-6" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-bold text-white">Alex&apos;s world</div>
            <div className="text-xs text-white/50">3/9 players</div>
          </div>
          <Signal className="h-4 w-4 shrink-0 text-emerald-400" />
          <span className="hidden shrink-0 rounded-lg border border-white/15 px-3 py-2 text-xs font-bold text-white sm:block">Join</span>
        </div>
      </div>
    </div>
  )
}
