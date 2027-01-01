import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Download } from 'lucide-react'
import ProductPage, { FeatureRows, ProductHero } from '../components/ProductPage'
import { CLIENT_TABS } from '../components/ClientShowcase'
import CosmeticsSection from '../components/CosmeticsSection'
import LuxModDownload from '../components/LuxModDownload'
import useLauncherRelease from '../hooks/useLauncherRelease'

const hero = CLIENT_TABS.find(t => t.id === 'modules')
const rows = CLIENT_TABS.filter(t => t.id !== 'modules')

/** Everything about the mod. Only pictures from the game here, the launcher has its own page. */
export default function LuxClientMod() {
  const release = useLauncherRelease()
  const [modal, setModal] = useState({ open: false, tab: 'launcher' })

  return (
    <ProductPage release={release} modal={modal} setModal={setModal}>
      <ProductHero
        title="Lux Client"
        text="The Minecraft mod with 100 modules, cosmetics and friends in one file. Press Right Shift in the game to open it."
        note="Free, for Fabric"
        shot={hero.shot}
        alt={hero.alt}
      >
        <a href="#download" className="btn-primary px-7 py-3.5 text-base"><Download className="h-[18px] w-[18px]" /> Download the mod</a>
        <Link to="/launcher" className="btn-ghost px-6 py-3.5 text-base">Install it with the launcher</Link>
      </ProductHero>

      <FeatureRows items={rows} />

      <div className="bg-surface-2"><CosmeticsSection /></div>

      <section id="download" className="scroll-mt-20 py-24 md:py-32">
        <div className="wrap grid gap-10 lg:grid-cols-[5fr_7fr] lg:gap-16">
          <div>
            <h2 className="section-title">Download Lux Client</h2>
            <p className="section-subtitle mt-5">
              Pick your Minecraft version and put the file into your mods folder. It works with any launcher that supports Fabric.
            </p>
            <p className="mt-5 text-[15px] text-white/70">
              Do you have a code? <Link to="/redeem" className="text-link">Redeem it here</Link>
            </p>
          </div>
          <div className="card p-6 md:p-8"><LuxModDownload /></div>
        </div>
      </section>
    </ProductPage>
  )
}
