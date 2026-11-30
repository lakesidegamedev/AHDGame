"use client";

import { BlendOptionPicker } from "./BlendOptionPicker";
import { useState } from "react";
import { BLEND, FONT, BLEND_LABEL } from "@/components/blend/tokens";
import type { OpsRowVM, OpsBranchVM, OpsTreeVM } from "./campaignBlendViewModel";
import type { CampaignMediaSpendingReceipt } from "@/lib/campaigns/dto/campaignView";
import { formatCurrencyCodeAmount } from "@/lib/currency/formatCurrencyCodeAmount";
import { formatPercent, formatPercentagePoints } from "@/lib/ui/numbers";
import type { UpgradeCategory } from "@/lib/campaigns/upgradeCosts";

export interface BlendOpsSectionProps {
  rows: OpsRowVM[];
  mediaSpendingReceipt?: CampaignMediaSpendingReceipt;
  /** Total invested line under the heading. */
  investedLine: string;
  /** Whether the viewer may buy anything at all. */
  canAct: boolean;
  /** Which lever's purchase is currently in flight, as "category" or "category:branch". */
  pending: string | null;
  onToggle: (category: UpgradeCategory) => void;
  onUnlock: (category: UpgradeCategory, targetId?: string) => void;
  onUpgrade: (category: UpgradeCategory, branch: "a" | "b" | "c") => void;
  /** Change the opposition-research target. Omitted for viewers who may not. */
  onRetarget?: (targetId: string) => void;
  variant?: "desktop" | "mobile";
}

function actionButtonStyle(enabled: boolean): React.CSSProperties {
  return {
    width: "100%",
    border: 0,
    borderRadius: 8,
    padding: 6,
    font: "inherit",
    fontSize: 12,
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: ".08em",
    ...(enabled
      ? { background: BLEND.ink, color: "#14141c", cursor: "pointer" }
      : { background: BLEND.hairlineStrong, color: BLEND.muted, cursor: "not-allowed" }),
  };
}

