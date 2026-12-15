import { useState } from 'react'
import Navbar from './Navbar'
import Footer from './Footer'
import DownloadModal from './DownloadModal'

// children may be a function: it gets openDownload(tab) so a page can open the
// download popup on the launcher ('launcher') or the mod jar ('client') tab.
export default function PageShell({ children, showFooter = true }) {
  const [modalOpen, setModalOpen] = useState(false)
  const [modalTab, setModalTab] = useState('launcher')
  const openDownload = (tab = 'launcher') => { setModalTab(tab); setModalOpen(true) }

  return (
    <div className="min-h-screen bg-background text-gray-200">
      <Navbar onDownload={() => openDownload('launcher')} />
      {typeof children === 'function' ? children(openDownload) : children}
      {showFooter && <Footer />}
      <DownloadModal isOpen={modalOpen} onClose={() => setModalOpen(false)} initialTab={modalTab} />
    </div>
  )
}
