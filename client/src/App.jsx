import { BrowserRouter, Navigate, Route, Routes, useParams } from 'react-router-dom'
import ScrollManager from './components/ScrollManager'
import { ThemeSync } from './hooks/useTheme'
import AdminPanel from './pages/AdminPanel'
import AnalyticsOptOut from './pages/AnalyticsOptOut'
import AuthorizeDevice from './pages/AuthorizeDevice'
import LinkDevice from './pages/LinkDevice'
import Redeem from './pages/Redeem'
import Creator from './pages/Creator'
import Leaderboard from './pages/Leaderboard'
import Capes from './pages/Capes'
import { lazy, Suspense } from 'react'
import Changelog from './pages/Changelog'
import CodePreview from './pages/CodePreview'
import Dashboard from './pages/Dashboard'
import DeveloperHome from './pages/DeveloperHome'
import DeveloperProfile from './pages/DeveloperProfile'
import Docs from './pages/Docs'
import DocsExtension from './pages/DocsExtension'
import DocsLauncher from './pages/DocsLauncher'
import ExtensionDetail from './pages/ExtensionDetail'
import Extensions from './pages/Extensions'
import Imprint from './pages/Imprint'
import LandingPage from './pages/LandingPage'
import LuxClientMod from './pages/LuxClientMod'
import LuxLauncher from './pages/LuxLauncher'
import Maintenance from './pages/Maintenance'
import Login from './pages/Login'
import Register from './pages/Register'
import { ForgotPassword, ResetPassword, VerifyEmail } from './pages/AccountEmailPages'
import Privacy from './pages/Privacy'
import Profile from './pages/Profile'
import ProjectEditor from './pages/ProjectEditor'

// Publishing moved under /developer, but the old URLs are in bookmarks, emails
// and older builds of the launcher, so they keep working as redirects.
function RedirectToEditor() {
  const { id } = useParams()
  return <Navigate to={`/developer/projects/${id}/edit`} replace />
}

// three.js nur laden, wenn jemand eine Cape- oder die Partnerseite öffnet
const Partners = lazy(() => import('./pages/Partners'))
const PartnerPage = lazy(() => import('./pages/Partners').then(m => ({ default: m.PartnerPage })))
const CapeDetail = lazy(() => import('./pages/CapeDetail'))

export default function App() {
  return (
    <BrowserRouter>
      <ThemeSync />
      <ScrollManager />
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/extensions" element={<Extensions />} />
        <Route path="/extensions/:id" element={<ExtensionDetail />} />
        <Route path="/client" element={<LuxClientMod />} />
        <Route path="/launcher" element={<LuxLauncher />} />
        <Route path="/mod" element={<Navigate to="/client" replace />} />
        <Route path="/capes" element={<Capes />} />
        <Route path="/redeem" element={<Redeem />} />
        <Route path="/creator" element={<Creator />} />
        <Route path="/creator/:section" element={<Creator />} />
        <Route path="/partners" element={<Suspense fallback={null}><Partners /></Suspense>} />
        <Route path="/partners/:name" element={<Suspense fallback={null}><PartnerPage /></Suspense>} />
        <Route path="/leaderboard" element={<Leaderboard />} />
        <Route path="/capes/:id" element={<Suspense fallback={null}><CapeDetail /></Suspense>} />
        <Route path="/dashboard" element={<Dashboard />} />

        {/* Developer area */}
        <Route path="/developer" element={<Navigate to="/developer/home" replace />} />
        <Route path="/developer/home" element={<DeveloperHome />} />
        <Route path="/developer/projects/new/extension" element={<ProjectEditor type="extension" />} />
        <Route path="/developer/projects/new/theme" element={<ProjectEditor type="theme" />} />
        <Route path="/developer/projects/:id/edit" element={<ProjectEditor />} />

        {/* Legacy publishing URLs */}
        <Route path="/extensions/create" element={<Navigate to="/developer/projects/new/extension" replace />} />
        <Route path="/themes/create" element={<Navigate to="/developer/projects/new/theme" replace />} />
        <Route path="/extensions/:id/edit" element={<RedirectToEditor />} />

        <Route path="/u/:username" element={<DeveloperProfile />} />
        <Route path="/profile" element={<Profile />} />
        <Route path="/admin" element={<AdminPanel />} />
        <Route path="/docs" element={<Docs />} />
        <Route path="/docs/launcher" element={<DocsLauncher />} />
        <Route path="/docs/extension" element={<DocsExtension />} />
        <Route path="/changelog" element={<Changelog />} />
        {/* The website modpack builder was removed; codes are made in the launcher. */}
        <Route path="/modpack" element={<Navigate to="/code" replace />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route path="/signup" element={<Navigate to="/register" replace />} />
        <Route path="/verify-email" element={<VerifyEmail />} />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route path="/code" element={<CodePreview />} />
        <Route path="/code/:code" element={<CodePreview />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/imprint" element={<Imprint />} />
        <Route path="/maintenance" element={<Maintenance />} />
        <Route path="/opt-out" element={<AnalyticsOptOut />} />
        <Route path="/authorize-device" element={<AuthorizeDevice />} />
        <Route path="/link" element={<LinkDevice />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}
