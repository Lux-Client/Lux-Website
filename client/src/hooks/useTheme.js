import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

const KEY = 'lux-theme'
const EVENT = 'lux-theme-change'

function saved() {
  try { return localStorage.getItem(KEY) } catch { return null }
}

function current() {
  return saved() || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
}

/** Light or dark: the visitor's choice, else the setting of their system. */
export default function useTheme() {
  const [theme, setTheme] = useState(current)

  useEffect(() => {
    const update = () => setTheme(current())
    const system = matchMedia('(prefers-color-scheme: dark)')
    window.addEventListener(EVENT, update)
    system.addEventListener('change', update)
    return () => {
      window.removeEventListener(EVENT, update)
      system.removeEventListener('change', update)
    }
  }, [])

  const toggle = () => {
    try { localStorage.setItem(KEY, theme === 'dark' ? 'light' : 'dark') } catch { /* private mode: no choice is kept */ }
    window.dispatchEvent(new Event(EVENT))
  }

  return { theme, toggle }
}

/** Sets the theme on the page. The admin panel was built for the dark theme and always uses it. */
export function ThemeSync() {
  const { theme } = useTheme()
  const { pathname } = useLocation()
  const dark = theme === 'dark' || pathname.startsWith('/admin')
  useEffect(() => { document.documentElement.classList.toggle('dark', dark) }, [dark])
  return null
}
