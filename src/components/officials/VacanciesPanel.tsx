"use client";
import { displayCanadianRegionCode } from "@/lib/countries/ca/regionCodes";
import { regionUrl } from "@/lib/urls";

import { useState } from "react";
import Link from "next/link";
import { StateFlag } from "@/components/StateFlag";
import AppointSenatorModal from "../governors/AppointSenatorModal";

interface SenateVacancy {
  state: string;
  senateClass: number;
}

interface GovernorVacancy {
  state: string;
  countryId?: string;
}

interface VacanciesPanelProps {
  senateVacancies: SenateVacancy[];
  houseVacancies: Array<{ state: string; district?: number }>;
  governorVacancies: GovernorVacancy[];
  isGovernor: boolean;
  governorState?: string;
}

export default function VacanciesPanel({
  senateVacancies,
  houseVacancies,
  governorVacancies,
  isGovernor,
  governorState,
}: VacanciesPanelProps) {
  const [appointModalOpen, setAppointModalOpen] = useState(false);
  const [selectedVacancy, setSelectedVacancy] = useState<SenateVacancy | null>(null);

  const handleAppointClick = (vacancy: SenateVacancy) => {
    setSelectedVacancy(vacancy);
    setAppointModalOpen(true);
  };

  const hasVacancies =
    senateVacancies.length > 0 || houseVacancies.length > 0 || governorVacancies.length > 0;

  if (!hasVacancies) {
    return (
      <div className="rounded-xl border border-card-border bg-card p-8 text-center shadow-card">
        <p className="text-body text-muted">All tracked offices are currently filled.</p>
      </div>
    );
  }

  return (
    <>
      <div className="rounded-xl border border-card-border bg-card p-6 shadow-card">
        <h2 className="mb-4 text-heading font-semibold text-foreground">Current vacancies</h2>

        {senateVacancies.length > 0 && (
          <div className="mb-4">
            <h3 className="mb-2 text-body-lg font-medium text-foreground">US Senate</h3>
            <div className="space-y-2">
              {senateVacancies.map((vacancy, index) => {
                const canAppoint = isGovernor && governorState === vacancy.state;

                return (
                  <div
                    key={index}
                    className="flex items-center justify-between gap-2 rounded-lg border border-card-border bg-card-elevated px-3 py-2"
                  >
                    <Link
                      href={regionUrl("US", vacancy.state)}
                      className="inline-flex items-center gap-2 text-body text-foreground transition-colors hover:text-primary hover:underline"
                    >
                      <StateFlag stateId={vacancy.state} size="sm" />
                      <span>
                        {displayCanadianRegionCode(vacancy.state)}, Class {vacancy.senateClass}
                      </span>
                    </Link>
                    {canAppoint && (
                      <button
                        onClick={() => handleAppointClick(vacancy)}
                        className="rounded-md bg-primary px-3 py-1 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-primary-dark"
                      >
                        Appoint replacement
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {houseVacancies.length > 0 && (
          <div className="mb-4">
            <h3 className="mb-2 text-body-lg font-medium text-foreground">US House</h3>
            <div className="space-y-2">
              {houseVacancies.map((vacancy, index) => (
                <div
                  key={index}
                  className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body text-foreground"
                >
                  <Link
                    href={regionUrl("US", vacancy.state)}
                    className="inline-flex items-center gap-2 transition-colors hover:text-primary hover:underline"
                  >
                    <StateFlag stateId={vacancy.state} size="sm" />
                    <span>
                      {displayCanadianRegionCode(vacancy.state)}
                      {vacancy.district ? `-${vacancy.district}` : ""} (vacant)
                    </span>
                  </Link>
                </div>
              ))}
            </div>
          </div>
        )}

        {governorVacancies.length > 0 && (
          <div>
            <h3 className="mb-2 text-body-lg font-medium text-foreground">Governors</h3>
            <div className="space-y-2">
              {governorVacancies.map((vacancy, index) => (
                <div
                  key={index}
                  className="rounded-lg border border-card-border bg-card-elevated px-3 py-2 text-body text-foreground"
                >
                  <Link
                    href={regionUrl(vacancy.countryId ?? "US", vacancy.state)}
                    className="inline-flex items-center gap-2 transition-colors hover:text-primary hover:underline"
                  >
                    <StateFlag stateId={vacancy.state} size="sm" />
                    <span>{displayCanadianRegionCode(vacancy.state)} (vacant)</span>
                  </Link>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {appointModalOpen && selectedVacancy && (
        <AppointSenatorModal
          state={selectedVacancy.state}
          senateClass={selectedVacancy.senateClass}
          onClose={() => {
            setAppointModalOpen(false);
            setSelectedVacancy(null);
          }}
        />
      )}
    </>
  );
}
