import { Link } from 'react-router-dom'
import HostWorldPreview from './HostWorldPreview'
import Reveal from './Reveal'

const STEPS = [
  ['Open your world', 'Start any singleplayer world with Lux Client, press Esc and click Host World.'],
  ['Invite your friends', 'Type in their Minecraft names, or let in everyone who has the address.'],
  ['Send the address', 'They add it in Multiplayer like any other server. The address never changes.'],
]

export default function HostWorldSection() {
  return (
    <section id="host-world" className="scroll-mt-20 py-24 md:py-32">
      <div className="wrap grid items-center gap-14 lg:grid-cols-2 lg:gap-20">
        <div>
          <h2 className="section-title">Play together in three steps</h2>
          <p className="section-subtitle mt-5">Host World is built into Lux Client. No port forwarding, no rented server, no cost.</p>
          <ol className="mt-10 space-y-7">
            {STEPS.map(([title, text], i) => (
              <li key={title}>
                <Reveal y={20} delay={i * 0.12} className="step flex gap-5">
                <span className="step-number flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 font-bold text-primary" aria-hidden="true">{i + 1}</span>
                <div>
                  <h3 className="text-lg font-bold text-white">{title}</h3>
                  <p className="mt-1 text-[17px] leading-relaxed text-white/70">{text}</p>
                </div>
                </Reveal>
              </li>
            ))}
          </ol>
          <p className="mt-9 max-w-[34rem] text-[15px] leading-relaxed text-white/70">
            Your world is online while you are in it and stays on your PC. Friends need your Minecraft version, or you turn on
            &ldquo;Other versions&rdquo; (not on 1.8.9). <Link to="/client#download" className="text-link">See all versions</Link>
          </p>
        </div>
        <Reveal y={40} delay={0.1}><HostWorldPreview /></Reveal>
      </div>
    </section>
  )
}
