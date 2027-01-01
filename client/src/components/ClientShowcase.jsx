import { Link } from 'react-router-dom'
import ShotTabs from './ShotTabs'

export const CLIENT_TABS = [
  {
    id: 'hud', label: 'HUD', shot: 'client-hud',
    alt: 'Minecraft with Lux Client: minimap, compass, keystrokes, armor and potion effects on screen',
    title: 'See what matters',
    text: 'Minimap, keystrokes, armor, potions, compass, coordinates. Switch on what you need and drag it where you want it.',
  },
  {
    id: 'modules', label: 'Modules', shot: 'client-modules',
    alt: 'The module menu of Lux Client with a card for every module',
    title: 'Everything in one mod',
    text: 'Press Right Shift and every module is there: PvP, visuals, controls, chat and performance. You install one file, not thirty.',
  },
  {
    id: 'map', label: 'World map', shot: 'client-map',
    alt: 'The world map of Lux Client showing explored land from above',
    title: 'Find your way back',
    text: 'The world map draws the land you have explored. Right-click it to set a waypoint. Your last death point is marked too.',
  },
  {
    id: 'sky', label: 'Skies', shot: 'client-sky',
    alt: 'A purple nebula sky over a cherry grove in Minecraft',
    title: 'Change the sky',
    text: 'Pick from 16 skies, from northern lights to a ringed planet, or import your own. Swords, totems and food have designs as well.',
  },
  {
    id: 'pvp', label: 'PvP designs', shot: 'client-pvp',
    alt: 'The design library of Lux Client with many looks for the diamond sword',
    title: 'Your own PvP pack',
    text: 'Choose a look for every sword, totem and pearl, change its color, and save it as a profile.',
  },
]

export default function ClientShowcase() {
  return (
    <section id="features" className="scroll-mt-20 py-24 md:py-32">
      <div className="wrap">
        <h2 className="section-title">What you get in the game</h2>
        <p className="section-subtitle mb-10 mt-5">Real screenshots from Lux Client on Minecraft 26.4.</p>
        <ShotTabs tabs={CLIENT_TABS} width={1920} height={1080} label="Lux Client features" />
        <Link to="/client" className="btn-ghost mt-8">More about Lux Client</Link>
      </div>
    </section>
  )
}
