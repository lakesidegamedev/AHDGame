"use client";

import { useCallback, useMemo } from "react";
import { useAuthMe, type AuthMeUser } from "@/contexts/AuthDataContext";

interface UserData {
  username: string;
  isAdmin: boolean;
}

interface HomeState {
  id: string;
  name: string;
}

interface UseUserDataResult {
  userData: UserData | null;
  /** Shared client-nav user payload */
  rawUser: AuthMeUser | null;
  hasCharacter: boolean;
  homeState: HomeState | null;
  loading: boolean;
  /** Non-null when the shared auth fetch hit a transient failure (429, 5xx, network). */
  error: string | null;
  refetch: () => Promise<void>;
}

/**
 * Custom hook for fetching and managing user authentication data.
 * Reads from the shared AuthDataContext — no extra network request.
 */
export function useUserData(): UseUserDataResult {
  const { user, loading, authFetchError, refetch } = useAuthMe();

  // Stable identities: consumers hang effect deps off these, so fresh objects
  // every render caused spurious effect re-runs.
  const userData: UserData | null = useMemo(
    () => (user ? { username: user.username, isAdmin: user.isAdmin } : null),
    [user]
  );

  const homeState: HomeState | null = useMemo(
    () =>
      user?.character?.homeState && user?.character?.homeStateName
        ? { id: user.character.homeState, name: user.character.homeStateName }
        : null,
    [user]
  );

  const stableRefetch = useCallback(async () => {
    refetch(true);
  }, [refetch]);

  return {
    userData,
    rawUser: user,
    hasCharacter: user?.hasCharacter ?? false,
    homeState,
    loading,
    error: authFetchError === "none" ? null : authFetchError,
    refetch: stableRefetch,
  };
}
