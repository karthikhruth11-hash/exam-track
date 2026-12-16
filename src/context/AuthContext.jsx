import { useCallback, useEffect, useMemo, useState } from 'react';
import { AuthContext } from '@/context/authContextObject';
import { supabase } from '@/lib/supabaseClient';
import { fetchAccountContext, signOutCurrentUser } from '@/services/authService';

const EMPTY_PROFILE_STATE = {
  loadedForUserId: null,
  role: null,
  studentProfile: null,
  staffProfile: null,
  profileError: '',
};

/**
 * Provides authenticated Supabase session, role, student profile, and staff profile across the app.
 */
export function AuthProvider({ children }) {
  const [sessionState, setSessionState] = useState({
    authReady: !supabase,
    session: null,
    user: null,
  });
  const [profileState, setProfileState] = useState(EMPTY_PROFILE_STATE);

  useEffect(() => {
    if (!supabase) {
      return undefined;
    }

    let isMounted = true;

    supabase.auth.getSession().then(({ data, error }) => {
      if (!isMounted) {
        return;
      }
      if (error) {
        setSessionState({ authReady: true, session: null, user: null });
        return;
      }
      setSessionState({
        authReady: true,
        session: data?.session ?? null,
        user: data?.session?.user ?? null,
      });
    });

    const { data: subscriptionData } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      if (!isMounted) {
        return;
      }
      setSessionState({
        authReady: true,
        session: nextSession ?? null,
        user: nextSession?.user ?? null,
      });
      if (!nextSession?.user) {
        setProfileState(EMPTY_PROFILE_STATE);
      }
    });

    return () => {
      isMounted = false;
      subscriptionData?.subscription?.unsubscribe();
    };
  }, []);

  const currentUserId = sessionState.user?.id ?? null;

  useEffect(() => {
    if (!sessionState.authReady || !currentUserId || !supabase) {
      return undefined;
    }

    let cancelled = false;
    fetchAccountContext(currentUserId)
      .then((ctx) => {
        if (!cancelled) {
          setProfileState({
            loadedForUserId: currentUserId,
            role: ctx.role,
            studentProfile: ctx.studentProfile,
            staffProfile: ctx.staffProfile,
            profileError: '',
          });
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setProfileState({
            loadedForUserId: currentUserId,
            role: null,
            studentProfile: null,
            staffProfile: null,
            profileError: err.message || 'Unable to load account profile.',
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sessionState.authReady, currentUserId]);

  const refreshProfile = useCallback(async () => {
    if (!currentUserId) {
      setProfileState(EMPTY_PROFILE_STATE);
      return null;
    }

    try {
      const ctx = await fetchAccountContext(currentUserId);
      setProfileState({
        loadedForUserId: currentUserId,
        role: ctx.role,
        studentProfile: ctx.studentProfile,
        staffProfile: ctx.staffProfile,
        profileError: '',
      });
      return ctx;
    } catch (err) {
      setProfileState((prev) => ({
        ...prev,
        loadedForUserId: currentUserId,
        profileError: err.message || 'Unable to refresh profile.',
      }));
      return null;
    }
  }, [currentUserId]);

  const signOut = useCallback(async () => {
    await signOutCurrentUser();
    setSessionState({ authReady: true, session: null, user: null });
    setProfileState(EMPTY_PROFILE_STATE);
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
      studentProfile: currentUserId ? profileState.studentProfile : null,
      staffProfile: currentUserId ? profileState.staffProfile : null,
      profileError: currentUserId ? profileState.profileError : '',
      isAuthenticated: Boolean(sessionState.user),
      refreshProfile,
      signOut,
    }),
    [loading, sessionState.session, sessionState.user, currentUserId, profileState, refreshProfile, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
