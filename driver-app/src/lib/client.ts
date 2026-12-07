import { createApi } from './api';
import { clearSession, loadSession } from './session';

/** NEXT_PUBLIC_API_URL from .env.local, or the API's default local address. */
export const API_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3000/api/v1';

/** The one API client the pages use, with the logged-in driver's token. */
export const api = createApi({
  baseUrl: API_URL,
  getToken: () => loadSession()?.token ?? null,
  onUnauthorized: () => {
    clearSession();
    window.location.assign('/login/?expired=1');
  },
});
