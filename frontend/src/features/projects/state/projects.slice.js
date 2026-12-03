import { createSlice, isAnyOf } from '@reduxjs/toolkit';
import { signOut } from '../../auth/state/auth.thunks.js';
import { continueWithoutSession } from '../../auth/state/auth.slice.js';
import { createNewProject, fetchProjects, requestProjectPreviewSession } from './projects.thunks.js';

export const initialProjectsState = {
  items: [],
  status: 'idle',
  loaded: false,
  pendingOperation: null,
  previewSessions: {},
  expiredProjects: {},
  error: null,
  notice: null,
};

const projectsSlice = createSlice({
  name: 'projects',
  initialState: initialProjectsState,
  reducers: {
    clearProjectsFeedback(state) {
      state.error = null;
      state.notice = null;
    },
    setPreviewError(state, action) {
      state.error = { message: action.payload, status: 0, errors: [] };
    },
    expirePreviewSession(state, action) {
      const projectId = action.payload;
      delete state.previewSessions[projectId];
      state.expiredProjects[projectId] = true;
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(fetchProjects.pending, (state) => {
        state.status = 'loading';
      })
      .addCase(fetchProjects.fulfilled, (state, action) => {
        state.items = Array.isArray(action.payload) ? action.payload : [];
        state.status = 'succeeded';
        state.loaded = true;
      })
      .addCase(fetchProjects.rejected, (state) => {
        state.status = 'failed';
      })
      .addCase(createNewProject.fulfilled, (state, action) => {
        state.items = [action.payload, ...state.items];
        state.status = 'succeeded';
        state.loaded = true;
        state.notice = `Created "${action.payload.name}".`;
      })
      .addCase(requestProjectPreviewSession.fulfilled, (state, action) => {
        const { projectId, previewToken, expiresIn, expiresAt } = action.payload;
        state.previewSessions[projectId] = { previewToken, expiresIn, expiresAt };
        delete state.expiredProjects[projectId];
      })
      .addCase(signOut.fulfilled, () => initialProjectsState)
      .addCase(continueWithoutSession, () => initialProjectsState)
      .addMatcher(isAnyOf(fetchProjects.pending, createNewProject.pending, requestProjectPreviewSession.pending), (state, action) => {
        state.pendingOperation = action.type.split('/')[1];
        state.error = null;
        state.notice = null;
      })
      .addMatcher(isAnyOf(fetchProjects.fulfilled, createNewProject.fulfilled, requestProjectPreviewSession.fulfilled), (state) => {
        state.pendingOperation = null;
      })
      .addMatcher(isAnyOf(fetchProjects.rejected, createNewProject.rejected, requestProjectPreviewSession.rejected), (state, action) => {
        state.pendingOperation = null;
        state.error = action.payload || { message: action.error.message, errors: [] };
      });
  },
});

export const { clearProjectsFeedback, setPreviewError, expirePreviewSession } = projectsSlice.actions;
export default projectsSlice.reducer;
