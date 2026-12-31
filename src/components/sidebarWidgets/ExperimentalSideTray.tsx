"use client";

import type { AskDrawerSide } from "@/components/askDrawer/AskDrawerPanel";
import { SideTray } from "./SideTray";
import { useWidgetSetup } from "./useWidgetSetup";

/** The side tray wired to the player's saved widgets. Experimental players only. */
export function ExperimentalSideTray({
  side,
  onSwapSide,
  andyHidden,
}: {
  side: AskDrawerSide;
  onSwapSide: () => void;
  andyHidden: boolean;
}) {
  const widgets = useWidgetSetup();
  return (
    <SideTray
      side={side}
      onSwapSide={onSwapSide}
      andyHidden={andyHidden}
      layout={widgets.layout}
      options={widgets.options}
      menus={widgets.menus}
      resolveKey={widgets.resolveKey}
      initialOpen={widgets.trayOpen}
      onSaveLayout={widgets.saveLayout}
      onSaveOpen={widgets.saveTrayOpen}
    />
  );
}
