/**
 * @vitest-environment happy-dom
 *
 * The holder-only Resign action on the shared administration table. The
 * President's Fire control is separate, and neither viewer may see the other's.
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import PresidentialCabinetClient from "./PresidentialCabinetClient";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/components/HeroImage", () => ({
  HeroImage: (props: { src: string; alt: string }) => (
    // Test mock — bypass next/image so the runner needs no optimization pipeline.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={props.src} alt={props.alt} data-testid="hero-image" />
  ),
}));
vi.mock("@/components/Avatar", () => ({
  Avatar: () => <div data-testid="avatar" />,
}));
vi.mock("@/components/ui", () => ({
  Skeleton: () => <div data-testid="skeleton" />,
  Badge: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Button: ({ children, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...rest}>{children}</button>
  ),
}));
vi.mock("@/app/congress/components/CongressShared", () => ({
  PartyChip: () => <span data-testid="party-chip" />,
}));
vi.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ showToast: vi.fn() }),
}));
vi.mock("@/app/whitehouse/cabinet/components/CabinetVoteRow", () => ({
  CabinetVoteRow: () => <div data-testid="vote-row" />,
}));
vi.mock("@/app/whitehouse/cabinet/components/CabinetNominateModal", () => ({
  CabinetNominateModal: () => <div data-testid="nominate-modal" />,
}));
vi.mock("./CabinetAdminTab", () => ({ CabinetAdminTab: () => <div /> }));
vi.mock("./CabinetTabNav", () => ({
  CabinetTabNav: () => <div data-testid="tab-nav" />,
}));

const TREASURY = {
  id: "secretary_of_treasury",
  name: "Secretary of the Treasury",
  order: 2,
  member: {
    characterId: "aaaaaaaaaaaaaaaaaaaaaaaa",
    characterName: "Sitting Secretary",
    confirmedAt: new Date(0).toISOString(),
  },
  nomination: null,
};

const STATE = {
  id: "secretary_of_state",
  name: "Secretary of State",
  order: 1,
  member: {
    characterId: "bbbbbbbbbbbbbbbbbbbbbbbb",
    characterName: "Another Secretary",
    confirmedAt: new Date(0).toISOString(),
  },
  nomination: null,
};

function mockCabinet(body: Record<string, unknown>) {
  const fetchMock = vi.fn().mockImplementation(async (url: string) => {
    if (String(url).includes("/cabinet/resign")) {
      return {
        ok: true,
        json: async () => ({
          success: true,
          message: "You have resigned as Secretary of the Treasury",
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        isPresident: false,
        isSenator: false,
        isAdmin: false,
        currentTurn: 410,
        myPositionId: null,
        ...body,
      }),
    };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "confirm",
    vi.fn(() => true)
  );
});

describe("PresidentialCabinetClient resignations", () => {
  it("offers Resign on the viewer's own seat only, and posts the seat id", async () => {
    const fetchMock = mockCabinet({
      myPositionId: "secretary_of_treasury",
      positions: [STATE, TREASURY],
    });
    render(<PresidentialCabinetClient countryId="US" />);

    const resignButtons = await screen.findAllByRole("button", { name: "Resign" });
    expect(resignButtons).toHaveLength(1);

    fireEvent.click(resignButtons[0]);
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).includes("/cabinet/resign") &&
          (init as { method?: string } | undefined)?.method === "POST"
      );
      expect(call).toBeTruthy();
      expect(JSON.parse(String((call![1] as { body?: string }).body))).toEqual({
        positionId: "secretary_of_treasury",
      });
    });
    expect(screen.queryByRole("button", { name: "Fire" })).toBeNull();
  });

  it("keeps Fire for the President and offers no Resign when they hold no seat", async () => {
    mockCabinet({ isPresident: true, myPositionId: null, positions: [STATE, TREASURY] });
    render(<PresidentialCabinetClient countryId="US" />);

    expect((await screen.findAllByRole("button", { name: "Fire" })).length).toBe(2);
    expect(screen.queryByRole("button", { name: "Resign" })).toBeNull();
  });

  it("shows neither action to a viewer who holds no seat and leads nothing", async () => {
    mockCabinet({ myPositionId: null, positions: [STATE, TREASURY] });
    render(<PresidentialCabinetClient countryId="US" />);

    await screen.findByText("Sitting Secretary");
    expect(screen.queryByRole("button", { name: "Resign" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Fire" })).toBeNull();
  });
});
