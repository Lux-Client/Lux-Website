import { Link } from 'react-router-dom'
import Shot from './Shot'
import Tilt from './Tilt'
import Reveal from './Reveal'

export default function CosmeticsSection() {
  return (
    <section id="cosmetics" className="scroll-mt-20 py-24 md:py-32">
      <div className="wrap grid items-center gap-12 lg:grid-cols-[5fr_7fr] lg:gap-16">
        <Reveal>
          <h2 className="section-title">Wings, pets, capes</h2>
          <p className="section-subtitle mt-5">
            Everyone who plays with Lux Client sees what you wear. You get Lux Credits for the shop as a daily reward.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link to="/capes" className="btn-ghost">Look at capes</Link>
            <Link to="/partners" className="btn-ghost">Partner cosmetics</Link>
          </div>
        </Reveal>
        <div className="grid grid-cols-2 gap-3 md:gap-4">
          <Reveal className="col-span-2"><Tilt className="rounded-2xl">
            <Shot name="cosmetic-wings" sizes="(min-width: 1024px) 620px, 100vw" alt="A player with glowing red wings and a fox pet in a cherry grove" />
          </Tilt></Reveal>
          <Reveal delay={0.1}><Tilt strength={8} className="rounded-2xl">
            <Shot name="cosmetic-storm" sizes="(min-width: 1024px) 310px, 50vw" alt="A player with large purple storm wings" />
          </Tilt></Reveal>
          <Reveal delay={0.1}><Tilt strength={8} className="rounded-2xl">
            <Shot name="cosmetic-crystal" sizes="(min-width: 1024px) 310px, 50vw" alt="A player with crystal wings and a cat pet" />
          </Tilt></Reveal>
        </div>
      </div>
    </section>
  )
}
