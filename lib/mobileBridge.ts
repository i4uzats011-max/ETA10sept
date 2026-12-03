'use client';

import { Preferences } from '@capacitor/preferences';
import { Geolocation } from '@capacitor/geolocation';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Capacitor } from '@capacitor/core';

const AUTH_TOKEN_KEY = 'CARGO_AUTH_PERSISTENT_TOKEN';
const USER_ROLE_KEY = 'CARGO_AUTH_USER_ROLE';
const USER_INFO_KEY = 'CARGO_AUTH_USER_INFO';
const REMEMBERED_UID_PREFIX = 'CARGO_REMEMBERED_UID_';

/**
 * Remember last entered Username / UID per portal (preserved across logouts so browser/app autofills cleanly)
 */
export function saveRememberedUid(portalKey: string, username: string) {
  if (typeof window === 'undefined') return;
  try {
    const clean = String(username || '').trim();
    if (clean) {
      localStorage.setItem(`${REMEMBERED_UID_PREFIX}${portalKey}`, clean);
    }
  } catch {}
}

export function getRememberedUid(portalKey: string): string {
  if (typeof window === 'undefined') return '';
  try {
    return localStorage.getItem(`${REMEMBERED_UID_PREFIX}${portalKey}`) || '';
  } catch {
    return '';
  }
}

/**
 * Ask the browser's native Credential Management API to offer saving UID + Password
 */
export async function storeBrowserCredential(username: string, password: string, name?: string) {
  if (typeof window === 'undefined') return;
  try {
    const nav: any = navigator;
    const win: any = window;
    if (nav?.credentials?.store && typeof win.PasswordCredential === 'function') {
      const cred = new win.PasswordCredential({
        id: username,
        password,
        name: name || username,
      });
      await nav.credentials.store(cred);
    }
  } catch {
    // Silent fallback when browser restricts Credential Management API (e.g. non-HTTPS localhost)
  }
}

/**
 * Verifies the active session via /api/auth/me and automatically restores it from
 * persistent localStorage / Capacitor storage via /api/auth/restore if the browser cookie was cleared.
 */
export async function verifyOrRestoreAuthSession(): Promise<{
  authenticated: boolean;
  role?: string;
  username?: string | null;
  name?: string | null;
  userId?: string | null;
  adminAccessGranted?: boolean;
}> {
  try {
    const meRes = await fetch('/api/auth/me', { cache: 'no-store' });
    if (meRes.ok) {
      const meData = await meRes.json();
      if (meData?.authenticated) {
        return meData;
      }
    }
  } catch {}

  // Cookie missing or cleared on browser/tab close — attempt transparent restore from persistent token
  try {
    const saved = await getSavedMobileSession();
    if (saved?.token) {
      const restoreRes = await fetch('/api/auth/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: saved.token }),
      });
      if (restoreRes.ok) {
        const restored = await restoreRes.json();
        if (restored?.authenticated) {
          return restored;
        }
      }
      // Saved token expired or invalid
      await clearMobileSession();
    }
  } catch {}

  return { authenticated: false };
}

/**
 * Save login session to native device storage (survives app close / phone reboot)
 */
export async function saveMobileSession(token: string, role: string, user: any) {
  try {
    // 1. Capacitor native persistent storage
    await Preferences.set({ key: AUTH_TOKEN_KEY, value: token });
    await Preferences.set({ key: USER_ROLE_KEY, value: role });
    await Preferences.set({ key: USER_INFO_KEY, value: JSON.stringify(user) });

    // 2. LocalStorage backup
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem('user_logged_out');
      localStorage.setItem(AUTH_TOKEN_KEY, token);
      localStorage.setItem(USER_ROLE_KEY, role);
      localStorage.setItem(USER_INFO_KEY, JSON.stringify(user));
      // Also ensure cookie exists with 30-day maxAge
      document.cookie = `admin_token=${token}; path=/; max-age=2592000; SameSite=Lax`;
    }
  } catch (err) {
    console.warn('Preferences storage note:', err);
    if (typeof window !== 'undefined') {
      sessionStorage.removeItem('user_logged_out');
      localStorage.setItem(AUTH_TOKEN_KEY, token);
      localStorage.setItem(USER_ROLE_KEY, role);
      localStorage.setItem(USER_INFO_KEY, JSON.stringify(user));
    }
  }
}

/**
 * Retrieve saved persistent mobile session
 */
