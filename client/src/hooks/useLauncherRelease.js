import { useEffect, useState } from 'react'

const REPO = 'Lux-Client/Lux-Client'
const latest = file => `https://github.com/${REPO}/releases/latest/download/${file}`

const FALLBACK = {
  version: null,
  win:      latest('Lux-setup.exe'),
  deb:      latest('Lux-setup.deb'),
  rpm:      latest('Lux-setup.rpm'),
  appimage: latest('Lux-setup.AppImage'),
  mac:      latest('Lux-setup.dmg'),
}

/** Version and download links of the newest launcher. Without an answer from GitHub the links still work. */
export default function useLauncherRelease() {
  const [release, setRelease] = useState(FALLBACK)

  useEffect(() => {
    fetch(`https://api.github.com/repos/${REPO}/releases/latest`)
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (!data?.tag_name) return
        const url = ext => (data.assets || []).find(a => a.name.toLowerCase().endsWith(ext))?.browser_download_url
        setRelease({
          version:  data.tag_name.startsWith('v') ? data.tag_name : `v${data.tag_name}`,
          win:      url('.exe')      || FALLBACK.win,
          deb:      url('.deb')      || FALLBACK.deb,
          rpm:      url('.rpm')      || FALLBACK.rpm,
          appimage: url('.appimage') || FALLBACK.appimage,
          mac:      url('.dmg')      || FALLBACK.mac,
        })
      })
      .catch(() => {})
  }, [])

  return release
}

/** The visitor's system, as far as the browser tells: 'windows', 'linux' or null (phone, Mac, unknown). */
export function visitorSystem() {
  const ua = navigator.userAgent
  if (/Android|iPhone|iPad/i.test(ua)) return null
  if (/Windows/i.test(ua)) return 'windows'
  if (/Linux|X11/i.test(ua)) return 'linux'
  return null
}
