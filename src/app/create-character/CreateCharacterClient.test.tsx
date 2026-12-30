// @vitest-environment happy-dom
import type { InputHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";
import { forwardRef } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CreateCharacterPage from "./CreateCharacterClient";

const router = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next-intl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next-intl")>();
  const { default: messages } = await import("../../../messages/en/parties.json");
  return {
    ...actual,
    useTranslations: () =>
      actual.createTranslator({ locale: "en", messages, namespace: "parties.characterCreation" }),
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("@/components/ui", () => ({
  Modal: ({ open, title, children }: { open: boolean; title: string; children: ReactNode }) =>
    open ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
  Input: forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
    function SyntheticInput(props, ref) {
      return <input {...props} ref={ref} />;
    }
  ),
  Skeleton: () => null,
  Button: ({
    variant,
    isLoading,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; isLoading?: boolean }) => {
    void variant;
    void isLoading;
    return <button {...props} />;
  },
}));
vi.mock("@/components/PartyLogo", () => ({ PartyLogo: () => null }));
vi.mock("./HomeStateMap", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./HomeStateMap")>();
  return {
    ...actual,
    HomeStateMap: () => null,
  };
});
vi.mock("./DiscordLinkSection", () => ({
  DiscordLinkSection: ({ onLinked }: { onLinked?: () => void }) => (
    <button type="button" onClick={onLinked}>
      Link Discord
    </button>
  ),
}));

let discordRequired = false;
let fullCountryIds: string[] = [];
let authMeResponse: { ok: boolean; status: number; body: unknown } | null = null;
let characterResponse: { ok: boolean; status: number; body: unknown } | null = null;

let partyRows: {
  id: string;
  name: string;
  abbreviation: string;
  playerCount: number;
  economicPosition: number;
  socialPosition: number;
  color: string;
  isDefault: boolean;
  frontierRegions?: string[] | null;
  membershipMode?: "open" | "approval";
}[] = [];
const countries = [
  { id: "us", name: "United States" },
  { id: "uk", name: "United Kingdom" },
  { id: "jp", name: "Japan" },
].map((country) => ({
  ...country,
  desc: "Synthetic enabled player country",
  flagUrl: "/synthetic-flag.png",
  playerCount: 0,
}));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  partyRows = [];
  discordRequired = false;
  fullCountryIds = [];
  authMeResponse = null;
  characterResponse = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      let body: unknown;
      if (url === "/api/auth/signup-methods") {
        body = { discordLinkRequired: discordRequired };
      } else if (url === "/api/auth/me") {
        if (authMeResponse)
          return {
            ok: authMeResponse.ok,
            status: authMeResponse.status,
            json: async () => authMeResponse!.body,
          };
        body = { user: { id: "u1", hasCharacter: false, isAdmin: false } };
      } else if (url === "/api/analytics/intake") body = {};
      else if (url === "/api/game/states?playableHome=1")
        body = [
          {
            _id: "OR",
            countryId: "US",
            name: "Oregon",
            population: 1000000,
            gdp: 1000000,
            houseDistricts: 1,
            stateSenateSeats: 1,
          },
          {
            _id: "CA",
            countryId: "US",
            name: "California",
            population: 1000000,
            gdp: 1000000,
            houseDistricts: 1,
            stateSenateSeats: 1,
          },
        ];
      else if (url === "/api/game/state-player-counts") body = { counts: {} };
      else if (url === "/api/game/countries")
        body = {
          preset: "1991-default",
          countries: countries.map((c) =>
            fullCountryIds.includes(c.id) ? { ...c, fullForNow: true, activeSharePercent: 33 } : c
          ),
          suggestedCountryIds: fullCountryIds.length > 0 ? ["jp", "uk"] : [],
          gameDate: "1991",
          startDate: "1991",
          flavorText: "",
        };
      else if (
        /^\/api\/country\/(us|uk|jp)\/parties\?includeFrontier=1&includeRegionalOrg=1$/.test(url)
      )
        body = { parties: partyRows };
      else if (url === "/api/auth/character") {
        if (characterResponse)
          return {
            ok: characterResponse.ok,
            status: characterResponse.status,
            json: async () => characterResponse!.body,
          };
        body = { characterId: "000000000000000000002799", createdTurn: 1 };
      } else throw new Error(`Unexpected qualification request: ${url}`);
      return { ok: true, json: async () => body };
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openAllSteps() {
  fireEvent.click(await screen.findByRole("button", { name: "Show all steps" }));
}