export async function getSavedMobileSession(): Promise<{ token: string | null; role: string | null; user: any | null }> {
  try {
    // If the user deliberately logged out in this session, never auto-restore!
    if (typeof window !== 'undefined') {
      if (sessionStorage.getItem('user_logged_out') === 'true') {
        return { token: null, role: null, user: null };
      }
    }

    let token: string | null = null;
    let role: string | null = null;
    let user: any = null;

    // 1. Try native preferences
    try {
      const tokenRes = await Preferences.get({ key: AUTH_TOKEN_KEY });
      const roleRes = await Preferences.get({ key: USER_ROLE_KEY });
      const userRes = await Preferences.get({ key: USER_INFO_KEY });
      token = tokenRes.value;
      role = roleRes.value;
      user = userRes.value ? JSON.parse(userRes.value) : null;
    } catch {}

    // 2. Fallback to localStorage if preferences returned null
    if (!token && typeof window !== 'undefined') {
      token = localStorage.getItem(AUTH_TOKEN_KEY);
      role = localStorage.getItem(USER_ROLE_KEY);
      const userStr = localStorage.getItem(USER_INFO_KEY);
      user = userStr ? JSON.parse(userStr) : null;
    }

    // If token found in storage, ensure cookie is actively set so all fetch calls authenticate
    if (token && typeof document !== 'undefined') {
      if (!document.cookie.includes('admin_token=')) {
        document.cookie = `admin_token=${token}; path=/; max-age=2592000; SameSite=Lax`;
      }
    }

    return { token, role, user };
  } catch {
    return { token: null, role: null, user: null };
  }
}

/**
 * Clear mobile session on logout
 */
export async function clearMobileSession() {
  try {
    try {
      await Preferences.remove({ key: AUTH_TOKEN_KEY });
      await Preferences.remove({ key: USER_ROLE_KEY });
      await Preferences.remove({ key: USER_INFO_KEY });
    } catch {}

    if (typeof window !== 'undefined') {
      try {
        localStorage.removeItem(AUTH_TOKEN_KEY);
        localStorage.removeItem(USER_ROLE_KEY);
        localStorage.removeItem(USER_INFO_KEY);
      } catch {}

      try {
        sessionStorage.removeItem('user_logged_out');
        sessionStorage.setItem('user_logged_out', 'true');
      } catch {}

      const past = 'Thu, 01 Jan 1970 00:00:00 GMT';
      document.cookie = `admin_token=; path=/; expires=${past}; max-age=0; SameSite=Lax`;
      document.cookie = `admin_token=; path=/; expires=${past}; max-age=0`;
      document.cookie = `admin_token=; expires=${past}; max-age=0`;
    }
  } catch (err) {
    console.warn('Error clearing preferences:', err);
  }
}

/**
 * Request both Notification & Location permissions for the mobile app
 */
export async function requestMobileAppPermissions(): Promise<{
  location: boolean;
  notification: boolean;
}> {
  let location = false;
  let notification = false;

  if (Capacitor.isNativePlatform()) {
    try {
      const locRes = await Geolocation.requestPermissions();
      location = locRes.location === 'granted';
    } catch (e) {
      console.warn('Location request note:', e);
    }

    try {
      const notifRes = await LocalNotifications.requestPermissions();
      notification = notifRes.display === 'granted';
    } catch (e) {
      console.warn('Notification request note:', e);
    }
  } else {
    // Web browser fallback
    if ('Notification' in window) {
      try {
        const res = await Notification.requestPermission();
        notification = res === 'granted';
      } catch {}
    }
    if ('geolocation' in navigator) {
      try {
        await new Promise<void>((resolve) => {
          navigator.geolocation.getCurrentPosition(
            () => { location = true; resolve(); },
            () => { resolve(); },
            { timeout: 5000, enableHighAccuracy: false }
          );
        });
      } catch {}
    }
  }

  return { location, notification };
}

/**
 * Request and retrieve Live GPS Location (using Capacitor Geolocation plugin)
 */
export async function requestLiveGpsLocation(): Promise<{
  latitude: number | null;
  longitude: number | null;
  accuracy: number | null;
  error?: string;
}> {
  try {
    // Check/request permissions
    const permStatus = await Geolocation.checkPermissions();
    if (permStatus.location !== 'granted') {
      const reqStatus = await Geolocation.requestPermissions();
      if (reqStatus.location !== 'granted') {
        return {
          latitude: null,
          longitude: null,
          accuracy: null,
          error: 'Location permission denied by user',
        };
      }
    }

    const position = await Geolocation.getCurrentPosition({
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 3000,
    });

    return {
      latitude: position.coords.latitude,
      longitude: position.coords.longitude,
      accuracy: position.coords.accuracy,
    };
  } catch (err: any) {
    return {
      latitude: null,
      longitude: null,
      accuracy: null,
      error: err.message || 'Unable to retrieve GPS coordinates',
    };
  }
}
