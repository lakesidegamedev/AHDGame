"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import type { CreatorSeatOffer } from "@/lib/creatorSeats/creatorSeat";
import { PENDING_CREATOR_CODE_KEY } from "@/lib/creatorSeats/pendingCode";

function seatCount(seats: number): string {
  return seats === 1 ? "1 seat" : `${seats} seats`;
}

/** The creator's seat choice, shown on the code page once they are signed in. */
export function CreatorSeatPicker({ code, offer }: { code: string; offer: CreatorSeatOffer }) {
  const [current, setCurrent] = useState(offer);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    try {
      if (offer.status === "needs-character") {
        window.sessionStorage.setItem(PENDING_CREATOR_CODE_KEY, code);
      } else {
        window.sessionStorage.removeItem(PENDING_CREATOR_CODE_KEY);
      }
    } catch {
      // Storage can be blocked. The creator can still reopen their link.
    }
  }, [code, offer.status]);

  const takeSeat = async (nppId: string, officeType: string) => {
    setBusyKey(`${nppId}:${officeType}`);
    setError("");
    try {
      const res = await fetch("/api/world-access/creator-seat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, nppId, officeType }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        officeLabel?: string;
        seats?: number;
      };
      if (!res.ok) {
        setError(data.error || "Could not take that seat.");
        return;
      }
      setCurrent({
        status: "claimed",
        officeLabel: data.officeLabel ?? "",
        seats: data.seats ?? 1,
      });
    } catch {
      setError("Network error while taking the seat. Please try again.");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="border-t border-card-border pt-6">
      <h2 className="text-heading font-semibold text-foreground">Your creator seat</h2>
      {error && (
        <p role="alert" className="mt-2 text-body-sm text-error">
          {error}
        </p>
      )}
      {current.status === "needs-character" && (
        <p className="mt-1 text-body-sm text-muted">
          Create your character first. The country, region and party you pick decide which seats you
          can take over. We will bring you back here to choose one.
        </p>
      )}
      {current.status === "already-in-office" && (
        <p className="mt-1 text-body-sm text-muted">
          Your character already holds an office, so this code cannot give you another one.
        </p>
      )}
      {current.status === "claimed" && (
        <p className="mt-1 text-body-sm text-foreground">
          You took over as {current.officeLabel} with {seatCount(current.seats)}. You keep it until
          the next election, then you have to win it.
        </p>
      )}
      {current.status === "open" && current.options.length === 0 && (
        <p className="mt-1 text-body-sm text-muted">
          No seat is free right now. Your party may hold none in your region, or an election there
          is close. Your code is still good, so try again after the election.
        </p>
      )}
      {current.status === "open" && current.options.length > 0 && (
        <>
          <p className="mt-1 text-body-sm text-muted">
            Choose a computer-run politician from your party to take seats from. You can receive up
            to 10% of a parliament and keep it until the next election. Other players will see that
            it came from a creator code.
          </p>
          <ul className="mt-4 space-y-3">
            {current.options.map((option) => {
              const key = `${option.nppId}:${option.officeType}`;
              return (
                <li
                  key={key}
                  className="flex items-center justify-between gap-3 rounded-lg border border-card-border p-4"
                >
                  <div className="min-w-0">
                    <p className="font-semibold text-foreground">{option.officeLabel}</p>
                    <p className="text-body-sm text-muted">
                      {option.seats < option.holderSeats
                        ? `${option.seats} of the ${option.holderSeats} seats held by ${option.holderName}`
                        : `${seatCount(option.seats)}, held by ${option.holderName}`}
                    </p>
                  </div>
                  <Button
                    type="button"
                    className="shrink-0 whitespace-nowrap"
                    isLoading={busyKey === key}
                    disabled={busyKey !== null}
                    onClick={() => takeSeat(option.nppId, option.officeType)}
                  >
                    Take seat
                  </Button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
