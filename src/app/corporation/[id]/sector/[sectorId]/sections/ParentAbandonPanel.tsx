"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { abandonSectorRequest } from "@/lib/corporations/abandonSectorClient";
import { apiErrorText } from "@/lib/errors/catalog";
import type { SectorData, Financials, CorporationRef } from "../types";
import AbandonPanel from "./AbandonPanel";

interface ParentAbandonPanelProps {
  sector: SectorData;
  financials: Financials | null;
  corporation: CorporationRef;
}

export default function ParentAbandonPanel({
  sector,
  financials,
  corporation,
}: ParentAbandonPanelProps) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [abandoning, setAbandoning] = useState(false);
  const [error, setError] = useState("");

  const handleConfirm = async () => {
    setAbandoning(true);
    try {
      const { ok, cancelled, data } = await abandonSectorRequest(
        String(corporation._id),
        String(sector._id)
      );
      if (ok) {
        router.push(`/corporation/${corporation._id}`);
      } else if (!cancelled) {
        setError(apiErrorText(data, "Failed to abandon sector"));
      }
    } catch {
      setError("Network error");
    } finally {
      setAbandoning(false);
      setConfirm(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl">
      <AbandonPanel
        sector={sector}
        financials={financials}
        corporation={corporation}
        abandonConfirm={confirm}
        abandoning={abandoning}
        onConfirm={handleConfirm}
        onCancel={() => setConfirm(false)}
        onShowConfirm={() => setConfirm(true)}
      />
      {error && <p className="mt-2 text-body-sm text-error">{error}</p>}
    </div>
  );
}
