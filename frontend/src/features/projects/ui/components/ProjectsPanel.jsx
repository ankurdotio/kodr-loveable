import { useEffect, useState } from 'react';
import { ExternalLink, FolderPlus, Globe, HardDrive, Play, RefreshCw, RotateCcw, Wifi } from 'lucide-react';
import { AuthFeedback } from '../../../auth/ui/components/AuthFeedback.jsx';
import { useProjects } from '../../hook/useProjects.js';

function isAboutBlankDocument(iframe) {
  if (!iframe) return true;
  if (iframe.getAttribute('src') === 'about:blank') return true;
  try {
    return iframe.contentWindow?.location?.href === 'about:blank';
  } catch {
    // Cross-origin SecurityError confirms navigation moved to the preview origin.
    return false;
  }
}

export function ProjectsPanel({ autoLoad = false }) {
  const {
    items,
    status,
    loaded,
    busy,
    pendingOperation,
    previewSessions,
    expiredProjects,
    error,
    notice,
    loadProjects,
    createProject,
    openPrivatePreview,
    callProjectFs,
    connectProjectSocket,
    markSessionExpired,
    reportPreviewError,
  } = useProjects();

  const [name, setName] = useState('');
  const [activeIframeProjectId, setActiveIframeProjectId] = useState(null);
  const [readyProjectId, setReadyProjectId] = useState(null);
  const [navState, setNavState] = useState({ projectId: null, phase: 'idle' });
  const [now, setNow] = useState(() => Date.now());
  const [fsOutput, setFsOutput] = useState(null);
  const [wsStatus, setWsStatus] = useState('idle');

  useEffect(() => {
    if (autoLoad && status === 'idle') {
      loadProjects();
    }
  }, [autoLoad, status, loadProjects]);

  // Schedule an exact timeout for the earliest active preview session expiration.
  useEffect(() => {
    const currentTime = Date.now();
    const expiredIds = [];
    let nextExpiryDelay = Infinity;

    for (const [projectId, session] of Object.entries(previewSessions)) {
      const remaining = session.expiresAt - currentTime;
      if (remaining <= 0) {
        expiredIds.push(projectId);
      } else if (remaining < nextExpiryDelay) {
        nextExpiryDelay = remaining;
      }
    }

    if (expiredIds.length > 0) {
      for (const projectId of expiredIds) {
        markSessionExpired(projectId);
        if (readyProjectId === projectId) setReadyProjectId(null);
      }
      setNow(currentTime);
      return undefined;
    }

    if (!Number.isFinite(nextExpiryDelay)) return undefined;

    const timer = setTimeout(() => {
      const expiredAt = Date.now();
      setNow(expiredAt);
      for (const [projectId, session] of Object.entries(previewSessions)) {
        if (session.expiresAt <= expiredAt) {
          markSessionExpired(projectId);
          if (readyProjectId === projectId) setReadyProjectId(null);
        }
      }
    }, nextExpiryDelay);

    return () => clearTimeout(timer);
  }, [previewSessions, readyProjectId, markSessionExpired]);

  async function handleCreate(event) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    try {
      await createProject(trimmed).unwrap();
      setName('');
    } catch {
      // Redux slice records the failure state for display.
    }
  }

  async function handleLaunchIframe(projectId, { forceRefresh = false } = {}) {
    setReadyProjectId(null);
    setWsStatus('idle');
    setActiveIframeProjectId(projectId);
    setNavState({ projectId, phase: 'submitting' });
    try {
      await openPrivatePreview(projectId, {
        target: 'private-preview-frame',
        next: '/',
        forceRefresh,
      });
      setNavState({ projectId, phase: 'awaiting_navigation' });
    } catch {
      setNavState({ projectId: null, phase: 'error' });
      setReadyProjectId(null);
      setActiveIframeProjectId(null);
    }
  }

  function handleIframeLoad(event) {
    if (navState.phase !== 'awaiting_navigation' || navState.projectId !== activeIframeProjectId) {
      return;
    }
    const iframe = event.currentTarget;
    if (iframe.getAttribute('src') === 'about:blank') {
      return;
    }
    // Only ignore about:blank when it was not triggered after our /__auth form submission in test DOMs.
    if (isAboutBlankDocument(iframe) && iframe.dataset.authSubmitted !== 'true') {
      return;
    }
    setNavState({ projectId: activeIframeProjectId, phase: 'ready' });
    setReadyProjectId(activeIframeProjectId);
  }

  async function handleLaunchNewTab(projectId) {
    try {
      await openPrivatePreview(projectId, { target: '_blank', next: '/' });
    } catch {
      // Failure state is captured in Redux.
    }
  }

  async function handleCheckFs(projectId) {
    setFsOutput(null);
    try {
      const response = await callProjectFs(projectId, { path: '/' });
      const text = await response.text();
      setFsOutput(`${response.status}: ${text}`);
    } catch (err) {
      setReadyProjectId((prev) => (prev === projectId ? null : prev));
      setFsOutput(err.message);
    }
  }

  async function handleConnectWs(projectId) {
    if (readyProjectId !== projectId) return;
    setWsStatus('connecting');
    try {
      const socket = await connectProjectSocket(projectId, { path: '/ws', domainType: 'preview' });
      socket.onopen = () => setWsStatus('connected');
      socket.onerror = () => {
        setWsStatus('error');
        setReadyProjectId(null);
        markSessionExpired(projectId);
        reportPreviewError('WebSocket authentication failed or expired. Relaunch the preview.');
      };
      socket.onclose = () => setWsStatus((prev) => (prev === 'error' ? 'error' : 'closed'));
    } catch {
      setReadyProjectId(null);
      setWsStatus('error');
    }
  }

  const activeExpired = Boolean(
    activeIframeProjectId &&
    (expiredProjects[activeIframeProjectId] ||
      (previewSessions[activeIframeProjectId] && previewSessions[activeIframeProjectId].expiresAt <= now))
  );

  return (
    <section className="rounded-xl border border-line bg-white p-6 sm:p-8" aria-labelledby="projects-title">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="projects-title" className="font-editorial text-3xl">Your private projects</h2>
          <p className="mt-1 text-xs text-muted">Previews and file-system access require an owner-verified session.</p>
        </div>
        <button type="button" className="btn-secondary !min-h-10 text-xs" onClick={loadProjects} disabled={busy}>
          <RefreshCw size={14} className={pendingOperation === 'fetchProjects' ? 'animate-spin' : ''} />
          {pendingOperation === 'fetchProjects' ? 'Loading...' : loaded ? 'Refresh projects' : 'Load projects'}
        </button>
      </div>

      <AuthFeedback error={error} notice={notice} />

      <form onSubmit={handleCreate} className="mb-6 flex flex-col gap-3 sm:flex-row">
        <label htmlFor="project-name-input" className="sr-only">Project name</label>
        <input
          id="project-name-input"
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="New project name (2-80 chars)"
          minLength={2}
          maxLength={80}
          className="flex-1 rounded-lg border border-line bg-cream/40 px-4 py-2.5 text-sm outline-none focus:border-brand"
        />
        <button
          type="submit"
          className="btn-primary !min-h-10 px-5 text-xs"
          disabled={busy || name.trim().length < 2}
          aria-busy={pendingOperation === 'createNewProject'}
          title={name.trim().length < 2 ? 'Enter a project name (at least 2 characters)' : undefined}
        >
          <FolderPlus size={15} /> {pendingOperation === 'createNewProject' ? 'Creating...' : 'Create project'}
        </button>
      </form>

      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-line px-4 py-8 text-center text-sm text-muted">
          {loaded ? 'No projects yet. Create one above to launch a private preview.' : 'Load or create a project to manage private previews.'}
        </p>
      ) : (
        <ul className="space-y-3">
          {items.map((project) => {
            const session = previewSessions[project.id];
            const isExpired = Boolean(expiredProjects[project.id]) || Boolean(session && session.expiresAt <= now);
            const sessionActive = Boolean(session && !isExpired && session.expiresAt > now);
            const wsReady = sessionActive && readyProjectId === project.id;

            return (
              <li key={project.id} className="flex flex-col justify-between gap-4 rounded-lg border border-line p-4 sm:flex-row sm:items-center">
                <div>
                  <p className="font-medium">{project.name}</p>
                  <p className="mt-0.5 text-xs text-muted">ID: {project.id}</p>
                  {isExpired && (
                    <p className="mt-1 text-xs font-medium text-red-700" role="status">
                      Preview session expired
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {isExpired ? (
                    <button
                      type="button"
                      className="btn-primary !min-h-9 px-3 text-xs"
                      onClick={() => handleLaunchIframe(project.id, { forceRefresh: true })}
                      disabled={busy}
                    >
                      <RotateCcw size={13} /> Relaunch preview
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn-primary !min-h-9 px-3 text-xs"
                      onClick={() => handleLaunchIframe(project.id)}
                      disabled={busy}
                    >
                      <Play size={13} /> Open preview
                    </button>
                  )}
                  <button type="button" className="btn-secondary !min-h-9 px-3 text-xs" onClick={() => handleLaunchNewTab(project.id)} disabled={busy}>
                    <ExternalLink size={13} /> New tab
                  </button>
                  <button type="button" className="btn-secondary !min-h-9 px-3 text-xs" onClick={() => handleCheckFs(project.id)} disabled={busy}>
                    <HardDrive size={13} /> Check FS
                  </button>
                  <button type="button" className="btn-secondary !min-h-9 px-3 text-xs" onClick={() => handleConnectWs(project.id)} disabled={busy || !wsReady}>
                    <Wifi size={13} /> Connect WS
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {fsOutput && (
        <p className="mt-4 rounded-lg border border-line bg-cream/40 px-4 py-2 text-xs text-muted" data-testid="fs-output">
          FS response: {fsOutput}
        </p>
      )}

      {wsStatus !== 'idle' && (
        <p className="mt-2 text-xs text-muted" data-testid="ws-status">
          WebSocket status: {wsStatus}
        </p>
      )}

      {activeIframeProjectId && (
        <div className="mt-6 overflow-hidden rounded-lg border border-line">
          <div className="flex items-center justify-between gap-2 border-b border-line bg-cream/50 px-4 py-2 text-xs text-muted">
            <span className="flex items-center gap-2">
              <Globe size={14} /> Private Preview ({activeIframeProjectId})
            </span>
            {activeExpired && (
              <button
                type="button"
                className="font-medium text-brand hover:underline"
                onClick={() => handleLaunchIframe(activeIframeProjectId, { forceRefresh: true })}
                disabled={busy}
              >
                Relaunch preview
              </button>
            )}
          </div>
          <iframe
            name="private-preview-frame"
            title="Private project preview"
            data-auth-submitted={navState.phase === 'awaiting_navigation' || navState.phase === 'ready' ? 'true' : 'false'}
            className="h-96 w-full bg-white"
            onLoad={handleIframeLoad}
            onError={() => {
              setReadyProjectId(null);
              reportPreviewError('Failed to load the private preview.');
            }}
          />
        </div>
      )}
    </section>
  );
}
