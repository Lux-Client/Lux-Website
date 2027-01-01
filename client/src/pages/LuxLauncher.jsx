import { useState } from 'react'
import { Link } from 'react-router-dom'
import ProductPage, { FeatureRows, ProductHero } from '../components/ProductPage'
import { LAUNCHER_TABS } from '../components/LauncherShowcase'
import DownloadButton from '../components/DownloadButton'
import DownloadCTA from '../components/DownloadCTA'
import useLauncherRelease from '../hooks/useLauncherRelease'

const hero = LAUNCHER_TABS.find(t => t.id === 'home')
const rows = LAUNCHER_TABS.filter(t => t.id !== 'home')

/** Everything about the desktop app. Only pictures of the launcher here, the mod has its own page. */
export default function LuxLauncher() {
  const release = useLauncherRelease()
  const [modal, setModal] = useState({ open: false, tab: 'launcher' })
  const openDownload = tab => setModal({ open: true, tab })

  return (
    <ProductPage release={release} modal={modal} setModal={setModal}>
      <ProductHero
        title="Lux Launcher"
        text="One app for all your Minecraft versions, mods and friends. It installs Lux Client and keeps it up to date."
        note={`Free, for Windows and Linux${release.version ? `, version ${release.version.replace(/^v/, '')}` : ''}`}
        shot={hero.shot}
        alt={hero.alt}
        width={2040}
        height={1200}
      >
        <DownloadButton release={release} onChoose={() => openDownload('launcher')} className="px-7 py-3.5 text-base" />
        <Link to="/client" className="btn-ghost px-6 py-3.5 text-base">What is Lux Client?</Link>
      </ProductHero>

      <FeatureRows items={rows} width={2040} height={1200} />

      <DownloadCTA release={release} onDownload={openDownload} tab="launcher" />
    </ProductPage>
  )
}
