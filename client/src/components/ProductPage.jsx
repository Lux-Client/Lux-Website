import Navbar from './Navbar'
import Footer from './Footer'
import DownloadModal from './DownloadModal'
import Shot from './Shot'

/** Frame for the Client and the Launcher page: title, buttons and one big picture of that product. */
export function ProductHero({ title, text, note, children, shot, alt, width, height }) {
  return (
    <section className="hero-wash relative pt-32 md:pt-40">
      <div className="wrap text-center">
        <h1 className="animate-fade-up text-[clamp(2.5rem,6.2vw,4.5rem)] font-extrabold leading-[1.04] tracking-[-0.03em] text-white">{title}</h1>
        <p className="mx-auto mt-6 max-w-[36rem] animate-fade-up text-lg leading-relaxed text-white/75 [animation-delay:60ms] md:text-xl">{text}</p>
        <div className="mt-8 flex animate-fade-up flex-wrap justify-center gap-3 [animation-delay:120ms]">{children}</div>
        {note && <p className="mt-4 animate-fade-up text-[15px] text-white/70 [animation-delay:160ms]">{note}</p>}
      </div>
      <div className="wrap mt-14 animate-fade-up [animation-delay:220ms]">
        <div className="overflow-hidden rounded-2xl shadow-shot ring-1 ring-white/10 md:rounded-3xl">
          <Shot name={shot} alt={alt} width={width} height={height} priority />
        </div>
      </div>
    </section>
  )
}

/** One feature per row, picture and text change sides. items: see CLIENT_TABS and LAUNCHER_TABS. */
export function FeatureRows({ items, width, height }) {
  return (
    <div className="wrap flex flex-col gap-20 py-24 md:gap-28 md:py-32">
      {items.map((item, i) => (
        <section key={item.id} id={item.id} className="grid scroll-mt-24 items-center gap-8 lg:grid-cols-12 lg:gap-14">
          <div className={`lg:col-span-4 ${i % 2 ? 'lg:order-2' : ''}`}>
            <h2 className="text-3xl font-extrabold tracking-tight text-white md:text-4xl">{item.title}</h2>
            <p className="mt-4 text-[17px] leading-relaxed text-white/70">{item.text}</p>
          </div>
          <div className="overflow-hidden rounded-2xl shadow-shot ring-1 ring-white/10 lg:col-span-8">
            <Shot name={item.shot} alt={item.alt} width={width} height={height} sizes="(min-width: 1152px) 710px, 100vw" />
          </div>
        </section>
      ))}
    </div>
  )
}

export default function ProductPage({ release, modal, setModal, children }) {
  return (
    <div className="min-h-screen bg-background">
      <Navbar onDownload={() => setModal({ open: true, tab: 'launcher' })} />
      <main>{children}</main>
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