describe("Default guided wizard flow", () => {
  it("opens in wizard mode with live Candidate dossier and advances via Continue", async () => {
    render(<CreateCharacterPage />);
    expect(await screen.findByText(/Step 1 of/)).toBeTruthy();
    expect(screen.getByText("Candidate dossier")).toBeTruthy();
    const continueBtn = screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement;
    expect(continueBtn.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /United States/ }));
    expect(continueBtn.disabled).toBe(false);
    fireEvent.click(continueBtn);

    expect(screen.getByRole("heading", { name: "The politician" })).toBeTruthy();
    expect(screen.getByText("Candidate dossier")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Show all steps" }));
    expect(screen.getByRole("region", { name: /Country/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Guided wizard" })).toBeTruthy();
  });
});

describe("Full countries", () => {
  it("shows a full country as closed, says why and offers open ones", async () => {
    fullCountryIds = ["us"];
    render(<CreateCharacterPage />);
    const usa = (await screen.findByRole("button", {
      name: /Full for now.*United States/,
    })) as HTMLButtonElement;
    expect(usa.disabled).toBe(true);
    expect(usa.textContent).toContain("33% of active players");
    fireEvent.click(usa);
    expect(usa.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("United States is full for now")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Japan" }));
    expect(
      screen.getByRole("button", { name: /Japan.*Synthetic/ }).getAttribute("aria-pressed")
    ).toBe("true");
  });

  it("lets an administrator choose a full country", async () => {
    fullCountryIds = ["us"];
    authMeResponse = {
      ok: true,
      status: 200,
      body: { user: { id: "u1", hasCharacter: false, isAdmin: true } },
    };
    render(<CreateCharacterPage />);
    const usa = (await screen.findByRole("button", {
      name: /Full for now.*United States/,
    })) as HTMLButtonElement;
    await waitFor(() => expect(usa.disabled).toBe(false));
    fireEvent.click(usa);
    expect(usa.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("No Parties character creation", () => {
  it("filters remote and approval-only parties and clears a selection when home changes", async () => {
    const base = {
      abbreviation: "SYN",
      playerCount: 3,
      economicPosition: 0,
      socialPosition: 0,
      color: "#336699",
      isDefault: false,
    };
    partyRows = [
      { ...base, id: "1", name: "Local Party", frontierRegions: ["CA"] },
      { ...base, id: "2", name: "Remote Party", frontierRegions: ["NY"] },
      {
        ...base,
        id: "3",
        name: "Approval Party",
        frontierRegions: null,
        membershipMode: "approval",
      },
      { ...base, id: "4", name: "Empty Party", frontierRegions: null },
    ];
    render(<CreateCharacterPage />);
    await openAllSteps();
    fireEvent.click(await screen.findByRole("button", { name: /United States/ }));
    fireEvent.click(await screen.findByRole("radio", { name: /California/ }));
    const panel = screen.getByRole("region", { name: "Party" });
    fireEvent.click(await within(panel).findByRole("button", { name: /Local Party/ }));
    expect(within(panel).queryByRole("button", { name: /Remote Party/ })).toBeNull();
    expect(within(panel).queryByRole("button", { name: /Approval Party/ })).toBeNull();
    expect(within(panel).getByRole("button", { name: /Empty Party/ })).toBeTruthy();
    expect(within(panel).getByText("Done")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Oregon/ }));
    await waitFor(() => expect(within(panel).queryByText("Done")).toBeNull());
    expect(within(panel).queryByRole("button", { name: /Local Party/ })).toBeNull();
  });
  it.each(countries)("hides party selection when $name has no founded parties", async (country) => {
    render(<CreateCharacterPage />);
    await openAllSteps();
    fireEvent.click(await screen.findByRole("button", { name: new RegExp(country.name) }));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        `/api/country/${country.id}/parties?includeFrontier=1&includeRegionalOrg=1`
      )
    );
    await waitFor(() => expect(screen.queryByRole("region", { name: "Party" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Guided wizard" }));
    expect(
      within(screen.getByRole("list", { name: "Creation steps" })).queryByText("Party")
    ).toBeNull();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("submits as Independent without a party choice when no parties exist", async () => {
    render(<CreateCharacterPage />);
    await openAllSteps();
    fireEvent.click(await screen.findByRole("button", { name: /United States/ }));
    fireEvent.change(screen.getByPlaceholderText("e.g. Eleanor Vance"), {
      target: { value: "Synthetic Independent" },
    });
    for (const label of ["Wealth"])
      fireEvent.click(
        within(screen.getByRole("group", { name: new RegExp(`^${label}`) })).getAllByRole(
          "button"
        )[0]
      );
    fireEvent.click(await screen.findByRole("radio", { name: /California/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Party" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Spread evenly" }));
    const submit = screen.getByRole("button", { name: /File|Create|Enter/ });
    expect(submit.hasAttribute("disabled")).toBe(false);
    fireEvent.click(submit);
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith("/api/auth/character", expect.any(Object))
    );
    const call = vi.mocked(fetch).mock.calls.find(([url]) => url === "/api/auth/character");
    const payload = JSON.parse(String(call?.[1]?.body));
    expect(payload).toMatchObject({
      name: "Synthetic Independent",
      homeState: "CA",
      countryId: "US",
      party: "independent",
    });
    expect(partyRows).toEqual([]);
  });

  it("retains populated party options alongside Independent", async () => {
    partyRows = [
      {
        id: "1",
        name: "Synthetic Existing Party",
        abbreviation: "SEP",
        playerCount: 3,
        economicPosition: 0,
        socialPosition: 0,
        color: "#336699",
        isDefault: true,
        frontierRegions: ["CA"],
      },
    ];
    render(<CreateCharacterPage />);
    await openAllSteps();
    fireEvent.click(await screen.findByRole("button", { name: /United States/ }));
    const panel = screen.getByRole("region", { name: "Party" });
    fireEvent.click(await screen.findByRole("radio", { name: /California/ }));
    const party = await within(panel).findByRole("button", { name: /Synthetic Existing Party/ });
    const independent = within(panel).getByRole("button", { name: /Independent/ });
    expect(independent.getAttribute("aria-pressed")).toBe("false");
    expect(within(panel).queryByText("Done")).toBeNull();
    fireEvent.click(independent);
    expect(independent.getAttribute("aria-pressed")).toBe("true");
    expect(within(panel).getByText("Done")).toBeTruthy();
    fireEvent.click(party);
    expect(independent.getAttribute("aria-pressed")).toBe("false");
    expect(party.getAttribute("aria-pressed")).toBe("true");
    expect(within(panel).getByText("Done")).toBeTruthy();
  });
});

function intakeEvents(): Array<Record<string, unknown>> {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([url]) => url === "/api/analytics/intake")
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

describe("Creation resilience", () => {
  it("shows a retry instead of sending a signed-in player to login when the session check fails", async () => {
    authMeResponse = { ok: false, status: 503, body: {} };
    render(<CreateCharacterPage />);
    expect(await screen.findByText("We could not load character creation")).toBeTruthy();
    expect(router.replace).not.toHaveBeenCalled();
    expect(intakeEvents()).toContainEqual(
      expect.objectContaining({
        event: "create_character_load_failed",
        reason: "session_unavailable",
      })
    );

    authMeResponse = null;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /United States/ })).toBeTruthy();
  });

  it("still sends a definite 401 to login", async () => {
    authMeResponse = { ok: false, status: 401, body: {} };
    render(<CreateCharacterPage />);
    await waitFor(() =>
      expect(router.replace).toHaveBeenCalledWith(
        "/login?returnUrl=" + encodeURIComponent("/create-character")
      )
    );
  });

  it("restores a saved draft for the same account", async () => {
    localStorage.setItem(
      "ahd:create-character-draft:u1",
      JSON.stringify({
        v: 1,
        savedAt: Date.now(),
        draft: {
          country: "us",
          formData: {
            characterName: "Draft Candidate",
            homeState: "CA",
            party: "independent",
            policyPositions: { economic: 2, social: -1 },
            demographics: { race: "", gender: "", education: "", wealth: "" },
          },
          stats: null,
          compassTouched: true,
          partyTouched: false,
        },
      })
    );
    render(<CreateCharacterPage />);
    await openAllSteps();
    const name = (await screen.findByPlaceholderText("e.g. Eleanor Vance")) as HTMLInputElement;
    await waitFor(() => expect(name.value).toBe("Draft Candidate"));
  });

  it("saves progress as the player types", async () => {
    render(<CreateCharacterPage />);
    await openAllSteps();
    fireEvent.click(await screen.findByRole("button", { name: /United States/ }));
    fireEvent.change(screen.getByPlaceholderText("e.g. Eleanor Vance"), {
      target: { value: "Typed Candidate" },
    });
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem("ahd:create-character-draft:u1") ?? "{}");
      expect(saved.draft?.formData?.characterName).toBe("Typed Candidate");
      expect(saved.draft?.country).toBe("us");
    });
  });

  it("explains a maintenance refusal at submit and keeps the draft", async () => {
    characterResponse = {
      ok: false,
      status: 503,
      body: { error: "Character creation is disabled during maintenance. Please try again later." },
    };
    render(<CreateCharacterPage />);
    await openAllSteps();
    fireEvent.click(await screen.findByRole("button", { name: /United States/ }));
    fireEvent.change(screen.getByPlaceholderText("e.g. Eleanor Vance"), {
      target: { value: "Paused Candidate" },
    });
    for (const label of ["Wealth"])
      fireEvent.click(
        within(screen.getByRole("group", { name: new RegExp(`^${label}`) })).getAllByRole(
          "button"
        )[0]
      );
    fireEvent.click(await screen.findByRole("radio", { name: /California/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Party" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Spread evenly" }));
    fireEvent.click(screen.getByRole("button", { name: /File|Create|Enter/ }));
    expect(await screen.findByText(/paused for maintenance/)).toBeTruthy();
    expect(intakeEvents()).toContainEqual(
      expect.objectContaining({
        event: "create_character_submit_failed",
        reason: "closed_maintenance",
      })
    );
    expect(localStorage.getItem("ahd:create-character-draft:u1")).not.toBeNull();
  });
  it("blocks further submissions after the server detects an account switch", async () => {
    characterResponse = {
      ok: false,
      status: 409,
      body: { error: "Your signed-in account changed.", code: "ACCOUNT_CHANGED" },
    };
    render(<CreateCharacterPage />);
    await openAllSteps();
    fireEvent.click(await screen.findByRole("button", { name: /United States/ }));
    fireEvent.change(screen.getByPlaceholderText("e.g. Eleanor Vance"), {
      target: { value: "Switched Candidate" },
    });
    for (const label of ["Wealth"])
      fireEvent.click(
        within(screen.getByRole("group", { name: new RegExp(`^${label}`) })).getAllByRole(
          "button"
        )[0]
      );
    fireEvent.click(await screen.findByRole("radio", { name: /California/ }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Party" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Spread evenly" }));
    fireEvent.click(screen.getByRole("button", { name: /File|Create|Enter/ }));
    await waitFor(() =>
      expect(screen.getAllByText(/signed-in account changed/).length).toBeGreaterThan(0)
    );
    const requests = () =>
      vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/auth/character");
    expect(requests()).toHaveLength(1);
    expect(
      (screen.getByRole("button", { name: /File|Create|Enter/ }) as HTMLButtonElement).disabled
    ).toBe(true);
    expect(JSON.parse(String(requests()[0][1]?.body))).toMatchObject({ expectedUserId: "u1" });
    fireEvent.click(screen.getByRole("button", { name: /File|Create|Enter/ }));
    expect(requests()).toHaveLength(1);
    expect(localStorage.getItem("ahd:create-character-draft:u1")).not.toBeNull();
  });
});

describe("required Discord linking", () => {
  it("prompts an unlinked account and unlocks the draft after linking", async () => {
    discordRequired = true;
    render(<CreateCharacterPage />);
    const modal = await screen.findByRole("dialog", {
      name: "Link Discord to create your character",
    });
    fireEvent.click(within(modal).getByRole("button", { name: "Link Discord" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(router.replace).not.toHaveBeenCalled();
  });
  it("does not prompt an already linked account", async () => {
    discordRequired = true;
    authMeResponse = {
      ok: true,
      status: 200,
      body: { user: { id: "u1", hasCharacter: false, discordId: "123456789" } },
    };
    render(<CreateCharacterPage />);
    await screen.findByRole("button", { name: /United States/ });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("grandfathers existing characters without requiring Discord", async () => {
    discordRequired = true;
    authMeResponse = {
      ok: true,
      status: 200,
      body: { user: { id: "u1", hasCharacter: true, isAdmin: false } },
    };
    render(<CreateCharacterPage />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/profile"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
