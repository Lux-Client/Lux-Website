import { motion } from 'framer-motion'

const STEPS = [
  {
    title: 'Open your world',
    desc: 'Start any singleplayer world with Lux Client, press Esc and click Host World.',
  },
  {
    title: 'Invite your friends',
    desc: 'Type in their Minecraft names, or let in everyone who has the address.',
  },
  {
    title: 'Send the address',
    desc: 'They add it in Multiplayer like any other server and join. The address never changes.',
  },
]

const FACTS = [
  ['Who needs Lux?', 'Only you. Your friends play with normal Minecraft: Java Edition.'],
  ['Which versions?', 'Lux Client supports nine Minecraft versions from 1.8.9 to 26.4. Friends need the same version as you, or you turn on “Other versions” (not on 1.8.9).'],
  ['When is it online?', 'While you are in the world. When you leave, it closes, and your world stays on your PC.'],
]

export default function HostWorldSection() {
  return (
    <section id="host-world" className="relative scroll-mt-16 border-t border-white/5 bg-[#0a0a0a] py-24 md:py-28">
      <div className="mx-auto max-w-6xl px-5 lg:px-10">
        <motion.div
          initial={{ opacity: 0, y: 24 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true, margin: '-60px' }}
          transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
        >
          <h2 className="section-title mb-5 text-center">
            Play together <span className="block text-gradient-static italic sm:inline">in three steps.</span>
          </h2>
          <p className="section-subtitle mb-14 text-center">
            Host World is part of Lux Client and free.
          </p>

          <ol className="grid gap-4 md:grid-cols-3">
            {STEPS.map((step, i) => (
              <li key={step.title} className="rounded-2xl border border-white/6 bg-[#0f0f0f] p-7">
                <div className="mb-5 flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-lg font-black text-primary">
                  {i + 1}
                </div>
                <h3 className="mb-2 text-lg font-bold text-white">{step.title}</h3>
                <p className="text-[15px] leading-relaxed text-white/55">{step.desc}</p>
              </li>
            ))}
          </ol>

          <dl className="mt-12 grid gap-8 md:grid-cols-3">
            {FACTS.map(([q, a]) => (
              <div key={q} className="md:px-7">
                <dt className="mb-1.5 text-sm font-bold text-white">{q}</dt>
                <dd className="text-sm leading-relaxed text-white/50">{a}</dd>
              </div>
            ))}
          </dl>
        </motion.div>
      </div>
    </section>
  )
}
