import { Link } from 'react-router-dom'
import ShotTabs from './ShotTabs'

export const LAUNCHER_TABS = [
  {
    id: 'client', label: 'Client', shot: 'launcher-client',
    alt: 'The Client tab of the Lux Launcher with a card for every Minecraft version',
    title: 'Pick a version and play',
    text: 'Every card is a Minecraft version with Lux Client and performance mods inside. The launcher keeps the mod up to date.',
  },
  {
    id: 'home', label: 'Home', shot: 'launcher-home',
    alt: 'The home page of the Lux Launcher with the last instance and friends who are online',
    title: 'Back in with one click',
    text: 'Your last instance is at the top, your friends are below it. You can chat with them before you start the game.',
  },
  {
    id: 'browse', label: 'Mods', shot: 'launcher-browse',
    alt: 'Mod search in the Lux Launcher with results from Modrinth',
    title: 'Mods from Modrinth and CurseForge',
    text: 'Search mods, modpacks, resource packs and shaders and install them into any instance: Fabric, Forge, NeoForge or Quilt.',
  },
  {
    id: 'styling', label: 'Appearance', shot: 'launcher-styling',
    alt: 'The appearance page of the Lux Launcher with color pickers and a preview',
    title: 'Your colors',
    text: 'Change every color, the font and the background, or install a theme someone else made.',
  },
]

export default function LauncherShowcase() {
  return (
    <section id="launcher" className="scroll-mt-20 bg-surface-2 py-24 md:py-32">
      <div className="wrap">
        <h2 className="section-title">The launcher that comes with it</h2>
        <p className="section-subtitle mb-10 mt-5">
          Lux Launcher installs Lux Client for you. It also runs all your other Minecraft instances, without our mod in them.
        </p>
        <ShotTabs tabs={LAUNCHER_TABS} width={2040} height={1200} label="Lux Launcher pages" />
        <Link to="/launcher" className="btn-ghost mt-8">More about Lux Launcher</Link>
      </div>
    </section>
  )
}
