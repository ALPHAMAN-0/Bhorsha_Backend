import { createApi } from './api';
import { createRefresher } from './refresh';
import {
  clearSession,
  keepLoginNote,
  loadSession,
  saveSession,
} from './session';

/** NEXT_PUBLIC_API_URL from .env.local, or the API's default local address. */
export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000/api/v1';

/** Forgets the login on this browser and opens the login page, which shows the reason once. */
export function endSession(reason: string): void {
  clearSession();
  keepLoginNote(reason);
  window.location.assign('/login/');
}

/** Gets a new access token for one the API refused. Shared by the API calls and the socket. */
export const refreshToken = createRefresher({
  load: loadSession,
  save: saveSession,
  exchange: (token) => api.refreshLogin(token),
  onEnded: endSession,
});

/** The one API client the pages use, with the logged-in driver's token. */
export const api = createApi({
  baseUrl: API_URL,
  getToken: () => loadSession()?.token ?? null,
  refresh: refreshToken,
});
