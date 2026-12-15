import { motion } from 'framer-motion'
import { Link } from 'react-router-dom'
import { Monitor, Puzzle, ArrowRight, Download } from 'lucide-react'

/* Explains the naming split on the landing page: the desktop app is the Lux Launcher,
   Lux Client is only the Minecraft mod (also downloadable as a jar on its own). */
export default function LuxClientSection({ onDownloadMod }) {
  return (
    <section id="lux-client" className="relative py-24 md:py-32">
      <div className="absolute inset-0 bg-[#080808]" />
      <div className="relative z-10 mx-auto max-w-6xl px-5 lg:px-10">
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-60px' }}
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
          className="mb-12 flex flex-col items-center gap-5 text-center"
        >
          <div className="section-label">Launcher &amp; mod</div>
          <h2 className="section-title">
            Meet <span className="text-gradient-static italic">Lux Client.</span>
          </h2>
          <p className="section-subtitle">
            The app is the Lux Launcher. Lux Client is our Minecraft mod, built right into the launcher&apos;s
            Client tab and also available as a jar for any Fabric instance.
          </p>
        </motion.div>

        <div className="grid gap-4 md:grid-cols-2">
          <motion.div
            initial={{ opacity: 0, y: 24 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
            className="rounded-2xl border border-white/6 bg-[#0f0f0f] p-7"
          >
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-sky-500/10 text-sky-400">
              <Monitor className="h-6 w-6" />
            </div>
            <h3 className="text-lg font-bold text-white">Play in the Lux Launcher</h3>
            <p className="mt-2 text-sm leading-relaxed text-white/40">
              Open the Client tab, pick a version and hit Play. Lux Client comes included and stays up to date.
              Instances you create yourself stay plain, without the mod.
            </p>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 24 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.5, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
            className="rounded-2xl border border-primary/20 bg-[#0f0f0f] p-7"
          >
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Puzzle className="h-6 w-6" />
            </div>
            <h3 className="text-lg font-bold text-white">Or just grab the mod</h3>
            <p className="mt-2 text-sm leading-relaxed text-white/40">
              Using another launcher? Download the Lux Client jar for your Minecraft version and Fabric,
              and drop it into your mods folder.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onDownloadMod}
                className="flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-bold text-black shadow-glow-sm transition-all hover:bg-primary-light active:scale-[0.97]"
              >
                <Download className="h-4 w-4" />
                Download .jar
              </button>
              <Link to="/client" className="group flex items-center gap-1.5 text-sm font-semibold text-white/50 transition-colors hover:text-primary">
                More about Lux Client
                <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-0.5" />
              </Link>
            </div>
          </motion.div>
        </div>
      </div>
    </section>
  )
}
