import { useEffect, useState } from 'react'
import { AlertTriangle, ArrowLeft, Fingerprint, KeyRound, LogIn, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Button, Field, TextInput } from './ui'
import { passkeysSupported, postJSON } from '../auth/AuthUI'
import { passkeyLogin } from '../../pages/Login'

/* Gate in front of the admin panel. Admin rights need an admin account plus a second factor
   (see server/middleware/adminGate.js), so this asks for whatever is still missing. */

const linkButton = 'flex w-full items-center justify-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] px-5 py-3 text-sm font-bold text-white/80 transition-all hover:border-white/[0.16] hover:bg-white/[0.08] hover:text-white active:scale-[0.97]'

const reload = () => window.location.reload()

function ErrorNote({ children }) {
  if (!children) return null
  return (
    <div className="flex items-start gap-2 rounded-xl border border-red-500/20 bg-red-500/[0.08] px-3.5 py-2.5 text-xs font-semibold text-red-400">
      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
      {children}
    </div>
  )
}

function Confirm({ methods }) {
  const [recovery, setRecovery] = useState(!methods.includes('totp') && !methods.includes('passkey'))
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const typed = recovery || methods.includes('totp')

  const submit = async e => {
    e.preventDefault()
    setBusy(true); setError('')
    const r = await postJSON('/api/admin/verify', recovery ? { recoveryCode: code } : { code })
    if (r.ok) return reload()
    setBusy(false); setCode('')
    setError(r.data.error || 'That did not work.')
  }

  const passkey = async () => {
    setBusy(true); setError('')
    const r = await passkeyLogin('/admin')
    if (r.ok) return reload()
    setBusy(false)
    if (!r.cancelled) setError(r.error)
  }

  return (
    <div className="flex flex-col gap-4">
      {methods.includes('passkey') && passkeysSupported() && (
        <Button size="lg" variant={typed ? undefined : 'primary'} icon={Fingerprint} disabled={busy} onClick={passkey} className="w-full">Use your passkey</Button>
      )}
      {typed && (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field label={recovery ? 'Recovery code' : 'Code from your authenticator app'}>
            <TextInput autoFocus value={code} onChange={setCode} placeholder={recovery ? 'xxxx-xxxx' : '123456'} autoComplete="one-time-code" inputMode={recovery ? 'text' : 'numeric'} />
          </Field>
          <Button type="submit" size="lg" variant="primary" icon={KeyRound} disabled={busy || !code.trim()} className="w-full">Unlock panel</Button>
        </form>
      )}
      <ErrorNote>{error}</ErrorNote>
      {methods.includes('recovery') && (
        <button type="button" onClick={() => { setRecovery(v => !v); setCode(''); setError('') }} className="text-xs text-white/35 hover:text-white">
          {recovery ? 'Back' : 'Use a recovery code'}
        </button>
      )}
    </div>
  )
}

function FirstSetup({ allowed }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async e => {
    e.preventDefault()
    setBusy(true); setError('')
    const r = await postJSON('/api/login', { password })
    if (r.ok) { window.location.href = '/profile#security'; return }
    setBusy(false)
    setError(r.data.error || 'That did not work.')
  }

  if (allowed) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm leading-relaxed text-white/50">Now set up an authenticator app or a passkey in your profile. You have 30 minutes, then the master password is asked for again.</p>
        <a href="/profile#security" className={linkButton}><ShieldCheck className="h-4 w-4" /> Set up now</a>
      </div>
    )
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <p className="text-sm leading-relaxed text-white/50">Your admin account has no second factor yet. Enter the master password once, then set up an authenticator app or a passkey.</p>
      <Field label="Master password">
        <TextInput type="password" autoFocus value={password} onChange={setPassword} placeholder="••••••••••••" />
      </Field>
      <ErrorNote>{error}</ErrorNote>
      <Button type="submit" size="lg" variant="primary" icon={KeyRound} disabled={busy || !password} className="w-full">Continue</Button>
    </form>
  )
}

export default function LockScreen({ loginUrl, logoutUrl }) {
  const [session, setSession] = useState(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    fetch('/api/admin/session', { credentials: 'same-origin' })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error())))
      .then(setSession)
      .catch(() => setFailed(true))
  }, [])

  let text = 'Restricted area. Sign in with an account that has admin rights.'
  let body = <div className="h-24 animate-pulse rounded-xl bg-white/[0.04]" />
  if (failed) body = <ErrorNote>Could not reach the server.</ErrorNote>
  else if (session && !session.loggedIn) body = <a href={loginUrl} className={linkButton}><LogIn className="h-4 w-4" /> Sign in</a>
  else if (session && !session.adminAccount) {
    text = 'This account has no admin rights.'
    body = <a href={logoutUrl} className={linkButton}>Use another account</a>
  } else if (session && session.methods.length) {
    text = 'Confirm that it is you. The panel then stays open for 12 hours.'
    body = <Confirm methods={session.methods} />
  } else if (session) {
    text = 'One step is missing before you can get in.'
    body = <FirstSetup allowed={session.setupAllowed} />
  }

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#080808] px-5 py-16">
      <div className="pointer-events-none absolute left-1/2 top-0 h-[420px] w-[720px] -translate-x-1/2 rounded-full bg-primary/[0.07] blur-[120px]" />
      <div className="pointer-events-none absolute inset-0 bg-grid opacity-40" />

      <div className="relative w-full max-w-[400px]">
        <Link to="/" className="mb-8 inline-flex items-center gap-2 text-xs font-semibold text-white/30 transition-colors hover:text-white">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to lux client
        </Link>

        <div className="mb-7 flex flex-col items-start gap-3">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl border border-primary/25 bg-primary/10 text-primary">
            <ShieldCheck className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-2xl font-black tracking-tight text-white">Admin panel</h1>
            <p className="mt-1 text-sm leading-relaxed text-white/40">{text}</p>
          </div>
        </div>

        <div className="rounded-2xl border border-white/[0.07] bg-[#0f0f0f] p-6">{body}</div>

        <p className="mt-5 text-center text-[11px] leading-relaxed text-white/20">
          Every action taken in here is written to the audit log.
        </p>
      </div>
    </div>
  )
}
