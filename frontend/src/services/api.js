import axios from 'axios';

let currentAccessToken = null;
let refreshPromise = null;
let authExpiredHandler = null;
let tokenRefreshedHandler = null;

const PUBLIC_AUTH_PATHS = [
  '/auth/login',
  '/auth/register',
  '/auth/firebase-login',
  '/auth/refresh-token',
  '/auth/logout',
];

export const setAuthToken = (token) => {
  currentAccessToken = token || null;
};

export const getAuthToken = () => currentAccessToken || localStorage.getItem('accessToken');

export const setRefreshToken = (token) => {
  if (token) {
    localStorage.setItem('refreshToken', token);
  } else {
    localStorage.removeItem('refreshToken');
  }
};

export const getRefreshToken = () => localStorage.getItem('refreshToken');

export const setAuthExpiredHandler = (callback) => {
  authExpiredHandler = callback;
};

export const setTokenRefreshedHandler = (callback) => {
  tokenRefreshedHandler = callback;
};

/**
 * Decode JWT expiration client-side without verifying signature so expired tokens
 * can be refreshed proactively BEFORE firing concurrent API requests.
 */
export const isTokenExpired = (token, bufferMs = 30000) => {
  if (!token || typeof token !== 'string') return true;
  const parts = token.split('.');
  if (parts.length !== 3) return true;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = JSON.parse(atob(padded));
    if (!payload?.exp) return false;
    return Date.now() >= payload.exp * 1000 - bufferMs;
  } catch {
    return true;
  }
};

const resolveApiBaseUrl = () => {
  if (import.meta.env.VITE_API_BASE_URL) {
    return import.meta.env.VITE_API_BASE_URL.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined' && window.location.hostname.includes('vercel.app')) {
    return 'https://taskflow-backend-ct0e.onrender.com/api';
  }
  return 'http://localhost:5000/api';
};

const api = axios.create({
  baseURL: resolveApiBaseUrl(),
  withCredentials: true,
  timeout: 15000, // 15s timeout to prevent hanging connections on slow mobile networks
  headers: {
    'Content-Type': 'application/json',
  },
});

const clearClientAuth = () => {
  setAuthToken(null);
  setRefreshToken(null);
  localStorage.removeItem('accessToken');
  localStorage.removeItem('user');
  if (authExpiredHandler) {
    authExpiredHandler();
  }
};

/**
 * Deduplicate concurrent token refreshes and support both HttpOnly cookie and body fallback
 * (needed when browsers block cross-site cookies between Vercel and Render).
 */
export const ensureFreshAccessToken = async () => {
  if (!refreshPromise) {
    const storedRefreshToken = getRefreshToken();
    refreshPromise = api
      .post(
        '/auth/refresh-token',
        storedRefreshToken ? { refreshToken: storedRefreshToken } : {},
      )
      .then((res) => {
        const newAccessToken = res.data?.accessToken;
        if (!newAccessToken) {
          throw new Error('Missing refreshed accessToken');
        }
        setAuthToken(newAccessToken);
        localStorage.setItem('accessToken', newAccessToken);
        if (res.data?.refreshToken) {
          setRefreshToken(res.data.refreshToken);
        }
        if (tokenRefreshedHandler) {
          tokenRefreshedHandler(newAccessToken);
        }
        return newAccessToken;
      })
      .catch((refreshError) => {
        clearClientAuth();
        return Promise.reject(refreshError);
      })
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
};

api.interceptors.request.use(
  async (config) => {
    const url = String(config.url || '');
    const isPublicAuth = PUBLIC_AUTH_PATHS.some((path) => url.includes(path));
    if (isPublicAuth) {
      return config;
    }

    let token = getAuthToken();
    if (token && isTokenExpired(token, 30000)) {
      try {
        token = await ensureFreshAccessToken();
      } catch {
        throw new axios.CanceledError('Session expired, redirecting to login');
      }
    }

    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error),
);

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (axios.isCancel(error)) {
      return Promise.reject(error);
    }

    const originalRequest = error.config;
    if (!originalRequest) {
      return Promise.reject(error);
    }

    const url = String(originalRequest.url || '');
    const isPublicAuth = PUBLIC_AUTH_PATHS.some((path) => url.includes(path));

    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      !isPublicAuth
    ) {
      originalRequest._retry = true;
      try {
        const newAccessToken = await ensureFreshAccessToken();
        originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
        return api(originalRequest);
      } catch (refreshError) {
        return Promise.reject(refreshError);
      }
    }

    return Promise.reject(error);
  },
);

let keepAliveInterval = null;

/**
 * Periodically ping backend health endpoint while authenticated to prevent cloud cold starts.
 */
export const startKeepAlive = () => {
  if (keepAliveInterval || typeof window === 'undefined') return;
  const baseURL = (api.defaults.baseURL || import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');
  if (!baseURL) return;

  keepAliveInterval = setInterval(() => {
    fetch(`${baseURL}/health`, { method: 'GET' }).catch(() => {});
  }, 10 * 60 * 1000);
};

export const stopKeepAlive = () => {
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
};

export default api;
