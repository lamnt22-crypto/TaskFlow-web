import React, { createContext, useState, useEffect, useCallback } from 'react';
import api, {
  setAuthToken,
  setRefreshToken,
  getRefreshToken,
  setAuthExpiredHandler,
  setTokenRefreshedHandler,
  isTokenExpired,
  ensureFreshAccessToken,
  startKeepAlive,
  stopKeepAlive,
} from '../services/api';
import { getUserPreferences, updateUserPreferences } from '../services/userService';
import { queryClient } from '../config/queryClient';

export const AuthContext = createContext();

const getCachedUserPrefs = (uid) => {
  if (!uid) return null;
  try {
    const raw = localStorage.getItem(`prefs_${uid}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() => {
    try {
      const savedUser = localStorage.getItem('user');
      return savedUser ? JSON.parse(savedUser) : null;
    } catch {
      return null;
    }
  });
  const [accessToken, setAccessToken] = useState(() => {
    const savedToken = localStorage.getItem('accessToken');
    if (savedToken) setAuthToken(savedToken);
    return savedToken;
  });
  const [preferences, setPreferences] = useState(() => {
    const uid = user?.userId || user?.id;
    return getCachedUserPrefs(uid);
  });
  const [loading, setLoading] = useState(false);
  const [initializing, setInitializing] = useState(() => {
    const savedToken = localStorage.getItem('accessToken');
    return Boolean(savedToken && isTokenExpired(savedToken, 10000));
  });

  const isAuthenticated = !!accessToken;
  const userId = user?.userId || user?.id || null;

  // Load persisted workspace preferences from PostgreSQL once authenticated
  const loadPreferences = useCallback(async (uid) => {
    if (!uid) return null;
    try {
      const res = await getUserPreferences();
      const prefs = res?.data || null;
      if (prefs) {
        setPreferences(prefs);
        try {
          localStorage.setItem(`prefs_${uid}`, JSON.stringify(prefs));
        } catch {}
      }
      return prefs;
    } catch {
      return null;
    }
  }, []);

  const updatePreferences = useCallback(
    async (partialPrefs) => {
      if (!userId) return null;
      setPreferences((prev) => {
        const merged = { ...(prev || {}), ...partialPrefs };
        try {
          localStorage.setItem(`prefs_${userId}`, JSON.stringify(merged));
        } catch {}
        return merged;
      });
      try {
        const res = await updateUserPreferences(partialPrefs);
        if (res?.data) {
          setPreferences(res.data);
          try {
            localStorage.setItem(`prefs_${userId}`, JSON.stringify(res.data));
          } catch {}
          return res.data;
        }
      } catch {
        // Keep optimistic localStorage copy if offline or transient error
      }
      return null;
    },
    [userId],
  );

  // Automatically sync user state changes to localStorage
  useEffect(() => {
    if (user) {
      localStorage.setItem('user', JSON.stringify(user));
    } else {
      localStorage.removeItem('user');
    }
  }, [user]);

  // Keep backend warm & hydrate per-user preferences while authenticated
  useEffect(() => {
    if (isAuthenticated && !initializing) {
      startKeepAlive();
      if (userId) {
        loadPreferences(userId);
      }
    } else if (!isAuthenticated) {
      stopKeepAlive();
    }
    return () => stopKeepAlive();
  }, [isAuthenticated, initializing, userId, loadPreferences]);

  useEffect(() => {
    setAuthExpiredHandler(() => {
      setUser(null);
      setAccessToken(null);
      setPreferences(null);
      setAuthToken(null);
      setRefreshToken(null);
      localStorage.removeItem('user');
      localStorage.removeItem('accessToken');
      queryClient.clear();
    });

    setTokenRefreshedHandler((freshToken) => {
      setAccessToken(freshToken);
    });

    return () => {
      setAuthExpiredHandler(null);
      setTokenRefreshedHandler(null);
    };
  }, []);

  // Proactively refresh expired accessToken on initial mount BEFORE protected routes fire API requests
  useEffect(() => {
    if (!initializing) return;
    let active = true;

    ensureFreshAccessToken()
      .then((freshToken) => {
        if (active && freshToken) {
          setAccessToken(freshToken);
        }
      })
      .catch(() => {
        // clearClientAuth already ran inside ensureFreshAccessToken
      })
      .finally(() => {
        if (active) setInitializing(false);
      });

    return () => {
      active = false;
    };
  }, [initializing]);

  const login = async (credentials) => {
    setLoading(true);
    try {
      const response = await api.post('/auth/login', credentials);
      const { data: userData, accessToken: token, refreshToken: rt } = response.data;
      queryClient.clear();
      setUser(userData);
      setAccessToken(token);
      setAuthToken(token);
      if (rt) setRefreshToken(rt);
      localStorage.setItem('user', JSON.stringify(userData));
      localStorage.setItem('accessToken', token);
      await loadPreferences(userData?.userId || userData?.id);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || 'Login failed',
      };
    } finally {
      setLoading(false);
    }
  };

  const loginWithToken = useCallback(
    async (token, rt = null) => {
      setLoading(true);
      try {
        queryClient.clear();
        setAuthToken(token);
        if (rt) setRefreshToken(rt);
        const response = await api.get('/auth/me');
        const userData = response.data.data;
        setUser(userData);
        setAccessToken(token);
        localStorage.setItem('user', JSON.stringify(userData));
        localStorage.setItem('accessToken', token);
        await loadPreferences(userData?.userId || userData?.id);
        return { success: true };
      } catch (error) {
        console.error('OAuth token login failed:', error);
        setAuthToken(null);
        setAccessToken(null);
        setRefreshToken(null);
        setUser(null);
        setPreferences(null);
        localStorage.removeItem('user');
        localStorage.removeItem('accessToken');
        return { success: false };
      } finally {
        setLoading(false);
      }
    },
    [loadPreferences],
  );

  const register = async (userData) => {
    setLoading(true);
    try {
      await api.post('/auth/register', userData);
      return { success: true };
    } catch (error) {
      return {
        success: false,
        message: error.response?.data?.message || 'Registration failed',
      };
    } finally {
      setLoading(false);
    }
  };

  const logout = () => {
    const rt = getRefreshToken();
    api.post('/auth/logout', rt ? { refreshToken: rt } : {}).catch(() => {});
    stopKeepAlive();
    setUser(null);
    setAccessToken(null);
    setPreferences(null);
    setAuthToken(null);
    setRefreshToken(null);
    localStorage.removeItem('user');
    localStorage.removeItem('accessToken');
    queryClient.clear();
  };

  const loginGoogleFirebase = async () => {
    setLoading(true);
    try {
      const { loginWithFirebaseGoogle } = await import('../services/firebaseAuth');
      const res = await loginWithFirebaseGoogle();
      if (res.success) {
        queryClient.clear();
        setUser(res.user);
        setAccessToken(res.accessToken);
        await loadPreferences(res.user?.userId || res.user?.id);
        return { success: true };
      }
      return { success: false, message: res.message };
    } catch (err) {
      return { success: false, message: err.message };
    } finally {
      setLoading(false);
    }
  };

  const loginGithubFirebase = async () => {
    setLoading(true);
    try {
      const { loginWithFirebaseGithub } = await import('../services/firebaseAuth');
      const res = await loginWithFirebaseGithub();
      if (res.success) {
        queryClient.clear();
        setUser(res.user);
        setAccessToken(res.accessToken);
        await loadPreferences(res.user?.userId || res.user?.id);
        return { success: true };
      }
      return { success: false, message: res.message };
    } catch (err) {
      return { success: false, message: err.message };
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        setUser,
        accessToken,
        isAuthenticated,
        loading,
        initializing,
        preferences,
        updatePreferences,
        loadPreferences,
        login,
        loginWithToken,
        loginGoogleFirebase,
        loginGithubFirebase,
        register,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
