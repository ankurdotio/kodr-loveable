import { createAsyncThunk } from '@reduxjs/toolkit';
import { authApi } from '../api/auth.api.js';

function failure(error) {
  return { message: error.message, status: error.status || 0, errors: error.errors || [] };
}

let inflightRefresh = null;

/** Deduplicates concurrent refresh-token requests so parallel 401 retries never race rotation. */
export function refreshAuthSession() {
  if (!inflightRefresh) {
    inflightRefresh = authApi.refresh().finally(() => {
      inflightRefresh = null;
    });
  }
  return inflightRefresh;
}

export const restoreSession = createAsyncThunk('auth/restoreSession', async (_, { rejectWithValue }) => {
  try {
    return await authApi.refresh();
  } catch (error) {
    // No cookie or an expired/revoked session is an expected anonymous visit.
    if (error.status === 401) return null;
    return rejectWithValue(failure(error));
  }
}, {
  condition: (_, { getState }) => ['idle', 'error'].includes(getState().auth.sessionStatus),
});

export const signIn = createAsyncThunk('auth/signIn', async (input, { rejectWithValue }) => {
  try {
    return await authApi.login(input);
  } catch (error) {
    return rejectWithValue(failure(error));
  }
});

export const signUp = createAsyncThunk('auth/signUp', async (input, { rejectWithValue }) => {
  try {
    return await authApi.register(input);
  } catch (error) {
    return rejectWithValue(failure(error));
  }
});

export const signOut = createAsyncThunk('auth/signOut', async (_, { rejectWithValue }) => {
  try {
    await authApi.logout();
    return null;
  } catch (error) {
    return rejectWithValue(failure(error));
  }
});

export const loadProfile = createAsyncThunk('auth/loadProfile', async (_, { getState, rejectWithValue }) => {
  try {
    const accessToken = getState().auth.accessToken;
    try {
      const data = await authApi.me(accessToken);
      return { ...data, accessToken };
    } catch (error) {
      if (error.status !== 401) throw error;
      const refreshed = await refreshAuthSession();
      const data = await authApi.me(refreshed.accessToken);
      return { ...data, accessToken: refreshed.accessToken };
    }
  } catch (error) {
    return rejectWithValue(failure(error));
  }
});
