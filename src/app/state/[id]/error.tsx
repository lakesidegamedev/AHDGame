"use client";

import { ErrorPageContent, type RouteErrorProps } from "@/components/ui/ErrorPageContent";

export default function StateError({ error, reset }: RouteErrorProps) {
  return (
    <ErrorPageContent
      error={error}
      reset={reset}
      title="Couldn't load state"
      description="This state page failed to load. This may be a temporary issue."
      logPrefix="State page error"
      navigationLinks={[{ href: "/map", label: "View map" }]}
    />
  );
}
