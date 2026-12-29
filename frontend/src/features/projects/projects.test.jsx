import { StrictMode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { MemoryRouter } from 'react-router';

import { App } from '../../app/App.jsx';
import authReducer from '../auth/state/auth.slice.js';
import projectsReducer from './state/projects.slice.js';
import { createNewProject, fetchProjects, requestProjectPreviewSession } from './state/projects.thunks.js';
import {
  buildFsUrl,
  buildPreviewAuthUrl,
  buildProjectWebSocketUrl,
  fetchProjectFs,
  openProjectWebSocket,
  submitPreviewAuthForm,
} from './api/projects.api.js';

const USER = { id: '507f1f77bcf86cd799439099', name: 'Alex Morgan', email: 'alex@example.com', createdAt: '2026-01-01T00:00:00.000Z' };
const PROJECT = {
  id: 'a07f1f77bcf86cd799439011',
  name: 'Private Portfolio',
  owner: USER.id,
  createdAt: '2026-01-02T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
};

const ok = (data) => ({ ok: true, status: 200, json: async () => ({ success: true, message: 'Success', data }) });
const fail = (status, message, errors = []) => ({ ok: false, status, json: async () => ({ success: false, message, errors }) });

function mountAt(path, fetchImpl) {
  vi.stubGlobal('fetch', fetchImpl);
  const store = configureStore({
    reducer: { auth: authReducer, projects: projectsReducer },
  });
  render(
    <StrictMode>
      <Provider store={store}>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </Provider>
    </StrictMode>
  );
  return store;
}

describe('private preview frontend integration', () => {
  it('owner launches private preview via hidden POST /__auth form for iframe and new tab without leaking tokens', async () => {
    const storage = { setItem: vi.fn(), getItem: vi.fn(), removeItem: vi.fn() };
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('sessionStorage', storage);

    const submittedForms = [];
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function captureSubmit() {
      const inputs = Object.fromEntries(
        Array.from(this.querySelectorAll('input')).map((input) => [input.name, input.value])
      );
      submittedForms.push({
        method: this.method.toUpperCase(),
        action: this.action,
        target: this.target,
        inputs,
      });
    });

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ user: USER, accessToken: 'access-jwt-1' }))
      .mockResolvedValueOnce(ok({ projects: [PROJECT] }))
      .mockResolvedValueOnce(ok({ previewToken: 'preview-jwt-1', expiresIn: 300 }));

    mountAt('/projects', fetchMock);
    const interaction = userEvent.setup();

    await screen.findByText('Private Portfolio');
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/v1/projects',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer access-jwt-1' }),
      })
    );

    await interaction.click(screen.getByRole('button', { name: /Open preview/i }));

    await waitFor(() => expect(submittedForms).toHaveLength(1));
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      `/api/v1/projects/${PROJECT.id}/preview-session`,
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer access-jwt-1' }),
      })
    );

    expect(submittedForms[0]).toEqual({
      method: 'POST',
      action: `http://${PROJECT.id}.preview.example.com/__auth`,
      target: 'private-preview-frame',
      inputs: { token: 'preview-jwt-1', next: '/' },
    });
    expect(submittedForms[0].action).not.toContain('preview-jwt-1');
    expect(screen.getByTitle('Private project preview')).toHaveAttribute('name', 'private-preview-frame');

    await interaction.click(screen.getByRole('button', { name: /New tab/i }));
    await waitFor(() => expect(submittedForms).toHaveLength(2));
    expect(submittedForms[1].target).toBe('_blank');
    expect(storage.setItem).not.toHaveBeenCalled();
  });

  it('distinguishes invalid-name and in-flight states on the create project button', async () => {
    let resolveCreate;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ user: USER, accessToken: 'access-jwt-1' }))
      .mockResolvedValueOnce(ok({ projects: [] }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveCreate = resolve; }));

    mountAt('/projects', fetchMock);
    const interaction = userEvent.setup();
    await screen.findByText(/No projects yet/i);

    const button = screen.getByRole('button', { name: /Create project/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'false');
    expect(button).toHaveAttribute('title', 'Enter a project name (at least 2 characters)');

    await interaction.type(screen.getByLabelText('Project name'), 'Demo');
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('title');

    await interaction.click(button);
    expect(await screen.findByRole('button', { name: /Creating/i })).toHaveAttribute('aria-busy', 'true');

    await act(async () => resolveCreate({
      ok: true,
      status: 201,
      json: async () => ({ success: true, message: 'Project created', data: { project: { ...PROJECT, name: 'Demo' } } }),
    }));
    expect(await screen.findByText('Demo')).toBeInTheDocument();
  });

  it('blocks preview launch and shows error when another user lacks ownership (403)', async () => {
    const submitSpy = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ user: USER, accessToken: 'other-user-jwt' }))
      .mockResolvedValueOnce(ok({ projects: [PROJECT] }))
      .mockResolvedValueOnce(fail(403, 'Access denied'));

    mountAt('/projects', fetchMock);
    const interaction = userEvent.setup();

    await screen.findByText('Private Portfolio');
    await interaction.click(screen.getByRole('button', { name: /Open preview/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Access denied');
    expect(submitSpy).not.toHaveBeenCalled();
    expect(screen.queryByTitle('Private project preview')).not.toBeInTheDocument();
  });

  it('sends FS API requests with Authorization Bearer header and handles expired 401 responses', async () => {
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ user: USER, accessToken: 'access-jwt-1' }))
      .mockResolvedValueOnce(ok({ projects: [PROJECT] }))
      .mockResolvedValueOnce(ok({ previewToken: 'preview-jwt-fs', expiresIn: 300 }))
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => 'Hello from FS' })
      .mockResolvedValueOnce({ ok: false, status: 401, text: async () => 'Expired preview token' });

    const store = mountAt('/projects', fetchMock);
    const interaction = userEvent.setup();

    await screen.findByText('Private Portfolio');
    await interaction.click(screen.getByRole('button', { name: /Check FS/i }));

    expect(await screen.findByTestId('fs-output')).toHaveTextContent('200: Hello from FS');
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      `http://${PROJECT.id}.fs.example.com/`,
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'Bearer preview-jwt-fs' }),
      })
    );
    expect(fetchMock.mock.calls[3][0]).not.toContain('preview-jwt-fs');

    // Second FS call returns 401 -> clears cached session and displays error.
    await interaction.click(screen.getByRole('button', { name: /Check FS/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Preview session expired');
    expect(store.getState().projects.previewSessions[PROJECT.id]).toBeUndefined();
  });

  it('waits for authenticated preview load (ignoring about:blank) before enabling Connect WS', async () => {
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    const createdSockets = [];
    class FakeWebSocket {
      constructor(url, protocols) {
        this.url = url;
        this.protocols = protocols;
        createdSockets.push(this);
      }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);

    let resolveSession;
    const sessionPromise = new Promise((resolve) => { resolveSession = resolve; });

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ user: USER, accessToken: 'access-jwt-1' }))
      .mockResolvedValueOnce(ok({ projects: [PROJECT] }))
      .mockReturnValueOnce(sessionPromise);

    mountAt('/projects', fetchMock);
    const interaction = userEvent.setup();

    await screen.findByText('Private Portfolio');
    const wsButton = screen.getByRole('button', { name: /Connect WS/i });
    expect(wsButton).toBeDisabled();

    // Clicking Open preview mounts the iframe at about:blank while /preview-session is in flight.
    await interaction.click(screen.getByRole('button', { name: /Open preview/i }));
    const iframe = screen.getByTitle('Private project preview');

    // Initial about:blank load before /__auth submission must NOT enable Connect WS.
    fireEvent.load(iframe);
    expect(wsButton).toBeDisabled();

    // Complete /preview-session and /__auth submission, but Connect WS stays disabled until load completes.
    await act(async () => {
      resolveSession(ok({ previewToken: 'preview-jwt-ws', expiresIn: 300 }));
    });
    await waitFor(() => expect(iframe).toHaveAttribute('data-auth-submitted', 'true'));
    expect(wsButton).toBeDisabled();

    // Explicit src="about:blank" load is still ignored even after submission.
    iframe.setAttribute('src', 'about:blank');
    fireEvent.load(iframe);
    expect(wsButton).toBeDisabled();
    iframe.removeAttribute('src');

    // Authenticated preview navigation load enables Connect WS.
    fireEvent.load(iframe);
    await waitFor(() => expect(wsButton).toBeEnabled());

    await interaction.click(wsButton);
    expect(createdSockets).toHaveLength(1);
    expect(createdSockets[0].url).toBe(`ws://${PROJECT.id}.preview.example.com/ws`);
    expect(createdSockets[0].protocols).toBeUndefined();

    createdSockets[0].onopen();
    expect(await screen.findByTestId('ws-status')).toHaveTextContent('WebSocket status: connected');
  });

  it('sanitizes redirect paths and builds preview/fs/ws URLs without tokens', async () => {
    expect(buildPreviewAuthUrl(PROJECT.id, 'preview')).toBe(`http://${PROJECT.id}.preview.example.com/__auth`);
    expect(buildFsUrl(PROJECT.id, '/files?path=a.js')).toBe(`http://${PROJECT.id}.fs.example.com/files?path=a.js`);
    expect(buildProjectWebSocketUrl(PROJECT.id, '/ws', 'preview')).toBe(`ws://${PROJECT.id}.preview.example.com/ws`);

    const submitSpy = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function () {
      const nextValue = this.querySelector('input[name="next"]').value;
      expect(nextValue).toBe('/');
    });
    submitPreviewAuthForm({
      action: buildPreviewAuthUrl(PROJECT.id, 'preview'),
      token: 'tok',
      next: 'https://evil.com',
    });
    expect(submitSpy).toHaveBeenCalledTimes(1);

    await expect(fetchProjectFs({ projectId: PROJECT.id, previewToken: '' })).rejects.toThrow();
    expect(() => openProjectWebSocket({ projectId: PROJECT.id, WebSocketImpl: null })).toThrow();
  });

  it('updates central Redux auth.accessToken on 401 refresh and avoids duplicate refresh requests', async () => {
    const fetchMock = vi.fn(async (url, init = {}) => {
      const authHeader = init.headers?.Authorization;
      if (url === '/api/v1/auth/refresh') {
        return ok({ user: USER, accessToken: 'fresh-access-jwt' });
      }
      if (url === '/api/v1/projects' && init.method === 'GET') {
        return authHeader === 'Bearer fresh-access-jwt'
          ? ok({ projects: [PROJECT] })
          : fail(401, 'Expired token');
      }
      if (url === '/api/v1/projects' && init.method === 'POST') {
        return authHeader === 'Bearer fresh-access-jwt'
          ? ok({ project: { ...PROJECT, id: 'b08f1f77bcf86cd799439012', name: 'New Site' } })
          : fail(401, 'Expired token');
      }
      if (url === `/api/v1/projects/${PROJECT.id}/preview-session`) {
        return authHeader === 'Bearer fresh-access-jwt'
          ? ok({ previewToken: 'preview-after-refresh', expiresIn: 300 })
          : fail(401, 'Expired token');
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const store = configureStore({
      reducer: { auth: authReducer, projects: projectsReducer },
      preloadedState: {
        auth: {
          user: USER,
          accessToken: 'expired-access-jwt',
          sessionStatus: 'authenticated',
          pendingOperation: null,
          error: null,
          notice: null,
        },
      },
    });

    // Run two 401-triggering thunks concurrently: only one /refresh call should occur.
    await Promise.all([
      store.dispatch(fetchProjects()).unwrap(),
      store.dispatch(requestProjectPreviewSession(PROJECT.id)).unwrap(),
    ]);

    expect(store.getState().auth.accessToken).toBe('fresh-access-jwt');
    const refreshCalls = fetchMock.mock.calls.filter(([u]) => u === '/api/v1/auth/refresh');
    expect(refreshCalls).toHaveLength(1);

    // Subsequent API call uses the updated Redux token directly with no extra /refresh.
    await store.dispatch(createNewProject('New Site')).unwrap();
    expect(fetchMock.mock.calls.filter(([u]) => u === '/api/v1/auth/refresh')).toHaveLength(1);
    const createCall = fetchMock.mock.calls.find(([u, i]) => u === '/api/v1/projects' && i?.method === 'POST');
    expect(createCall[1].headers.Authorization).toBe('Bearer fresh-access-jwt');
  });

  it('resets WebSocket readiness when switching between projects', async () => {
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});
    const PROJECT_B = { ...PROJECT, id: 'b08f1f77bcf86cd799439012', name: 'Second App' };

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ user: USER, accessToken: 'access-jwt-1' }))
      .mockResolvedValueOnce(ok({ projects: [PROJECT, PROJECT_B] }))
      .mockResolvedValueOnce(ok({ previewToken: 'preview-jwt-a', expiresIn: 300 }))
      .mockResolvedValueOnce(ok({ previewToken: 'preview-jwt-b', expiresIn: 300 }));

    mountAt('/projects', fetchMock);
    const interaction = userEvent.setup();

    await screen.findByText('Private Portfolio');
    const openButtons = screen.getAllByRole('button', { name: /Open preview/i });
    const wsButtons = screen.getAllByRole('button', { name: /Connect WS/i });

    await interaction.click(openButtons[0]);
    const iframe = screen.getByTitle('Private project preview');
    await waitFor(() => expect(iframe).toHaveAttribute('data-auth-submitted', 'true'));
    fireEvent.load(iframe);
    await waitFor(() => expect(wsButtons[0]).toBeEnabled());

    // Switching to Project B must immediately reset Project A's WS readiness.
    await interaction.click(openButtons[1]);
    expect(wsButtons[0]).toBeDisabled();
    expect(wsButtons[1]).toBeDisabled();

    await waitFor(() => expect(iframe).toHaveAttribute('data-auth-submitted', 'true'));
    fireEvent.load(iframe);
    await waitFor(() => expect(wsButtons[1]).toBeEnabled());
    expect(wsButtons[0]).toBeDisabled();
  });

  it('shows expired-session state without reloading iframe, disables WS, and obtains fresh session on relaunch', async () => {
    const submitSpy = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {});

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(ok({ user: USER, accessToken: 'access-jwt-1' }))
      .mockResolvedValueOnce(ok({ projects: [PROJECT] }))
      .mockResolvedValueOnce(ok({ previewToken: 'preview-short', expiresIn: 0.05 }))
      .mockResolvedValueOnce(ok({ previewToken: 'preview-fresh', expiresIn: 300 }));

    const store = mountAt('/projects', fetchMock);
    const interaction = userEvent.setup();

    await screen.findByText('Private Portfolio');
    await interaction.click(screen.getByRole('button', { name: /Open preview/i }));

    const iframe = screen.getByTitle('Private project preview');
    await waitFor(() => expect(iframe).toHaveAttribute('data-auth-submitted', 'true'));
    fireEvent.load(iframe);
    await waitFor(() => expect(screen.getByRole('button', { name: /Connect WS/i })).toBeEnabled());
    expect(submitSpy).toHaveBeenCalledTimes(1);

    // Wait for natural expiration without reloading the iframe.
    await screen.findByText('Preview session expired');
    expect(screen.getByRole('button', { name: /Connect WS/i })).toBeDisabled();
    expect(submitSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByTitle('Private project preview')).toBe(iframe);
    expect(store.getState().projects.previewSessions[PROJECT.id]).toBeUndefined();

    // Clicking Relaunch preview requests a fresh preview session and re-enables WS after navigation load.
    const relaunchButtons = screen.getAllByRole('button', { name: /Relaunch preview/i });
    await interaction.click(relaunchButtons[0]);

    await waitFor(() => expect(submitSpy).toHaveBeenCalledTimes(2));
    expect(store.getState().projects.previewSessions[PROJECT.id].previewToken).toBe('preview-fresh');
    await waitFor(() => expect(iframe).toHaveAttribute('data-auth-submitted', 'true'));
    fireEvent.load(iframe);
    await waitFor(() => expect(screen.getByRole('button', { name: /Connect WS/i })).toBeEnabled());
  });
});