function BranchCard({
  branch,
  color,
  canAct,
  pending,
  onUpgrade,
}: {
  branch: OpsBranchVM;
  color: string;
  canAct: boolean;
  pending: boolean;
  onUpgrade: () => void;
}) {
  const enabled = canAct && branch.actionable && branch.affordable && !pending;
  const label = pending ? "Working" : !branch.affordable ? "Can't Afford" : "Upgrade";

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        border: `1px solid ${BLEND.hairlineStrong}`,
        background: BLEND.inset,
        padding: 14,
      }}
    >
      <div
        style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}
      >
        <span style={{ fontFamily: FONT.sans, fontSize: 16, fontWeight: 600 }}>{branch.label}</span>
        <span style={{ fontFamily: FONT.mono, fontSize: 14, color }}>{branch.level}</span>
      </div>
      <p
        style={{
          margin: "4px 0 10px",
          fontFamily: FONT.sans,
          fontSize: 12,
          lineHeight: 1.5,
          color: BLEND.muted,
        }}
      >
        {branch.description}
      </p>
      <div style={{ marginBottom: 10, display: "flex", gap: 4 }}>
        {branch.segments.map((s, i) => (
          <i key={i} style={s} />
        ))}
      </div>

      {branch.statusText ? (
        <div style={{ ...BLEND_LABEL, marginTop: "auto" }}>{branch.statusText}</div>
      ) : null}

      {branch.actionable && canAct ? (
        <div style={{ marginTop: "auto" }}>
          <div
            style={{
              marginBottom: 5,
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <span style={{ fontFamily: FONT.sans, fontSize: 12, color: BLEND.muted }}>
              {branch.effect}
            </span>
            <span
              style={{
                fontFamily: FONT.mono,
                fontSize: 12,
                color: BLEND.muted,
                whiteSpace: "nowrap",
              }}
            >
              {branch.costText}
            </span>
          </div>
          {branch.maintenanceText ? (
            <div
              style={{
                marginBottom: 6,
                fontFamily: FONT.mono,
                fontSize: 12,
                color: "rgba(234,179,8,.75)",
              }}
            >
              {branch.maintenanceText}
            </div>
          ) : null}
          <button
            type="button"
            disabled={!enabled}
            onClick={onUpgrade}
            style={actionButtonStyle(enabled)}
          >
            {label}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Tree({
  tree,
  color,
  canAct,
  category,
  pending,
  onUnlock,
  onUpgrade,
  onRetarget,
  variant,
}: {
  tree: OpsTreeVM;
  color: string;
  canAct: boolean;
  category: UpgradeCategory;
  pending: string | null;
  onUnlock: (targetId?: string) => void;
  onUpgrade: (branch: "a" | "b" | "c") => void;
  onRetarget?: (targetId: string) => void;
  variant: "desktop" | "mobile";
}) {
  const [retargeting, setRetargeting] = useState(false);
  /**
   * The target chosen for a lever that has not been unlocked yet.
   *
   * The starter purchase is what SETS the first target — the route resolves
   * `targetId ?? campaign.oppositionTargetId` and refuses without one — while
   * `/retarget` exists to CHANGE an existing target and refuses until the
   * operation is bought. Sending the first pick to retarget therefore deadlocks
   * the two against each other: "must be purchased before retargeting" from one
   * and "target required" from the other, with no order that satisfies both.
   * Before the unlock the pick is held here and travels with it.
   */
  const [pendingTarget, setPendingTarget] = useState<{ id: string; name: string } | null>(null);
  const unlockPending = pending === category;
  const chosenTargetName = tree.targetName ?? pendingTarget?.name ?? null;
  // A lever that needs a target cannot be bought without one, so the button
  // says why instead of failing at the route.
  const targetSatisfied = !tree.requiresTarget || chosenTargetName != null;
  const unlockEnabled = canAct && tree.starterAffordable && targetSatisfied && !unlockPending;

  return (
    <div
      style={{
        padding: variant === "mobile" ? "12px 0 16px" : "4px 0 22px",
        borderBottom: "1px solid rgba(42,42,61,.6)",
      }}
    >
      <div
        style={{
          marginBottom: variant === "mobile" ? 12 : 14,
          padding: variant === "mobile" ? "11px 12px" : "12px 14px",
          borderLeft: `2px solid ${color}`,
          background: "rgba(255,255,255,.02)",
        }}
      >
        {tree.unlocked ? (
          <>
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <span style={{ fontFamily: FONT.sans, fontSize: 14, fontWeight: 600, color }}>
                Operation active
              </span>
              <span
                style={{
                  fontFamily: FONT.mono,
                  fontSize: 12,
                  letterSpacing: ".1em",
                  color: BLEND.positive,
                }}
              >
                UNLOCKED
              </span>
            </div>
            <p
              style={{
                margin: "4px 0 0",
                fontFamily: FONT.sans,
                fontSize: 14,
                color: BLEND.muted,
              }}
            >
              {tree.starterEffect}
            </p>
          </>
        ) : (
          <>
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: 12,
              }}
            >
              <span style={{ fontFamily: FONT.sans, fontSize: 14, fontWeight: 600, color }}>
                Unlock operation
              </span>
              <span style={{ fontFamily: FONT.mono, fontSize: 12, color: BLEND.muted }}>
                {tree.starterCostText}
              </span>
            </div>
            <p
              style={{
                margin: "4px 0 10px",
                fontFamily: FONT.sans,
                fontSize: 14,
                color: BLEND.muted,
              }}
            >
              {tree.starterEffect}
            </p>
            {canAct ? (
              <button
                type="button"
                disabled={!unlockEnabled}
                onClick={() => onUnlock(pendingTarget?.id)}
                style={actionButtonStyle(unlockEnabled)}
              >
                {unlockPending
                  ? "Working"
                  : !tree.starterAffordable
                    ? "Insufficient resources"
                    : !targetSatisfied
                      ? "Choose a target first"
                      : "Unlock"}
              </button>
            ) : null}
          </>
        )}
      </div>

      {/* Shown whether or not a target is set. The block used to be gated on
          `tree.targetName`, so the only control that opens the picker lived
          inside the panel that appeared once you already had a target — there
          was no way to choose the first one, and every branch below describes
          what it does "to your target". Drawn before the unlock too: picking
          who you are researching is the first decision, not one you make after
          spending eight actions. */}
      {tree.requiresTarget ? (
        <div
          style={{
            marginBottom: 14,
            padding: "10px 14px",
            border: `1px solid ${BLEND.hairlineStrong}`,
            background: BLEND.inset,
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <span style={{ ...BLEND_LABEL, flexShrink: 0 }}>
              {chosenTargetName ? (tree.unlocked ? "Current target" : "Target") : "No target yet"}
            </span>
            <span style={{ display: "flex", alignItems: "baseline", gap: 10, minWidth: 0 }}>
              <span
                style={{
                  fontFamily: FONT.sans,
                  fontSize: 14,
                  fontWeight: 600,
                  color: chosenTargetName ? BLEND.ink : BLEND.muted,
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {chosenTargetName ?? "Nobody is being researched"}
              </span>
              {tree.targetOptions.length > 0 && (onRetarget || !tree.unlocked) ? (
                <button
                  type="button"
                  onClick={() => setRetargeting((v) => !v)}
                  style={{
                    ...BLEND_LABEL,
                    border: 0,
                    background: "transparent",
                    padding: 0,
                    cursor: "pointer",
                    flexShrink: 0,
                  }}
                >
                  {retargeting ? "Cancel" : chosenTargetName ? "Change" : "Choose"}
                </button>
              ) : null}
            </span>
          </div>

          {tree.targetOptions.length === 0 ? (
            <p
              style={{
                margin: "6px 0 0",
                fontFamily: FONT.sans,
                fontSize: 12,
                color: BLEND.mutedDim,
              }}
            >
              Nobody is standing against you in this race yet.
            </p>
          ) : null}

          {retargeting && tree.targetOptions.length > 0 ? (
            <div style={{ marginTop: 10 }}>
              <BlendOptionPicker
                placeholder="Search the field…"
                options={tree.targetOptions}
                onPick={(id) => {
                  setRetargeting(false);
                  const picked = tree.targetOptions.find((o) => o.id === id);
                  if (tree.unlocked && onRetarget) {
                    // Bought already: this is a change, and the route that
                    // handles changes is the one that charges a cooldown.
                    onRetarget(id);
                  } else {
                    // Not bought yet: hold it for the unlock, which is what
                    // sets the first target.
                    setPendingTarget(picked ? { id, name: picked.name } : null);
                  }
                }}
              />
              <p
                style={{
                  margin: "6px 0 0",
                  fontFamily: FONT.sans,
                  fontSize: 12,
                  color: BLEND.mutedDim,
                }}
              >
                {tree.unlocked
                  ? "Changing target keeps every level you have bought. It puts retargeting on cooldown for six turns."
                  : "Unlocking the operation opens it on whoever is named here."}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}

      <div
        style={
          variant === "mobile"
            ? {
                display: "flex",
                flexDirection: "column",
                gap: 10,
                opacity: tree.unlocked ? 1 : 0.5,
              }
            : {
                display: "grid",
                gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
                gap: 12,
                opacity: tree.unlocked ? 1 : 0.5,
              }
        }
      >
        {tree.branches.map((b) => (
          <BranchCard
            key={b.key}
            branch={b}
            color={color}
            canAct={canAct}
            pending={pending === `${category}:${b.key}`}
            onUpgrade={() => onUpgrade(b.key)}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * The Blend strategic-operations board. Rows expand in place rather than
 * opening the overlay modal the current build uses.
 */
function MediaSpendingReceipt({ receipt }: { receipt: CampaignMediaSpendingReceipt }) {
  const money = (amount: number) => formatCurrencyCodeAmount(amount, receipt.currencyCode);
  const entries = [
    ["Requested", money(receipt.requested)],
    ["Filled", formatPercent(receipt.fillRatio * 100)],
    ["Paid", money(receipt.paid)],
    ["Returned", money(receipt.refunded)],
    [
      "Favorability before caps",
      receipt.favorabilityPoints === null
        ? "Pending"
        : formatPercentagePoints(receipt.favorabilityPoints, 2),
    ],
  ];
  return (
    <div style={{ padding: "12px 0", fontSize: 13 }}>
      <p style={{ margin: 0, fontWeight: 600 }}>Latest settled order · Turn {receipt.orderTurn}</p>
      <dl style={{ display: "flex", flexWrap: "wrap", gap: "8px 20px", margin: "8px 0 0" }}>
        {entries.map(([label, value]) => (
          <div key={label}>
            <dt style={{ color: BLEND.muted }}>{label}</dt>
            <dd style={{ margin: 0, fontFamily: FONT.mono }}>{value}</dd>
          </div>
        ))}
      </dl>
      {receipt.fallback ? (
        <p style={{ margin: "8px 0 0", color: BLEND.muted }}>
          No eligible outlet was available. The order used the reduced coverage option.
        </p>
      ) : null}
    </div>
  );
}

export function BlendOpsSection({
  rows,
  mediaSpendingReceipt,
  investedLine,
  canAct,
  pending,
  onToggle,
  onUnlock,
  onUpgrade,
  onRetarget,
  variant = "desktop",
}: BlendOpsSectionProps) {
  const mobile = variant === "mobile";

  return (
    <section
      style={{
        padding: mobile ? "18px 16px" : "24px 26px",
        borderBottom: mobile ? undefined : `1px solid ${BLEND.hairlineStrong}`,
      }}
    >
      <h2
        style={{
          margin: mobile ? "0 0 12px" : "0 0 4px",
          fontFamily: FONT.sans,
          fontSize: mobile ? 20 : 23,
          fontWeight: 600,
        }}
      >
        Strategic operations
      </h2>
      {!mobile ? (
        <p
          style={{
            margin: "0 0 18px",
            fontFamily: FONT.sans,
            fontSize: 14,
            lineHeight: 1.55,
            color: BLEND.muted,
          }}
        >
          {investedLine}
        </p>
      ) : null}

      {rows.map((row) => (
        <div key={row.key}>
          <button
            type="button"
            aria-expanded={row.expanded}
            onClick={() => onToggle(row.key)}
            style={
              mobile
                ? {
                    display: "block",
                    width: "100%",
                    textAlign: "left",
                    padding: "12px 0",
                    border: 0,
                    borderBottom: "1px solid rgba(42,42,61,.6)",
                    background: "transparent",
                    cursor: "pointer",
                    font: "inherit",
                    color: BLEND.ink,
                  }
                : {
                    display: "grid",
                    gridTemplateColumns: "210px minmax(0, 1fr) 118px 56px 22px",
                    alignItems: "center",
                    gap: 18,
                    width: "100%",
                    padding: "14px 0",
                    border: 0,
                    borderBottom: `1px solid ${row.expanded ? "transparent" : "rgba(42,42,61,.6)"}`,
                    background: row.expanded ? "rgba(255,255,255,.02)" : "transparent",
                    textAlign: "left",
                    cursor: "pointer",
                    font: "inherit",
                    color: BLEND.ink,
                  }
            }
          >
            {mobile ? (
              <>
                <div
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <span style={{ fontFamily: FONT.sans, fontSize: 16, fontWeight: 600 }}>
                    {row.label}
                  </span>
                  <span style={{ display: "flex", alignItems: "baseline", gap: 9 }}>
                    <span style={{ fontFamily: FONT.mono, fontSize: 14, color: row.color }}>
                      {row.level}
                    </span>
                    <span style={{ fontFamily: FONT.mono, fontSize: 14, color: BLEND.mutedDim }}>
                      {row.expanded ? "−" : "+"}
                    </span>
                  </span>
                </div>
                <div style={{ marginTop: 8, display: "flex", gap: 3 }}>
                  {row.segments.map((s, i) => (
                    <i key={i} style={s} />
                  ))}
                </div>
                {/* Mobile showed neither the current effect nor a price: the
                    reader got a bar and a plus. The desktop row carries both,
                    and the briefing card that used to list the costs is gone,
                    so this row has to answer "what does this buy" on its own. */}
                <div
                  style={{
                    marginTop: 7,
                    fontFamily: FONT.sans,
                    fontSize: 12,
                    color: BLEND.muted,
                  }}
                >
                  {row.effect}
                </div>
                {row.nextStep ? (
                  <div
                    style={{
                      marginTop: 2,
                      fontFamily: FONT.mono,
                      fontSize: 12,
                      color: BLEND.mutedDimmer,
                    }}
                  >
                    NEXT {row.nextStep.effect} · {row.nextStep.costText}
                  </div>
                ) : null}
              </>
            ) : (
              <>
                <span>
                  <span
                    style={{
                      display: "block",
                      fontFamily: FONT.sans,
                      fontSize: 16,
                      fontWeight: 600,
                    }}
                  >
                    {row.label}
                  </span>
                  <span
                    style={{
                      display: "block",
                      marginTop: 2,
                      fontFamily: FONT.sans,
                      fontSize: 12,
                      color: BLEND.mutedDim,
                    }}
                  >
                    {row.description}
                  </span>
                </span>
                <span style={{ display: "flex", gap: 3 }}>
                  {row.segments.map((s, i) => (
                    <i key={i} style={s} />
                  ))}
                </span>
                <span style={{ fontFamily: FONT.sans, fontSize: 12, color: BLEND.muted }}>
                  {row.effect}
                  {row.nextStep ? (
                    <span
                      style={{
                        display: "block",
                        marginTop: 2,
                        fontFamily: FONT.mono,
                        fontSize: 12,
                        color: BLEND.mutedDimmer,
                      }}
                    >
                      NEXT {row.nextStep.effect} · {row.nextStep.costText}
                    </span>
                  ) : null}
                </span>
                <span
                  style={{
                    textAlign: "right",
                    fontFamily: FONT.mono,
                    fontSize: 16,
                    color: row.color,
                  }}
                >
                  {row.level}
                </span>
                <span
                  style={{
                    textAlign: "right",
                    fontFamily: FONT.mono,
                    fontSize: 14,
                    color: BLEND.mutedDim,
                  }}
                >
                  {row.expanded ? "−" : "+"}
                </span>
              </>
            )}
          </button>

          {row.expanded && row.key === "mediaSpending" && mediaSpendingReceipt ? (
            <MediaSpendingReceipt receipt={mediaSpendingReceipt} />
          ) : null}
          {row.expanded && row.tree ? (
            <Tree
              tree={row.tree}
              color={row.color}
              canAct={canAct}
              category={row.key}
              pending={pending}
              onUnlock={(targetId) => onUnlock(row.key, targetId)}
              onUpgrade={(b) => onUpgrade(row.key, b)}
              onRetarget={onRetarget}
              variant={variant}
            />
          ) : null}
        </div>
      ))}
    </section>
  );
}
