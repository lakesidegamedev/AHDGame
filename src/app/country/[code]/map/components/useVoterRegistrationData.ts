import { useEffect, useState } from "react";
import type { MapVoterRegistration } from "@/lib/map/voterRegistrationService";

type RegistrationData = {
  countryId: string;
  status: "loading" | "ready" | "error";
  states: Record<string, MapVoterRegistration>;
};
export function useVoterRegistrationData(mode: string, countryId: string): RegistrationData {
  const [data, setData] = useState<RegistrationData>({
    countryId: "",
    status: "loading",
    states: {},
  });
  useEffect(() => {
    if (mode !== "voterRegistration") return;
    const controller = new AbortController();
    setData({ countryId, status: "loading", states: {} });
    void fetch(`/api/map/voter-registration?countryId=${encodeURIComponent(countryId)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Registration unavailable");
        return (await response.json()) as Record<string, MapVoterRegistration>;
      })
      .then((states) => {
        if (!controller.signal.aborted) setData({ countryId, status: "ready", states });
      })
      .catch(() => {
        if (!controller.signal.aborted) setData({ countryId, status: "error", states: {} });
      });
    return () => controller.abort();
  }, [countryId, mode]);
  return data.countryId === countryId ? data : { countryId, status: "loading", states: {} };
}

export function registrationCell(id: string, data: RegistrationData) {
  const row = data.states[id];
  if (!row)
    return {
      color: "#334155",
      label: id,
      tooltip: [
        data.status === "loading"
          ? "Loading registration"
          : data.status === "error"
            ? "Registration unavailable"
            : "No registration data recorded",
      ],
    };
  return {
    color: row.leadColor ?? "#334155",
    label:
      row.leadingPartyName && row.share !== null
        ? `${row.leadingPartyName} ${row.share.toFixed(1)}%`
        : "No party leader recorded",
    tooltip: row.tooltip,
  };
}
