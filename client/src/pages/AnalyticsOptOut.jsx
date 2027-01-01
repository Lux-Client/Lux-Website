import PageShell from '../components/PageShell'
import MarkdownContent from '../components/MarkdownContent'

const content = `The Lux Launcher and the Lux Client mod only use anonymous operational statistics. No personal browsing profile is created.

## Launcher information

- Launcher version
- Operating system

## Game session data

- Mod loader or server software
- Minecraft version
- Whether the session is client or server
- Daily launch counters

## Active user data

- Anonymous active launcher count
- Anonymous in-game count, including players who use the Lux Client mod without the launcher (your Minecraft account is only used to avoid counting you twice; see below)
- Aggregated currently played instances

## People per day and versions

To see how many people use Lux, whether they come back and which versions are in use, we keep one record per person: the first and the last time you used Lux, and the launcher, mod and Minecraft version you used last. Your Minecraft name or the random ID of your launcher is stored only as a salted hash, not in plain text. A record is deleted after **180 days** without use. We do not record which mods, resource packs, shaders or modpacks you download.

## Modpack codes

When you create or use a share code, the system stores the code payload, usage counter, timestamps, and the owner UUID or IP for rate limiting and expiry.

Website-created codes expire after **5 days**. Launcher account codes expire after **7 days**.

## Opting out

In the Lux Launcher, go to **Settings → Privacy** and turn off **"Share anonymous usage data"**. This immediately stops the launcher from sending session data (whether you're playing) — no restart required. Functional modpack-code data is retained only when you actively create or use share codes, independent of this setting. The setting also applies to the Lux Client mod: with the same Minecraft account you are no longer counted there either, even if you start the game without the launcher.

If you only use the Lux Client mod, open its module menu, right-click **Friend List** and turn off **"Count me in the online statistics"**.`

export default function AnalyticsOptOut() {
  return (
    <PageShell>
      <main className="mx-auto max-w-4xl px-6 pb-24 pt-32">
        <header className="mb-12 text-center">
          <p className="text-sm font-extrabold uppercase tracking-[0.3em] text-primary">Privacy</p>
          <h1 className="mt-4 text-5xl font-extrabold tracking-tight text-white">Analytics Opt-Out</h1>
          <p className="mt-4 text-gray-400">Manage your data preferences and understand what is counted.</p>
        </header>

        <article className="rounded-[2rem] border border-white/5 bg-surface/50 p-8 md:p-10">
          <MarkdownContent content={content} />
        </article>
      </main>
    </PageShell>
  )
}
