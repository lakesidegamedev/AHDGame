// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SingleplayerStatus } from "@/lib/singleplayerServer";
import { DEFAULT_SINGLEPLAYER_FEATURE_FLAGS } from "@/lib/singleplayerFeatureFlags";
import { SingleplayerHome } from "./SingleplayerHome";

const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const emptyStatus = {
  hasWorld: false,
  hasCharacter: false,
  turnInProgress: false,
  playerless: true,
  warmAssets: [],
} as unknown as SingleplayerStatus;

describe("SingleplayerHome new-game rules", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    push.mockReset();
    refresh.mockReset();
  });

  it("shows shipped rule defaults and submits changed rules plus the complete feature map", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ logs: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    render(<SingleplayerHome status={emptyStatus} />);

    expect((screen.getByLabelText("Career") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Difficulty") as HTMLSelectElement).value).toBe("normal");
    const autonomySelect = screen.getByLabelText("Autonomous politicians") as HTMLSelectElement;
    expect(autonomySelect.value).toBe("v6");
    expect(Array.from(autonomySelect.options).map((option) => option.value)).toEqual([
      "off",
      "v4",
      "v6",
      "v7",
    ]);

    fireEvent.click(screen.getByLabelText("Head of state"));
    fireEvent.change(screen.getByLabelText("Difficulty"), { target: { value: "hard" } });
    fireEvent.change(autonomySelect, { target: { value: "v7" } });
    fireEvent.click(screen.getByText("Advanced feature flags"));
    const techTrees = screen.getByLabelText("Sector technology trees");
    expect((techTrees as HTMLInputElement).checked).toBe(true);
    fireEvent.click(techTrees);
    fireEvent.click(screen.getByRole("button", { name: "Start" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(String(init.body))).toEqual({
      preset: "2027-default",
      mode: "head-of-state",
      difficulty: "hard",
      autonomyLevel: "v7",
      featureFlags: { ...DEFAULT_SINGLEPLAYER_FEATURE_FLAGS, sectorTechTreesEnabled: false },
    });
  });

  it("shows unseedable eras as disabled coming-soon entries under Upcoming eras", () => {
    render(<SingleplayerHome status={emptyStatus} />);

    expect(screen.getByText("Upcoming eras")).toBeTruthy();
    expect(screen.getAllByText("Not available")).toHaveLength(7);

    const era2027 = screen.getByDisplayValue("2027-default") as HTMLInputElement;
    expect(era2027.disabled).toBe(false);
    expect(era2027.checked).toBe(true);

    for (const preset of ["1953-default", "1991-default", "2019-default"]) {
      const input = screen.getByDisplayValue(preset) as HTMLInputElement;
      expect(input.disabled, preset).toBe(true);
      expect(input.checked, preset).toBe(false);
    }
  });

  it("lets a player pick another era when capabilities mark it seedable", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ logs: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    render(
      <SingleplayerHome
        status={emptyStatus}
        defaultPreset="2027-default"
        seedablePresets={["1991-default", "2027-default"]}
      />
    );

    const era1991 = screen.getByDisplayValue("1991-default") as HTMLInputElement;
    expect(era1991.disabled).toBe(false);
    fireEvent.click(era1991);
    expect(era1991.checked).toBe(true);
    expect(screen.getAllByText("Not available")).toHaveLength(6);

    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    expect(JSON.parse(String(init.body)).preset).toBe("1991-default");
  });

  it("keeps an existing world until the second destructive click", () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
    render(<SingleplayerHome status={{ ...emptyStatus, hasWorld: true }} />);

    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByText(/This replaces your current world/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Yes, start over" }));
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
