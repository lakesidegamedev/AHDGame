"use client";

import { useState, type ComponentProps } from "react";
import { Modal } from "@/components/ui/Modal";
import type { CorporationDetail } from "../CorporationPageTypes";
import { InlineStatus } from "../dense/DenseKit";
import ShareStructurePanel from "../shares/ShareStructurePanel";
import { useShareTrading } from "./hooks/useShareTrading";

interface StockSplitModalProps {
  open: boolean;
  onClose: () => void;
  corporation: CorporationDetail;
  trading: ComponentProps<typeof ShareStructurePanel>["trading"];
}

/**
 * Focused modal wrapper around ShareStructurePanel so a rare stock split never
 * sits permanently open beside everyday trading or budget controls.
 */
export function StockSplitModal({ open, onClose, corporation, trading }: StockSplitModalProps) {
  return (
    <Modal open={open} onClose={onClose} title="Stock split" maxWidthClass="max-w-lg">
      <ShareStructurePanel corporation={corporation} trading={trading} />
    </Modal>
  );
}

/**
 * Standalone launcher for Corporate Actions, where useShareTrading is not
 * already mounted by SharesTab.
 */
export function CeoStockSplitModal({
  open,
  onClose,
  corporation,
  corpId,
  myCharacterId,
  myCashOnHand,
  onRefresh,
}: {
  open: boolean;
  onClose: () => void;
  corporation: CorporationDetail;
  corpId: string;
  myCharacterId?: string | null;
  myCashOnHand: number;
  onRefresh: () => void;
}) {
  const [toast, setToast] = useState<{ message: string; variant: "success" | "error" } | null>(
    null
  );
  const trading = useShareTrading({
    corporation,
    myCharacterId: myCharacterId ?? null,
    myCashOnHand,
    isCeo: true,
    corpId,
    onRefresh,
    setToast,
    refreshOrders: async () => undefined,
    marketOrders: [],
  });

  return (
    <Modal open={open} onClose={onClose} title="Stock split" maxWidthClass="max-w-lg">
      <div className="space-y-3">
        <ShareStructurePanel corporation={corporation} trading={trading} />
        <InlineStatus
          message={toast?.message}
          tone={toast?.variant === "error" ? "error" : "success"}
        />
      </div>
    </Modal>
  );
}
