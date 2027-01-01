import { Download } from 'lucide-react'
import { visitorSystem } from '../hooks/useLauncherRelease'

/** Windows gets the installer right away; everyone else picks a file in the popup. */
export default function DownloadButton({ release, onChoose, className = '' }) {
  const system = visitorSystem()
  const cls = `btn-primary ${className}`
  if (system === 'windows') {
    return <a href={release.win} className={cls}><Download className="h-[18px] w-[18px]" /> Download for Windows</a>
  }
  return (
    <button type="button" onClick={() => onChoose(system === 'linux' ? 'launcher' : undefined)} className={cls}>
      <Download className="h-[18px] w-[18px]" /> {system === 'linux' ? 'Download for Linux' : 'Download'}
    </button>
  )
}
