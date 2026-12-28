/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { render as renderUi, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { CreateOrgForm } from "./CreateOrgForm";
import type { OrgViewerInfo } from "../orgTypes";
import messages from "../../../../../messages/en/worldOrganizations.json";

const render = (ui: React.ReactNode) =>
  renderUi(
    <NextIntlClientProvider locale="en" messages={messages}>
      {ui}
    </NextIntlClientProvider>
  );

beforeEach(() =>
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, organizationId: "eap" }) })
  )
);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const viewer = { foreignMinisterOf: "DE", headOfGovernmentOf: null } as unknown as OrgViewerInfo;

describe("CreateOrgForm", () => {
  it("submits the actual user-selected color for a Bloc", async () => {
    render(<CreateOrgForm viewer={viewer} onCreated={() => {}} />);
    fireEvent.click(screen.getByText("Found new organization"));
    fireEvent.change(screen.getByLabelText(/Full name/), { target: { value: "Chosen Bloc" } });
    fireEvent.change(screen.getByLabelText(/Short name/), { target: { value: "CB" } });
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "bloc" } });
    fireEvent.change(screen.getByLabelText("Choose any color"), { target: { value: "#008080" } });
    fireEvent.click(screen.getByText("Found organization"));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const request = vi.mocked(fetch).mock.calls[0][1]!;
    expect(JSON.parse(request.body as string).alignmentAccentToken).toBe("#008080");
  });
  it("opens and shows the name + short-name fields", () => {
    render(<CreateOrgForm viewer={viewer} onCreated={() => {}} />);
    fireEvent.click(screen.getByText("Found new organization"));
    expect(screen.getByText("Full name")).toBeTruthy();
    expect(screen.getByText("Short name")).toBeTruthy();
    expect(screen.getByText(/Up to 5 characters/)).toBeTruthy();
    expect(screen.getByText("Logo (optional)")).toBeTruthy();
  });

  it("hides the create button for a viewer with no diplomatic role", () => {
    render(<CreateOrgForm viewer={null} onCreated={() => {}} />);
    expect(screen.queryByText("Found new organization")).toBeNull();
  });

  it("rejects a reserved built-in short name with the full catalogue in the error", () => {
    render(<CreateOrgForm viewer={viewer} onCreated={() => {}} />);
    fireEvent.click(screen.getByText("Found new organization"));
    fireEvent.change(screen.getByLabelText(/Short name/), { target: { value: "NATO" } });
    fireEvent.change(screen.getByLabelText(/Full name/), {
      target: { value: "North Atlantic Treaty Organization" },
    });
    fireEvent.click(screen.getByText("Found organization"));
    expect(
      screen.getByText(
        /not match a built-in org \(EU, NATO, UN, Commonwealth, Warsaw Pact, Non-Aligned, COMECON, Minerals Club, Adaptation Pact, AI Accord, Arctic, Space Traffic, G7, BRICS, SCO, G20, WTO, WHO, Refugee Compact, Paris Accord\)/
      )
    ).toBeTruthy();
  });

  it("offers Bloc creation with a selectable alignment color", () => {
    render(<CreateOrgForm viewer={viewer} onCreated={() => {}} />);
    fireEvent.click(screen.getByText("Found new organization"));
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "bloc" } });

    expect(screen.getByText("Alignment color")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Blue" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Red" }));
    expect(screen.getByRole("button", { name: "Red" }).getAttribute("aria-pressed")).toBe("true");
  });
});
