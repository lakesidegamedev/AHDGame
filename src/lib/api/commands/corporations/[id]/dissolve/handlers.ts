import { repayDissolutionBankLoans } from "@/lib/corporations/dissolutionBankLoanPayoff";
import { z } from "zod";
import { parseJsonBody } from "@/lib/api/validate";
import { assertDissolutionClaimsSettled } from "@/lib/corporations/assertDissolutionClaimsSettled";
import { withAtomicEconomicCommand } from "@/lib/api/withAtomicEconomicCommand";
import { afterCommit } from "@/lib/db/sessionDb";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { executeCorporationBondDefaultDissolution } from "@/lib/bonds/executeCorporationBondDefaultDissolution";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { recordAudit } from "@/lib/audit/recordAudit";
import { previewQuickDissolve } from "@/lib/corporations/previewQuickDissolve";
import {
  corporationDissolutionAgeBlock,
  dissolutionAgeBlockedMessage,
} from "@/lib/corporations/dissolutionAgeGuard";
import { withCorporationSettlementLock } from "@/lib/corporations/settlementLock";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationVotesCollection } from "@/lib/db/repositories/corporationVotes";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { getHomeCurrency, loadCharacterFxRate } from "@/lib/currency/characterFunds";
import type { Document } from "mongodb";
interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(_request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const { id } = await params;
    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;

    const ceoCheck = requireCeo(corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const preview = await previewQuickDissolve(db, corporation);
    return NextResponse.json({ success: true, preview });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(
      `api/corporations/[id]/dissolve:${auth.user.userId}`,
      10,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(
      request,
      z.object({
        settleBonds: z.boolean().optional(),
        bankLoanPayoff: z.number().finite().nonnegative().default(0),
      }),
      {
        allowEmpty: true,
      }
    );
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);
    const body = parsed.data;
    return await withAtomicEconomicCommand(await getDb(), async (db) => {
      const paused = await requireCorporationActionsEnabled(db);
      if (paused) return paused;
      const resolved = await resolveCorporation(db, id);
      if (!resolved.ok) return resolved.response;
      const ceoCheck = requireCeo(resolved.corporation, auth.user);
      if (ceoCheck) return ceoCheck;
      const corporation = await assertDissolutionClaimsSettled(db, resolved.corporation, {
        settleBankLoans: true,
      });

      const currentTurn = await getCurrentTurn(db);
      const ageBlock = corporationDissolutionAgeBlock(corporation.foundedAtTurn, currentTurn);
      if (ageBlock.blocked) {
        return errorResponse(400, dissolutionAgeBlockedMessage(ageBlock.turnsRemaining));
      }

      // Public corps where the CEO is the only real shareholder (all other
      // shares are public float) can quick-dissolve: no other shareholder
      // exists to object, so a vote is unnecessary.
      const realShareholders = (corporation.shareholders ?? []).filter((s) => s.shares > 0);
      const ceoIsOnlyRealShareholder =
        realShareholders.length === 1 &&
        realShareholders[0].characterId?.toString() === corporation.ceoId.toString();

      if (!corporation.isPrivate && !ceoIsOnlyRealShareholder) {
        const passedVote = await corporationVotesCollection<Document>(db).findOne({
          corporationId: corporation._id,
          type: "dissolution",
          status: "passed",
        });
        if (!passedVote) {
          return errorResponse(
            403,
            "Public corporations require a passed shareholder dissolution vote. Propose one from the admin tab."
          );
        }
      }

      const outstandingBonds = await bondsCollection(db)
        .find(
          { corporationId: corporation._id, matured: false },
          { projection: { _id: 1, defaulted: 1 } }
        )
        .toArray();
      if (outstandingBonds.length > 0) {
        if (outstandingBonds.some((b) => b.defaulted)) {
          return errorResponse(
            400,
            "This corporation has a defaulted bond. Resolve it via Bond default resolution (pay, refinance, or dissolve & settle)."
          );
        }
        // Voluntary dissolve with bonds still in good standing: bondholders are
        // paid first from cash and plant salvage, shareholders share the rest.
        // It cannot be undone, so the CEO must confirm it explicitly.

        if (body?.settleBonds !== true) {
          return errorResponse(
            409,
            "This corporation has bonds outstanding. Dissolving pays bondholders first, then shareholders share what is left. Review the payout and confirm to dissolve.",
            {
              code: "BOND_SETTLEMENT_CONFIRM_REQUIRED",
              extra: { requiresBondSettlementConfirm: true },
            }
          );
        }
      }

      const ceo = await charactersCollection(db).findOne({ _id: corporation.ceoId });
      if (!ceo) return errorResponse(409, "The CEO payment account is missing");
      const forex = await isForexEnabled();
      const currency = forex ? getHomeCurrency(ceo) : "USD";
      const fx = forex ? await loadCharacterFxRate(db, currency) : { ok: true as const, rate: 1 };
      if (!fx.ok) return errorResponse(503, "Exchange rate unavailable, try again shortly");
      const result = await withCorporationSettlementLock(
        db,
        corporation._id,
        "dissolutionInProgressAt",
        new Date(),
        async (db) => {
          await repayDissolutionBankLoans(db, corporation, currentTurn, body.bankLoanPayoff);
          return executeCorporationBondDefaultDissolution(db, corporation, {
            requireDefaultedBonds: false,
            exitReason: "voluntary_closure",
            turn: currentTurn,
            forexEnabled: forex,
          });
        }
      );
      if (!result) return errorResponse(409, "Corporation settlement is already in progress");
      const ceoPayoutAnchor = result.shareholderPayouts
        .filter((row) => row.characterId === corporation.ceoId.toString())
        .reduce((sum, row) => sum + row.payout, 0);
      const ceoPayout = ceoPayoutAnchor * fx.rate;
      await afterCommit(db, () =>
        recordAudit({
          source: "api",
          action: "corp.dissolve",
          category: "corp",
          subject: { type: "corporation", id: corporation._id, name: corporation.name },
          amount: result.shareholderPool,
          refs: { corporationId: corporation._id },
          outcome: "ok",
          meta: { shareholderPoolAnchor: result.shareholderPool, ceoPayoutAnchor, currency },
        })
      );
      return NextResponse.json({
        success: true,
        settledBonds: outstandingBonds.length > 0,
        returnedCapital: result.shareholderPool,
        returnedCapitalCurrency: "ANCHOR",
        bondRecoveryPool: result.bondRecoveryPool,
        shareholderPool: result.shareholderPool,
        ceoPayout,
        ceoPayoutAnchor,
        ceoCurrency: currency,
        ceoName: ceo.name,
        shareholderPayouts: result.shareholderPayouts,
        corporateShareholderPayouts: result.corporateShareholderPayouts,
        publicFloatPayout: result.publicFloatPayout,
        message: `${corporation.name} has been dissolved. Proceeds were distributed to creditors and shareholders. Your share: ${ceoPayout.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${currency}.`,
      });
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
