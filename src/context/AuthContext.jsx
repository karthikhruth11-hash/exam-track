import { useCallback, useEffect, useMemo, useState } from 'react';
import { AuthContext } from '@/context/authContextObject';
import {
  clearManualSession,
  getManualSession,
  subscribeManualSessionChanges,
} from '@/lib/manualSessionStorage';
import { supabase } from '@/lib/supabaseClient';
import {
  checkAccountSecurityState,
  fetchAccountContext,
  signOutCurrentUser,
  verifyStoredSession,
} from '@/services/authService';

const EMPTY_PROFILE_STATE = {
  loadedForUserId: null,
  role: null,
  isActive: true,
  deactivationReason: '',
  studentProfile: null,
  staffProfile: null,
  profileError: '',
};

function buildSessionObject(stored) {
  if (!stored?.sessionToken || !stored?.user?.id) {
    return null;
  }
  return {
    access_token: stored.sessionToken,
    expires_at: stored.expiresAt || null,
    user: stored.user,
  };
}

function buildProfileStateFromAccount(userId, account) {
  if (!userId || !account) {
    return EMPTY_PROFILE_STATE;
  }
  return {
    loadedForUserId: userId,
    role: account.role ?? null,
    isActive: account.isActive !== false,
    deactivationReason: account.deactivationReason || '',
    studentProfile: account.student ?? null,
    staffProfile: account.staffProfile ?? null,
    profileError: '',
  };
}

/**
 * Provides authenticated manual PostgreSQL session, role, active-state enforcement,
 * and profiles across the application with zero Supabase GoTrue dependencies.
 */
