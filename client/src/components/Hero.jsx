import DownloadButton from './DownloadButton'
import Shot from './Shot'
import Tilt from './Tilt'

export default function Hero({ release, onDownload }) {
  return (
    <section id="home" className="hero-wash relative pt-32 md:pt-40">
      <div className="wrap text-center">
        <h1 className="animate-fade-up text-[clamp(2.5rem,6.2vw,4.5rem)] font-extrabold leading-[1.04] tracking-[-0.03em] text-white">
          Your world. Your friends. <span className="whitespace-nowrap">No server.</span>
        </h1>
        <p className="mx-auto mt-6 max-w-[36rem] animate-fade-up text-lg leading-relaxed text-white/75 [animation-delay:60ms] md:text-xl">
          Lux Client is a free Minecraft client. Open your singleplayer world and send your friends the address. They don&apos;t need a mod.
        </p>
        <div className="mt-8 flex animate-fade-up flex-wrap justify-center gap-3 [animation-delay:120ms]">
          <DownloadButton release={release} onChoose={tab => onDownload(tab || 'client')} className="px-7 py-3.5 text-base" />
          <button type="button" onClick={() => onDownload('client')} className="btn-ghost px-6 py-3.5 text-base">
            Just the mod (.jar)
          </button>
        </div>
        <p className="mt-4 animate-fade-up text-[15px] text-white/70 [animation-delay:160ms]">
          Windows and Linux{release.version ? `, version ${release.version.replace(/^v/, '')}` : ''}
        </p>
      </div>

      <div className="wrap mt-14 animate-fade-up [animation-delay:220ms]">
        <Tilt strength={4} className="rounded-2xl shadow-shot ring-1 ring-white/10 md:rounded-3xl">
          <Shot name="client-lobby" priority alt="The Lux Client main menu: your friends stand next to you in a Minecraft world, with the play button on the right" />
        </Tilt>
      </div>
    </section>
  )
}
