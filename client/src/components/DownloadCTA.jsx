import DownloadButton from './DownloadButton'
import Reveal from './Reveal'

export default function DownloadCTA({ release, onDownload, tab = 'client' }) {
  return (
    <section id="download" className="scroll-mt-20 pb-24 md:pb-32">
      <Reveal className="wrap">
        <div className="hero-wash rounded-3xl border border-white/10 px-6 py-16 text-center md:py-20">
          <h2 className="section-title">Start playing</h2>
          <p className="section-subtitle mx-auto mt-4">Free, for Windows and Linux. There is no version for macOS yet.</p>
          <div className="mt-8 flex flex-wrap justify-center gap-3">
            <DownloadButton release={release} onChoose={t => onDownload(t || tab)} className="px-7 py-3.5 text-base" />
            <button type="button" onClick={() => onDownload('launcher')} className="btn-ghost px-6 py-3.5 text-base">Other systems</button>
            <button type="button" onClick={() => onDownload('client')} className="btn-ghost px-6 py-3.5 text-base">Just the mod (.jar)</button>
          </div>
        </div>
      </Reveal>
    </section>
  )
}
