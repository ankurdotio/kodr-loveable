import { createSlice, isAnyOf } from '@reduxjs/toolkit';
import { restoreSession, signIn, signUp, signOut, loadProfile } from './auth.thunks.js';

const initialState = {
  user: null,
  accessToken: null,
  sessionStatus: 'idle',
  pendingOperation: null,
  error: null,
  notice: null,
};

function storeSession(state, data) {
  state.user = data?.user || null;
  state.accessToken = data?.accessToken || null;
  state.sessionStatus = data ? 'authenticated' : 'anonymous';
}

const authSlice = createSlice({
  name: 'auth',
  initialState,
  reducers: {
    clearFeedback(state) {
      state.error = null;
      state.notice = null;
    },
    continueWithoutSession(state) {
      storeSession(state, null);
      state.error = null;
    },
    sessionRefreshed(state, action) {
      storeSession(state, action.payload);
    },
  },
  extraReducers: (builder) => {
    builder
      .addCase(restoreSession.pending, (state) => {
        state.sessionStatus = 'loading';
        state.error = null;
      })
      .addCase(restoreSession.fulfilled, (state, action) => {
        storeSession(state, action.payload);
      })
      .addCase(restoreSession.rejected, (state, action) => {
        state.sessionStatus = 'error';
        state.error = action.payload || { message: action.error.message, errors: [] };
      })
      .addCase(signOut.fulfilled, (state) => {
        storeSession(state, null);
        state.notice = 'You have been signed out.';
      })
      .addCase(loadProfile.fulfilled, (state, action) => {
        storeSession(state, action.payload);
        state.notice = 'Your account is up to date.';
      })
      .addMatcher(isAnyOf(signIn.pending, signUp.pending, signOut.pending, loadProfile.pending), (state, action) => {
        state.pendingOperation = action.type.split('/')[1];
        state.error = null;
        state.notice = null;
      })
      .addMatcher(isAnyOf(signIn.fulfilled, signUp.fulfilled), (state, action) => {
        storeSession(state, action.payload);
      })
      .addMatcher(isAnyOf(signIn.fulfilled, signUp.fulfilled, signOut.fulfilled, loadProfile.fulfilled), (state) => {
        state.pendingOperation = null;
      })
      .addMatcher(isAnyOf(signIn.rejected, signUp.rejected, signOut.rejected, loadProfile.rejected), (state, action) => {
        state.pendingOperation = null;
        state.error = action.payload || { message: action.error.message, errors: [] };
        if (isAnyOf(signOut.rejected, loadProfile.rejected)(action) && action.payload?.status === 401) {
          storeSession(state, null);
          state.error.message = 'Your session has expired. Please sign in again.';
        }
      });
  },
});

export const { clearFeedback, continueWithoutSession, sessionRefreshed } = authSlice.actions;
export default authSlice.reducer;
