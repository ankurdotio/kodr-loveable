import { useCallback } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import {
  buildPreviewAuthUrl,
  fetchProjectFs,
  openProjectWebSocket,
  submitPreviewAuthForm,
} from '../api/projects.api.js';
import {
  clearProjectsFeedback,
  expirePreviewSession,
  initialProjectsState,
  setPreviewError,
} from '../state/projects.slice.js';
import {
  createNewProject,
  fetchProjects,
  requestProjectPreviewSession,
} from '../state/projects.thunks.js';

export function useProjects() {
  const dispatch = useDispatch();
  const projects = useSelector((state) => state.projects) ?? initialProjectsState;

  const loadProjects = useCallback(() => dispatch(fetchProjects()), [dispatch]);
  const createProject = useCallback((name) => dispatch(createNewProject(name)), [dispatch]);
  const markSessionExpired = useCallback((projectId) => dispatch(expirePreviewSession(projectId)), [dispatch]);

  const ensurePreviewSession = useCallback(async (projectId, { forceRefresh = false } = {}) => {
    const existing = projects.previewSessions[projectId];
    if (!forceRefresh && existing && existing.expiresAt > Date.now() + 5000) {
      return existing;
    }
    if (existing) {
      dispatch(expirePreviewSession(projectId));
    }
    return dispatch(requestProjectPreviewSession(projectId)).unwrap();
  }, [dispatch, projects.previewSessions]);

  const openPrivatePreview = useCallback(async (projectId, { next = '/', target, domainType = 'preview', forceRefresh = false } = {}) => {
    const session = await ensurePreviewSession(projectId, { forceRefresh });
    submitPreviewAuthForm({
      action: buildPreviewAuthUrl(projectId, domainType),
      token: session.previewToken,
      next,
      target,
    });
    return session;
  }, [ensurePreviewSession]);

  const callProjectFs = useCallback(async (projectId, options = {}) => {
    const session = await ensurePreviewSession(projectId);
    const response = await fetchProjectFs({
      projectId,
      ...options,
      previewToken: session.previewToken,
    });

    if (response.status === 401 || response.status === 403) {
      dispatch(expirePreviewSession(projectId));
      const message = response.status === 403
        ? 'Access denied to this project file system.'
        : 'Preview session expired. Please relaunch the preview.';
      dispatch(setPreviewError(message));
      throw new Error(message);
    }

    return response;
  }, [dispatch, ensurePreviewSession]);

  const connectProjectSocket = useCallback(async (projectId, { path = '/', domainType = 'preview', WebSocketImpl } = {}) => {
    const session = projects.previewSessions[projectId];
    if (!session || session.expiresAt <= Date.now()) {
      dispatch(expirePreviewSession(projectId));
      const message = 'Preview session has expired. Relaunch preview to connect WebSocket.';
      dispatch(setPreviewError(message));
      throw new Error(message);
    }

    return openProjectWebSocket({
      projectId,
      path,
      domainType,
      WebSocketImpl,
    });
  }, [dispatch, projects.previewSessions]);

  return {
    ...projects,
    busy: projects.pendingOperation !== null,
    loadProjects,
    createProject,
    openPrivatePreview,
    callProjectFs,
    connectProjectSocket,
    markSessionExpired,
    reportPreviewError: useCallback((message) => dispatch(setPreviewError(message)), [dispatch]),
    clearFeedback: useCallback(() => dispatch(clearProjectsFeedback()), [dispatch]),
  };
}
