/** @vitest-environment happy-dom */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { EmergencyMechanicPanel } from "./EmergencyMechanicPanel";

vi.mock("@/components/ui", () => ({ Button: (p: any) => <button {...p} /> }));

afterEach(cleanup);

const config = {
  name: "Emergency",
  description: "Declare an emergency",
  duration: 12,
} as never;

function renderPanel(cabinetVersion?: "v1" | "v2") {
  return render(
    <EmergencyMechanicPanel
      config={config}
      regionData={[]}
      actionsRemaining={0}
      canAct
      positionId="attorney_general"
      countryCode="us"
      cabinetVersion={cabinetVersion}
      onUpdate={() => {}}
    />
  );
}

describe("EmergencyMechanicPanel reset copy", () => {
  it("uses the six-turn recharge copy for cabinet v2", () => {
    const { container } = renderPanel("v2");
    expect(container.textContent).toContain(
      "No cabinet actions remaining. Recharges 1 action every 6 turns, up to 4."
    );
  });

  it("keeps the midnight copy without a v2 cabinet", () => {
    const { container } = renderPanel("v1");
    expect(container.textContent).toContain(
      "No cabinet actions remaining. Refills to 4 actions at midnight Eastern Time."
    );
  });
});
