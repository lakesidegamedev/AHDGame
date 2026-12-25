// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import en from "../../../../messages/en/settings.json";
import de from "../../../../messages/de/settings.json";
import { IdentitySection } from "./IdentitySection";

vi.mock("next/image", () => ({ default: () => null }));
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Discord unlink requirement", () => {
  it("binds the Discord link to the account displayed by settings", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ discordLinkRequired: false }) }))
    );
    render(
      <IdentitySection expectedUserId="account-a" character={{}} onCharacterUpdate={vi.fn()} />
    );
    const form = screen
      .getAllByRole("button")
      .find((button) => button.closest("form")?.getAttribute("action") === "/api/auth/discord")
      ?.closest("form");
    expect(form).toBeTruthy();
    expect(form?.querySelector<HTMLInputElement>('input[name="expectedUserId"]')?.value).toBe(
      "account-a"
    );
  });
  it("has account messages in both supported translations", () => {
    for (const messages of [en, de]) {
      expect(messages.settings.identity.discordUnlinkRequired).toBeTruthy();
      expect(messages.settings.identity.discordRequirementLoading).toBeTruthy();
      expect(messages.settings.identity.discordRequirementFailed).toBeTruthy();
      expect(messages.settings.identity.discordRoleProfileLabel).toBeTruthy();
      expect(messages.settings.identity.discordRoleProfileDescription).toBeTruthy();
      expect(messages.settings.identity.discordRoleProfileDefault).toBeTruthy();
      expect(messages.settings.identity.discordRoleProfileSaved).toBeTruthy();
      expect(messages.settings.identity.discordRoleProfileSaveFailed).toBeTruthy();
    }
  });
  it("shows the Discord role profile selector for multi-profile accounts and saves changes", async () => {
    const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      if (input === "/api/auth/signup-methods") {
        return { ok: true, json: async () => ({ discordLinkRequired: false }) };
      }
      if (input === "/api/settings/discord-role-character" && (!init || !init.method)) {
        return {
          ok: true,
          json: async () => ({
            discordRoleCharacterId: null,
            selectedCharacterId: "char-1",
            characters: [
              { id: "char-1", name: "First Profile", countryId: "US", isFirst: true },
              { id: "char-2", name: "Second Profile", countryId: "UK", isFirst: false },
            ],
          }),
        };
      }
      if (input === "/api/settings/discord-role-character" && init?.method === "PATCH") {
        return { ok: true, json: async () => ({ ok: true, discordRoleCharacterId: "char-2" }) };
      }
      throw new Error(`Unexpected fetch: ${input}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <IdentitySection
        character={{ discordId: "123", discordUsername: "Discord user" }}
        onCharacterUpdate={vi.fn()}
      />
    );
    const select = (await screen.findByLabelText(
      "identity.discordRoleProfileLabel"
    )) as HTMLSelectElement;
    expect(select.value).toBe("");
    fireEvent.change(select, { target: { value: "char-2" } });
    await waitFor(() => expect(select.value).toBe("char-2"));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/settings/discord-role-character",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ characterId: "char-2" }),
      })
    );
  });
  it.each([true, false])("reflects the requirement being %s", async (required) => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ discordLinkRequired: required }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <IdentitySection
        character={{ discordId: "123", discordUsername: "Discord user" }}
        onCharacterUpdate={vi.fn()}
      />
    );
    const button = screen.getByRole("button", { name: "identity.unlink" }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(required));
    if (required)
      expect(screen.getByRole("status").textContent).toBe("identity.discordUnlinkRequired");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/auth/signup-methods",
      expect.objectContaining({ cache: "no-store" })
    );
  });
});
