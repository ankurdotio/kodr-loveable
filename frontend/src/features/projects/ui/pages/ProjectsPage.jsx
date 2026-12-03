import { Link } from 'react-router';
import { ArrowLeft, LogOut } from 'lucide-react';
import { useAuth } from '../../../auth/hook/useAuth.js';
import { PageShell } from '../../../../shared/ui/PageShell.jsx';
import { ProjectsPanel } from '../components/ProjectsPanel.jsx';

export function ProjectsPage() {
  const { logout, busy, pendingOperation } = useAuth();
  return (
    <PageShell navigation={
      <div className="flex items-center gap-3">
        <Link to="/workspace" className="btn-secondary !min-h-10 text-xs">
          <ArrowLeft size={14} /> Workspace
        </Link>
        <button className="btn-secondary !min-h-10" onClick={logout} disabled={busy}>
          <LogOut size={15} />{pendingOperation === 'signOut' ? 'Signing out...' : 'Sign out'}
        </button>
      </div>
    }>
      <div className="mx-auto w-full max-w-5xl px-6 py-10 sm:px-10">
        <ProjectsPanel autoLoad />
      </div>
    </PageShell>
  );
}
