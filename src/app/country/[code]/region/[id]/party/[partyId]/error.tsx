"use client";

import { ErrorPageContent, type RouteErrorProps } from "@/components/ui/ErrorPageContent";

export default function StatePartyError({ error, reset }: RouteErrorProps) {
  return (
    <ErrorPageContent
      error={error}
      reset={reset}
      title="Couldn't load state party"
      description="This state party page failed to load, for example the Treasury tab hit a display error. Try again or return to the map."
      logPrefix="State party page error"
      navigationLinks={[{ href: "/map", label: "View map" }]}
    />
  );
}
