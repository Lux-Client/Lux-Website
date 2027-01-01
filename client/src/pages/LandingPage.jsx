import { useState } from 'react'
import Navbar from '../components/Navbar'
import Hero from '../components/Hero'
import Stats from '../components/Stats'
import HostWorldSection from '../components/HostWorldSection'
import ClientShowcase from '../components/ClientShowcase'
import LauncherShowcase from '../components/LauncherShowcase'
import CosmeticsSection from '../components/CosmeticsSection'
import DownloadCTA from '../components/DownloadCTA'
import Footer from '../components/Footer'
import DownloadModal from '../components/DownloadModal'
import useLauncherRelease from '../hooks/useLauncherRelease'

export default function LandingPage() {
  const [modal, setModal] = useState({ open: false, tab: 'launcher' })
  const release = useLauncherRelease()
  const openDownload = (tab = 'launcher') => setModal({ open: true, tab })

  return (
    <div className="min-h-screen bg-background">
      <Navbar onDownload={() => openDownload('launcher')} />
      <main>
        <Hero release={release} onDownload={openDownload} />
        <div className="wrap pt-16 md:pt-20"><Stats /></div>
        <HostWorldSection />
        <ClientShowcase />
        <LauncherShowcase />
        <CosmeticsSection />
        <DownloadCTA release={release} onDownload={openDownload} />
      </main>
      <Footer />
      <DownloadModal
        isOpen={modal.open}
        onClose={() => setModal(m => ({ ...m, open: false }))}
        releaseData={release}
        initialTab={modal.tab}
      />
    </div>
  )
}
