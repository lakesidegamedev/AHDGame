"use client";

import { ErrorPageContent, type RouteErrorProps } from "@/components/ui/ErrorPageContent";

export default function NppProfileError({ error, reset }: RouteErrorProps) {
  return (
    <ErrorPageContent
      error={error}
      reset={reset}
      title="Couldn't load politician profile"
      description="This politician profile failed to load. This may be a temporary issue."
      logPrefix="NPP profile error"
      navigationLinks={[
        { href: "/politicians", label: "Politicians" },
        { href: "/dashboard", label: "Dashboard" },
      ]}
      fullScreen
    />
  );
}
