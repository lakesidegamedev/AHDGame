"use client";

import { useReducer, useEffect, useCallback, useId } from "react";
import Link from "next/link";
import { LocalTime } from "@/components/time/LocalTime";

interface MailReport {
  _id: string;
  mailId: string;
  reportedByUserId: string;
  status: "pending" | "dismissed" | "actioned";
  adminNote?: string;
  reviewedAt?: string;
  createdAt: string;
  mail?: {
    fromCharacterName: string;
    fromCharacterSequentialId: number;
    toCharacterName: string;
    toCharacterSequentialId: number;
    subject: string;
    body: string;
  };
}

type StatusFilter = "pending" | "dismissed" | "actioned" | "all";

interface State {
  reports: MailReport[];
  loading: boolean;
  statusFilter: StatusFilter;
  expandedId: string | null;
}

type Action =
  | { type: "LOAD_START" }
  | { type: "LOAD_SUCCESS"; reports: MailReport[] }
  | { type: "SET_STATUS_FILTER"; filter: StatusFilter }
  | { type: "SET_EXPANDED"; id: string | null };

const initialState: State = {
  reports: [],
  loading: true,
  statusFilter: "pending",
  expandedId: null,
};

function reducer(state: State, action: Action): State {
  switch (action.type) {
    case "LOAD_START":
      return { ...state, loading: true };
    case "LOAD_SUCCESS":
      return { ...state, loading: false, reports: action.reports };
    case "SET_STATUS_FILTER":
      return { ...state, statusFilter: action.filter };
    case "SET_EXPANDED":
      return { ...state, expandedId: action.id };
    default:
      return state;
  }
}

const conversationHref = (reportId: string, backHref?: string) => {
  const base = `/control/support/mail-reports/${reportId}`;
  if (!backHref) return base;
  return `${base}?back=${encodeURIComponent(backHref)}`;
};

export function MailReportsTab({ backHref }: { backHref?: string }) {
  const disclosureId = useId();
  const [state, dispatch] = useReducer(reducer, initialState);
  const { reports, loading, statusFilter, expandedId } = state;

  const fetchReports = useCallback(async () => {
    dispatch({ type: "LOAD_START" });
    const params = new URLSearchParams();
    if (statusFilter !== "all") params.set("status", statusFilter);
    const res = await fetch(`/api/admin/mail-reports?${params}`);
    if (res.ok) {
      const data = await res.json();
      dispatch({ type: "LOAD_SUCCESS", reports: data.reports ?? [] });
    } else {
      dispatch({ type: "LOAD_SUCCESS", reports: [] });
    }
  }, [statusFilter]);

  useEffect(() => {
    fetchReports();
  }, [fetchReports]);

  const statusBadge = (s: MailReport["status"]) => {
    const cls =
      s === "pending"
        ? "bg-yellow-500/20 text-yellow-400"
        : s === "dismissed"
          ? "bg-zinc-500/20 text-zinc-400"
          : "bg-green-500/20 text-green-400";
    return (
      <span className={`text-body-sm font-semibold uppercase px-1.5 py-0.5 rounded ${cls}`}>
        {s}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex gap-2 flex-wrap">
        {(["pending", "all", "dismissed", "actioned"] as StatusFilter[]).map((s) => (
          <button
            key={s}
            onClick={() => dispatch({ type: "SET_STATUS_FILTER", filter: s })}
            className={`px-3 py-1 rounded-lg text-body-sm font-medium transition-colors ${
              statusFilter === s
                ? "border bg-primary text-primary-foreground border-transparent"
                : "text-muted hover:text-foreground"
            }`}
          >
            {s.charAt(0).toUpperCase() + s.slice(1)}
          </button>
        ))}
      </div>

      {loading && <p className="text-body text-muted py-4 text-center">Loading reports…</p>}
      {!loading && reports.length === 0 && (
        <p className="text-body text-muted py-4 text-center">No reports found.</p>
      )}

      {!loading &&
        reports.map((report) => {
          const isExpanded = expandedId === report._id;
          const viewHref = conversationHref(report._id, backHref);
          const detailsId = `${disclosureId}-${report._id}`;
          return (
            <div key={report._id} className="rounded-xl border border-card-border bg-card">
              <div className="flex items-start justify-between gap-4 p-4">
                <div className="min-w-0 flex-1 space-y-0.5 text-body-sm text-muted">
                  <button
                    type="button"
                    aria-expanded={isExpanded}
                    aria-controls={detailsId}
                    className="block w-full cursor-pointer text-left"
                    onClick={() =>
                      dispatch({ type: "SET_EXPANDED", id: isExpanded ? null : report._id })
                    }
                  >
                    <span className="flex items-center gap-2 flex-wrap">
                      {statusBadge(report.status)}
                      <span className="text-body-sm text-muted">
                        <LocalTime
                          value={report.createdAt}
                          options={{
                            month: "short",
                            day: "numeric",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          }}
                        />
                      </span>
                    </span>
                    {report.mail ? (
                      <span className="block truncate text-body font-medium text-foreground">
                        {report.mail.subject}
                      </span>
                    ) : (
                      <span className="block italic">Mail deleted</span>
                    )}
                  </button>
                  {report.mail && (
                    <>
                      From{" "}
                      <Link
                        href={`/character/${report.mail.fromCharacterSequentialId}`}
                        className="text-primary hover:underline"
                      >
                        {report.mail.fromCharacterName}
                      </Link>
                      {" → "}
                      <Link
                        href={`/character/${report.mail.toCharacterSequentialId}`}
                        className="text-primary hover:underline"
                      >
                        {report.mail.toCharacterName}
                      </Link>
                    </>
                  )}
                </div>

                <Link
                  href={viewHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="shrink-0 rounded-lg border border-primary/30 bg-primary/10 px-3 py-1.5 text-body-sm font-medium text-primary transition-colors hover:bg-primary/15"
                >
                  View conversation ↗
                </Link>
              </div>

              <div
                id={detailsId}
                hidden={!isExpanded}
                className="border-t border-card-border/50 px-4 pb-4 pt-4 space-y-3"
              >
                {report.adminNote && (
                  <p className="text-body-sm text-muted">
                    <span className="font-semibold">Staff note:</span> {report.adminNote}
                  </p>
                )}
                <p className="text-body-sm text-muted">
                  Open the conversation page to read the full thread and take moderation action.
                </p>
                <Link
                  href={viewHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex text-body font-medium text-primary hover:underline"
                >
                  Open reported conversation ↗
                </Link>
                {backHref && (
                  <p className="text-body-sm text-muted">
                    Or return to{" "}
                    <Link href={backHref} className="text-primary hover:underline">
                      mail reports list
                    </Link>
                    .
                  </p>
                )}
              </div>
            </div>
          );
        })}
    </div>
  );
}
