import { useEffect } from 'react';
import { Link, Route, Routes } from 'react-router';
import { useAuth } from '../features/auth/hook/useAuth.js';
import { LandingPage } from '../features/auth/ui/pages/LandingPage.jsx';
import { AuthPage } from '../features/auth/ui/pages/AuthPage.jsx';
import { WorkspacePage } from '../features/auth/ui/pages/WorkspacePage.jsx';
import { ProjectsPage } from '../features/projects/ui/pages/ProjectsPage.jsx';
import { RequireAuth } from '../features/auth/ui/components/RequireAuth.jsx';
import { SessionBoundary } from '../features/auth/ui/components/SessionBoundary.jsx';
import { PageShell } from '../shared/ui/PageShell.jsx';

export function App() {
  const { restore } = useAuth();
  useEffect(() => { restore(); }, [restore]);
  return (
    <SessionBoundary>
      <Routes>
        <Route path="/" element={<LandingPage />} />
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/register" element={<AuthPage mode="register" />} />
        <Route path="/workspace" element={<RequireAuth><WorkspacePage /></RequireAuth>} />
        <Route path="/projects" element={<RequireAuth><ProjectsPage /></RequireAuth>} />
        <Route path="*" element={
          <PageShell><div className="my-auto px-6 text-center"><h1 className="font-editorial text-4xl">This page is a blank canvas.</h1><p className="my-5 text-muted">The page you&apos;re looking for doesn&apos;t exist.</p><Link className="btn-primary" to="/">Back to home</Link></div></PageShell>
        } />
      </Routes>
    </SessionBoundary>
  );
}
