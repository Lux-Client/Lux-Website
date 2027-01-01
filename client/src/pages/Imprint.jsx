import PageShell from '../components/PageShell'
import MarkdownContent from '../components/MarkdownContent'

const content = `## Imprint

## Contact

- Email: info@pluginhub.de`

export default function Imprint() {
  return (
    <PageShell>
      <main className="mx-auto max-w-4xl px-6 pb-24 pt-32">
        <header className="mb-12 text-center">
          <p className="text-sm font-extrabold uppercase tracking-[0.3em] text-primary">Legal</p>
          <h1 className="mt-4 text-5xl font-extrabold tracking-tight text-white">Imprint</h1>
        </header>

        <article className="rounded-[2rem] border border-white/5 bg-surface/50 p-8 md:p-10">
          <MarkdownContent content={content} />
        </article>
      </main>
    </PageShell>
  )
}
