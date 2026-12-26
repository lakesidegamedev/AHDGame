"use client";

import { useState } from "react";
import { Button } from "@/components/ui/Button";
import AppointSenatorModal from "./AppointSenatorModal";

export function SenateAppointmentButton({
  state,
  senateClass,
}: {
  state: string;
  senateClass: number;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button onClick={() => setOpen(true)}>Appoint replacement</Button>
      {open && (
        <AppointSenatorModal
          state={state}
          senateClass={senateClass}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
