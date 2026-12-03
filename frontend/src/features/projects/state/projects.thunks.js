import { createAsyncThunk } from '@reduxjs/toolkit';
import { continueWithoutSession, sessionRefreshed } from '../../auth/state/auth.slice.js';
import { refreshAuthSession } from '../../auth/state/auth.thunks.js';
import { projectsApi } from '../api/projects.api.js';

function failure(error) {
  return { message: error.message, status: error.status || 0, errors: error.errors || [] };
}

async function withAccessToken(getState, dispatch, operation) {
  const accessToken = getState().auth?.accessToken;
  try {
    return await operation(accessToken);
  } catch (error) {
    if (error.status !== 401) throw error;
    try {
      const refreshed = await refreshAuthSession();
      dispatch(sessionRefreshed(refreshed));
      return await operation(refreshed.accessToken);
    } catch (refreshError) {
      if (refreshError.status === 401) {
        dispatch(continueWithoutSession());
      }
      throw refreshError;
    }
  }
}

export const fetchProjects = createAsyncThunk('projects/fetchProjects', async (_, { getState, dispatch, rejectWithValue }) => {
  try {
    return await withAccessToken(getState, dispatch, (token) => projectsApi.list(token));
  } catch (error) {
    return rejectWithValue(failure(error));
  }
}, {
  condition: (_, { getState }) => getState().projects?.pendingOperation !== 'fetchProjects',
});

export const createNewProject = createAsyncThunk('projects/createNewProject', async (name, { getState, dispatch, rejectWithValue }) => {
  try {
    return await withAccessToken(getState, dispatch, (token) => projectsApi.create(name, token));
  } catch (error) {
    return rejectWithValue(failure(error));
  }
});

export const requestProjectPreviewSession = createAsyncThunk(
  'projects/requestPreviewSession',
  async (projectId, { getState, dispatch, rejectWithValue }) => {
    try {
      const session = await withAccessToken(
        getState,
        dispatch,
        (token) => projectsApi.createPreviewSession(projectId, token)
      );
      return {
        projectId,
        previewToken: session.previewToken,
        expiresIn: session.expiresIn,
        expiresAt: Date.now() + (session.expiresIn * 1000),
      };
    } catch (error) {
      return rejectWithValue(failure(error));
    }
  }
);
