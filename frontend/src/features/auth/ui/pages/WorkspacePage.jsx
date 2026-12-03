import { LogOut, RefreshCw, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router';
import { useAuth } from '../../hook/useAuth.js';
import { PageShell } from '../../../../shared/ui/PageShell.jsx';
import { AuthFeedback } from '../components/AuthFeedback.jsx';
import { ProjectsPanel } from '../../../projects/ui/components/ProjectsPanel.jsx';

export function WorkspacePage() {
  const { user, logout, refreshProfile, busy, pendingOperation, error, notice } = useAuth();
  return (
    <PageShell navigation={
      <button className="btn-secondary !min-h-10" onClick={logout} disabled={busy}>
        <LogOut size={15} />{pendingOperation === 'signOut' ? 'Signing out...' : 'Sign out'}
      </button>
    }>
      <div className="mx-auto w-full max-w-6xl px-6 py-10 sm:px-10 sm:py-16">
        <div className="mb-10 flex flex-col justify-between gap-5 sm:flex-row sm:items-end">
          <div>
            <span className="eyebrow">YOUR PERSONAL WORKSPACE</span>
            <h1 className="mt-4 font-editorial text-4xl tracking-tight sm:text-5xl">A fresh canvas, {user.name.split(' ')[0]}.</h1>
            <p className="mt-3 text-sm text-muted">A little space for the next thing you&apos;ll make.</p>
          </div>
          <span className="inline-flex items-center gap-2 self-start rounded-full border border-line bg-white px-4 py-2 text-xs text-muted">
            <ShieldCheck size={15} className="text-green-800" />You&apos;re signed in
          </span>
        </div>
        <AuthFeedback error={error} notice={notice} />
        <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
          <div className="space-y-4">
            <ProjectsPanel />
            <div className="text-right">
              <Link to="/projects" className="text-xs font-medium text-brand hover:underline">
                Open dedicated projects view
              </Link>
            </div>
          </div>
          <aside className="self-start rounded-xl border border-line bg-white p-7" aria-labelledby="account-title">
            <div className="mb-5 flex h-11 w-11 items-center justify-center rounded-full bg-cream text-lg font-medium text-brand" aria-hidden="true">
              {user.name.slice(0, 1).toUpperCase()}
            </div>
            <h2 id="account-title" className="font-editorial text-2xl">Your account</h2>
            <dl className="mt-6 space-y-5 text-sm">
              <div><dt className="mb-1 text-xs text-muted">Name</dt><dd className="break-words">{user.name}</dd></div>
              <div><dt className="mb-1 text-xs text-muted">Email address</dt><dd className="break-all">{user.email}</dd></div>
              <div><dt className="mb-1 text-xs text-muted">Member since</dt><dd>{new Date(user.createdAt).toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}</dd></div>
            </dl>
            <button className="btn-secondary mt-7 w-full text-xs" onClick={refreshProfile} disabled={busy}>
              <RefreshCw size={14} className={pendingOperation === 'loadProfile' ? 'animate-spin' : ''} />
              {pendingOperation === 'loadProfile' ? 'Refreshing...' : 'Refresh account'}
            </button>
          </aside>
        </div>
      </div>
    </PageShell>
  );
}