export function AuthProvider({ children }) {
  const initialStored = supabase ? getManualSession() : null;
  const [sessionState, setSessionState] = useState({
    authReady: !supabase || !initialStored?.sessionToken,
    session: buildSessionObject(initialStored),
    user: initialStored?.user ?? null,
  });
  const [profileState, setProfileState] = useState(() =>
    initialStored?.user?.id && initialStored?.account
      ? buildProfileStateFromAccount(initialStored.user.id, initialStored.account)
      : EMPTY_PROFILE_STATE,
  );
  const [sessionNotice, setSessionNotice] = useState('');

  useEffect(() => {
    if (!supabase) {
      return undefined;
    }

    let isMounted = true;

    const syncFromStorage = () => {
      if (!isMounted) return;
      const latest = getManualSession();
      const nextUser = latest?.user ?? null;
      setSessionState({
        authReady: true,
        session: buildSessionObject(latest),
        user: nextUser,
      });
      if (!nextUser?.id) {
        setProfileState(EMPTY_PROFILE_STATE);
      } else if (latest?.account) {
        setProfileState(buildProfileStateFromAccount(nextUser.id, latest.account));
      }
    };

    const unsubscribe = subscribeManualSessionChanges(syncFromStorage);

    if (getManualSession()?.sessionToken) {
      verifyStoredSession().then((res) => {
        if (!isMounted) return;
        if (res.valid && res.user?.id) {
          setSessionState({
            authReady: true,
            session: {
              access_token: res.sessionToken,
              expires_at: res.expiresAt || null,
              user: res.user,
            },
            user: res.user,
          });
          if (res.account) {
            setProfileState(buildProfileStateFromAccount(res.user.id, res.account));
          }
        } else {
          setSessionState({ authReady: true, session: null, user: null });
          setProfileState(EMPTY_PROFILE_STATE);
          if (res.reason) {
            setSessionNotice(
              `Your previous session ended (${res.reason}). Please sign in again.`,
            );
          }
        }
      });
    } else {
      setSessionState({ authReady: true, session: null, user: null });
      setProfileState(EMPTY_PROFILE_STATE);
    }

    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, []);

  const currentUserId = sessionState.user?.id ?? null;

  const enforceDeactivatedSession = useCallback(async (reasonText) => {
    clearManualSession();
    try {
      await signOutCurrentUser({ silent: true });
    } catch {
      // Clear local state cleanly even if remote revocation already invalidated session
    }
    setSessionState({ authReady: true, session: null, user: null });
    setProfileState(EMPTY_PROFILE_STATE);
    setSessionNotice(
      reasonText
        ? `Your session was signed out because your account is deactivated (${reasonText}).`
        : 'Your session was signed out because your account is deactivated or no longer exists.',
    );
  }, []);

  useEffect(() => {
    if (!sessionState.authReady || !currentUserId || !supabase) {
      return undefined;
    }
    if (profileState.loadedForUserId === currentUserId && profileState.role) {
      return undefined;
    }

    let cancelled = false;
    fetchAccountContext(currentUserId)
      .then((ctx) => {
        if (cancelled) return;
        if (ctx.role && ctx.role !== 'super_admin' && ctx.isActive === false) {
          enforceDeactivatedSession(ctx.deactivationReason);
          return;
        }
        setProfileState({
          loadedForUserId: currentUserId,
          role: ctx.role,
          isActive: ctx.isActive,
          deactivationReason: ctx.deactivationReason || '',
          studentProfile: ctx.studentProfile,
          staffProfile: ctx.staffProfile,
          profileError: '',
        });
      })
      .catch((err) => {
        if (!cancelled) {
          setProfileState({
            loadedForUserId: currentUserId,
            role: null,
            isActive: false,
            deactivationReason: '',
            studentProfile: null,
            staffProfile: null,
            profileError: err.message || 'Unable to load account profile.',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    sessionState.authReady,
    currentUserId,
    profileState.loadedForUserId,
    profileState.role,
    enforceDeactivatedSession,
  ]);

  // Continuously verify active account state on focus and every 45 seconds
  useEffect(() => {
    if (!currentUserId || !supabase) {
      return undefined;
    }

    let cancelled = false;
    const verifyActiveState = async () => {
      try {
        const status = await checkAccountSecurityState();
        if (cancelled) return;
        if (status && (status.exists === false || status.is_active === false)) {
          await enforceDeactivatedSession(status.reason || status.deactivation_reason || '');
        }
      } catch {
        // Ignore transient network errors; PostgreSQL enforces session checks server-side
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        verifyActiveState();
      }
    };

    window.addEventListener('focus', verifyActiveState);
    document.addEventListener('visibilitychange', handleVisibility);
    const intervalId = window.setInterval(verifyActiveState, 45000);

    return () => {
      cancelled = true;
      window.removeEventListener('focus', verifyActiveState);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(intervalId);
    };
  }, [currentUserId, enforceDeactivatedSession]);

  const refreshProfile = useCallback(async () => {
    const latestSession = getManualSession();
    const uid = latestSession?.user?.id || currentUserId;
    if (!uid) {
      setProfileState(EMPTY_PROFILE_STATE);
      return null;
    }

    if (latestSession?.user?.id && latestSession.user.id !== currentUserId) {
      setSessionState({
        authReady: true,
        session: buildSessionObject(latestSession),
        user: latestSession.user,
      });
    }

    try {
      const ctx = await fetchAccountContext(uid);
      if (ctx.role && ctx.role !== 'super_admin' && ctx.isActive === false) {
        await enforceDeactivatedSession(ctx.deactivationReason);
        return null;
      }
      setProfileState({
        loadedForUserId: uid,
        role: ctx.role,
        isActive: ctx.isActive,
        deactivationReason: ctx.deactivationReason || '',
        studentProfile: ctx.studentProfile,
        staffProfile: ctx.staffProfile,
        profileError: '',
      });
      return ctx;
    } catch (err) {
      setProfileState((prev) => ({
        ...prev,
        loadedForUserId: uid,
        profileError: err.message || 'Unable to refresh profile.',
      }));
      return null;
    }
  }, [currentUserId, enforceDeactivatedSession]);

  const signOut = useCallback(async () => {
    await signOutCurrentUser({ silent: true });
    setSessionState({ authReady: true, session: null, user: null });
    setProfileState(EMPTY_PROFILE_STATE);
  }, []);

  const clearSessionNotice = useCallback(() => {
    setSessionNotice('');
  }, []);

  const loading =
    !sessionState.authReady ||
    (Boolean(currentUserId) && profileState.loadedForUserId !== currentUserId);

  const value = useMemo(
    () => ({
      loading,
      session: sessionState.session,
      user: sessionState.user,
      role: currentUserId ? profileState.role : null,
      isActive: currentUserId ? profileState.isActive : false,
      studentProfile: currentUserId ? profileState.studentProfile : null,
      staffProfile: currentUserId ? profileState.staffProfile : null,
      profileError: currentUserId ? profileState.profileError : '',
      sessionNotice,
      clearSessionNotice,
      isAuthenticated: Boolean(sessionState.user),
      refreshProfile,
      signOut,
    }),
    [
      loading,
      sessionState.session,
      sessionState.user,
      currentUserId,
      profileState,
      sessionNotice,
      clearSessionNotice,
      refreshProfile,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
