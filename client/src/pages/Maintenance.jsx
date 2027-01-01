import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { KeyRound } from 'lucide-react'

export default function Maintenance() {
  const navigate = useNavigate()

  useEffect(() => {
    const checkStatus = () => {
      fetch('/api/admin/maintenance/status', { credentials: 'same-origin', cache: 'no-store' })
        .then((response) => response.ok ? response.json() : null)
        .then((data) => {
          if (data && data.isMaintenanceMode === false) {
            navigate('/')
          }
        })
        .catch(() => {})
    }

    checkStatus()
    const interval = window.setInterval(checkStatus, 3000)
    const onVisibilityChange = () => {
      if (!document.hidden) checkStatus()
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [navigate])

  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-6 text-center text-gray-200">
      <div className="pointer-events-none fixed inset-0">
        <div className="absolute left-1/4 top-1/4 h-96 w-96 rounded-full bg-primary/10 blur-[100px]" />
        <div className="absolute right-1/4 top-1/3 h-96 w-96 rounded-full bg-yellow-500/10 blur-[100px]" />
        <div className="absolute bottom-[-8rem] left-1/2 h-96 w-96 -translate-x-1/2 rounded-full bg-primary/20 blur-[100px]" />
      </div>

      <div className="relative z-10 max-w-3xl">
        <div className="relative mx-auto mb-8 inline-block">
          <div className="absolute inset-0 rounded-full bg-primary/30 blur-2xl" />
          <img src="/resources/lux_mark.png" alt="Lux" className="relative mx-auto h-28 w-28 animate-pulse object-contain" />
        </div>

        <h1 className="text-5xl font-extrabold tracking-tight text-white md:text-7xl">
          <span className="text-gradient">System</span> Maintenance
        </h1>
        <p className="mx-auto mt-6 max-w-2xl text-xl text-gray-400 md:text-2xl">
          We are performing scheduled upgrades to improve Lux. Please check back shortly.
        </p>

        <div className="mt-10 flex flex-wrap items-center justify-center gap-4">
          <a href="https://discord.com/invite/zkduHszK2e" target="_blank" rel="noopener noreferrer" className="rounded-2xl border border-white/10 bg-white/5 px-8 py-4 font-bold text-white transition hover:bg-white/10">
            Join Discord
          </a>
          <button onClick={() => navigate('/')} className="rounded-2xl bg-primary px-8 py-4 font-extrabold text-black transition hover:bg-primary-dark">
            Try Access Again
          </button>
        </div>
      </div>

      <a href="/admin" className="fixed bottom-4 right-4 z-20 flex h-10 w-10 items-center justify-center rounded-full text-white/60 transition hover:text-white" title="Admin sign-in" aria-label="Admin sign-in">
        <KeyRound className="h-4 w-4" />
      </a>
    </main>
  )
}
