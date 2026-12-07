// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import english from "@/../messages/en/worldOrganizations.json";
import german from "@/../messages/de/worldOrganizations.json";
import type { PlantView } from "../../useCabinetOffice";
import { PlantCard } from "./PlantCard";

const plant: PlantView = {
  _id: "plant1",
  countryId: "DE",
  positionId: "economy_minister",
  source: "wind",
  name: "North Wind",
  icon: "wind",
  capacityBase: 100,
  tier: 1,
  regionId: "BE",
  createdTurn: 1,
  effectiveCapacity: 100,
  effectiveUpkeep: 1,
};
afterEach(cleanup);

it("separates expansion and retirement while keeping their actions independent", () => {
  const onAction = vi.fn();
  render(
    <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
      <PlantCard
        plant={plant}
        basePath="/plants"
        canAct
        currencySymbol="€"
        regionName="Berlin"
        busy={false}
        onAction={onAction}
      />
    </NextIntlClientProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  const expansion = screen.getByRole("region", { name: "Expand capacity" });
  const retirement = screen.getByRole("region", { name: "Retire plant" });
  expect(expansion).not.toBe(retirement);
  expect(expansion.getAttribute("aria-labelledby")).toBe(
    within(expansion).getByRole("heading", { name: "Expand capacity" }).id
  );
  expect(retirement.getAttribute("aria-labelledby")).toBe(
    within(retirement).getByRole("heading", { name: "Retire plant" }).id
  );
  fireEvent.click(within(expansion).getByRole("button", { name: /Upgrade/ }));
  expect(onAction).toHaveBeenCalledWith("POST", "/plants/plant1/upgrade");
  fireEvent.click(within(retirement).getByRole("button", { name: "Retire plant" }));
  expect(onAction).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Retire" }));
  expect(onAction).toHaveBeenLastCalledWith("DELETE", "/plants/plant1");
});

it("shows the capacity limit and preserves retirement", () => {
  render(
    <NextIntlClientProvider locale="en" messages={english} timeZone="UTC">
      <PlantCard
        plant={{ ...plant, tier: 3 }}
        basePath="/plants"
        canAct
        currencySymbol="€"
        regionName="Berlin"
        busy={false}
        onAction={vi.fn()}
      />
    </NextIntlClientProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  expect(
    within(screen.getByRole("region", { name: "Expand capacity" })).getByText(/Maximum capacity/)
  ).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "Retire plant" })).getByRole("button", {
      name: "Retire plant",
    })
  ).toBeTruthy();
});

it("uses translated headings to label each action box", () => {
  render(
    <NextIntlClientProvider locale="de" messages={german} timeZone="UTC">
      <PlantCard
        plant={plant}
        basePath="/plants"
        canAct
        currencySymbol="€"
        regionName="Berlin"
        busy={false}
        onAction={vi.fn()}
      />
    </NextIntlClientProvider>
  );
  fireEvent.click(screen.getByRole("button", { name: "Manage" }));
  expect(screen.getByRole("region", { name: "Kapazität erweitern" })).toBeTruthy();
  expect(
    within(screen.getByRole("region", { name: "Kraftwerk stilllegen" })).getByText(
      "Lege dieses Kraftwerk still und beende seine Unterhaltskosten."
    )
  ).toBeTruthy();
});
