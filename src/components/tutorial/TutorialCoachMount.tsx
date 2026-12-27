"use client";

import { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useOptionalAuthMe, useSignedIn } from "@/contexts/AuthDataContext";
import { useSingleplayerGuideOffered } from "@/lib/singleplayerGuideClient";
import {
  DEFAULT_TUTORIAL_PLAN,
  resolveTutorialPlan,
  type TutorialPlan,
} from "@/lib/onboarding/tutorialPlan";
// Both surfaces render only after the character fetch resolves, so neither
// belongs in the first-load chunk. The coach pulls the chapter plan and country
// config with it; the welcome flow pulls the chapter catalog. A logged-out
// visitor downloads neither, and a signed-in player fetches the coach after the
// character request instead of blocking first paint with it.
const TutorialCoach = dynamic(
  () => import("./TutorialCoach").then((module) => module.TutorialCoach),
  { ssr: false }
);
const TutorialWelcome = dynamic(
  () => import("./TutorialWelcome").then((module) => module.TutorialWelcome),
  { ssr: false }
);

/**
 * Mounts the tutorial surfaces for the signed-in character: the welcome flow
 * (fresh character without a plan, or requested from /tutorial) and the
 * spotlight coach that runs the plan. Both share one fetch and one state.
 * Renders nothing for logged-out users or accounts without a character. The
 * coach auto-starts only for a character created inside the fresh window so
 * existing players are not surprised; the localStorage done key still
 * guarantees it shows once.
 */

const FRESH_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Fire from anywhere (the /tutorial hub) to re-open the two-question flow. */
const TUTORIAL_CHOOSE_EVENT = "ahd:choose-tutorial";

export function openTutorialChooser(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(TUTORIAL_CHOOSE_EVENT));
}

interface CoachMountState {
  deferKey: string | null;
  countryId: string;
  homeState: string;
  name?: string | null;
  plan: TutorialPlan;
  /** False until the player answers the welcome flow. */
  chosen: boolean;
  fresh: boolean;
}

export function TutorialCoachMount({
  openChooserOnMount = false,
}: {
  openChooserOnMount?: boolean;
} = {}) {
  const [state, setState] = useState<CoachMountState | null>(null);
  const [choosing, setChoosing] = useState(openChooserOnMount);
  const [dismissedChooser, setDismissedChooser] = useState(false);
  /** True once the player answers in this session, so the tour starts straight away. */
  const [justChose, setJustChose] = useState(false);
  const signedIn = useSignedIn();
  // A normal-mode local world that offers the first-game guide has its own
  // walkthrough. Hold this one back there (the tutorial page still starts it),
  // including while the guide's answer is pending.
  const guideOffered = useSingleplayerGuideOffered();
  const localGuideWorld = useOptionalAuthMe()?.navData?.user?.singleplayerMode === "normal";

  useEffect(() => {
    // No character to coach before sign-in; the request could only 401.
    if (!signedIn) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch("/api/character/me", { credentials: "same-origin" });
        if (!res.ok) return;
        const data = await res.json();
        const c = data?.character as
          | {
              _id?: string;
              name?: string | null;
              countryId?: string;
              homeState?: string;
              tutorial?: { experience?: unknown; interests?: unknown; chosenAt?: string } | null;
              tutorialTrack?: string | null;
              createdAt?: string | null;
            }
          | undefined;
        if (cancelled || !c?.countryId || !c.homeState) return;
        const createdMs = c.createdAt ? new Date(c.createdAt).getTime() : NaN;
        const deferKey = c._id ? `tutorial:deferred:${c._id}` : null;
        try {
          setDismissedChooser(Boolean(deferKey && sessionStorage.getItem(deferKey)));
        } catch {
          // The in-memory dismissal still works when browser storage is unavailable.
        }
        setState({
          deferKey,
          countryId: c.countryId,
          homeState: c.homeState,
          name: c.name,
          plan: resolveTutorialPlan(c),
          chosen: Boolean(c.tutorial?.chosenAt),
          fresh: Number.isFinite(createdMs) && Date.now() - createdMs < FRESH_WINDOW_MS,
        });
      } catch (err) {
        // Not signed in / offline: leave both surfaces hidden.
        if (process.env.NODE_ENV !== "production") {
          console.debug("TutorialCoachMount: /api/character/me unavailable", err);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [signedIn]);

  useEffect(() => {
    const onChoose = () => {
      setDismissedChooser(false);
      setChoosing(true);
    };
    window.addEventListener(TUTORIAL_CHOOSE_EVENT, onChoose);
    return () => window.removeEventListener(TUTORIAL_CHOOSE_EVENT, onChoose);
  }, []);

  const savePlan = useCallback(async (plan: TutorialPlan) => {
    const res = await fetch("/api/tutorial/plan", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ experience: plan.experience, interests: plan.interests }),
    });
    if (!res.ok) throw new Error("Failed to save tutorial plan");
    const { captureProductEvent } = await import("@/lib/analytics/capture");
    void captureProductEvent("tutorial_plan_chosen", {
      experience: plan.experience,
      interest_count: plan.interests.length,
      interests: [...plan.interests].sort().join(","),
    });
    setState((prev) => (prev ? { ...prev, plan, chosen: true } : prev));
    setJustChose(true);
    setChoosing(false);
  }, []);

  if (!state) return null;
  if (localGuideWorld && guideOffered !== false) return null;

  // Ask anyone who has not answered yet, not only brand new characters.
  //
  // This gate used to require `state.fresh` (character under 24h old). That
  // meant every existing player fell straight through to the default
  // all-interests plan and got a tour that looked exactly like the old one,
  // with no way to discover that the choice existed. Being asked once is
  // cheap, "Decide later" dismisses it for the session, and the answer is
  // stored, so nobody is asked twice.
  const askNow = choosing || (!state.chosen && !dismissedChooser);

  if (askNow) {
    return (
      <TutorialWelcome
        characterName={state.name}
        onConfirm={savePlan}
        onDismiss={() => {
          setChoosing(false);
          setDismissedChooser(true);
          try {
            if (state.deferKey) sessionStorage.setItem(state.deferKey, "1");
          } catch {
            // Keep the in-memory dismissal for this visit.
          }
        }}
      />
    );
  }

  return (
    <TutorialCoach
      character={{ countryId: state.countryId as CountryId, homeState: state.homeState }}
      plan={state.chosen ? state.plan : DEFAULT_TUTORIAL_PLAN}
      // Auto-start only for someone who just picked a tour, or a brand new
      // character resuming one. An existing player who dismissed the chooser is
      // left alone; they can start it from /tutorial.
      autoStart={state.chosen && state.plan.experience !== "skip" && (state.fresh || justChose)}
    />
  );
}
