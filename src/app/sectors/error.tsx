"use client";

import { ErrorPageContent, type RouteErrorProps } from "@/components/ui/ErrorPageContent";

export default function SectorsError({ error, reset }: RouteErrorProps) {
  return (
    <ErrorPageContent
      error={error}
      reset={reset}
      title="Couldn't load sectors"
      description="The sectors page failed to load. This may be a temporary issue."
      logPrefix="Sectors page error"
      navigationLinks={[{ href: "/dashboard", label: "Dashboard" }]}
    />
  );
}
