"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useOptionalAuthMe } from "@/contexts/AuthDataContext";
import { useNavBottom } from "@/components/askDrawer/useNavBottom";

const AskDrawerPanel = dynamic(
  () => import("@/components/askDrawer/AskDrawerPanel").then((m) => m.AskDrawerPanel),
  { ssr: false }
);

const nothing = () => undefined;

/** Andy with the whole screen: past chats at the side, one column to read. */
export function AndyPage({ convId }: { convId: string | null }) {
  const auth = useOptionalAuthMe();
  const navBottom = useNavBottom(true);
  if (!auth?.user) {
    if (!auth || auth.loading) return null;
    return (
      <div className="mx-auto max-w-md px-4 py-24 text-center">
        <h1 className="text-heading font-semibold text-foreground">Andy</h1>
        <p className="mt-2 text-body text-muted">Sign in to ask Andy about the game.</p>
        <Link
          href="/login"
          className="mt-5 inline-flex min-h-[44px] items-center rounded-xl bg-primary px-5 text-body font-semibold text-primary-foreground"
        >
          Sign in
        </Link>
      </div>
    );
  }
  return (
    <div
      className="fixed inset-x-0 bottom-[max(var(--status-bar-height,0px),var(--mobile-dock-height,0px),var(--native-dock-height,0px))] bg-background"
      style={{ top: navBottom }}
      data-replay-block
    >
      <AskDrawerPanel
        side="right"
        onClose={nothing}
        onSwapSide={nothing}
        layout="page"
        initialConvId={convId}
      />
    </div>
  );
}
