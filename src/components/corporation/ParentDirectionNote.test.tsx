/** @vitest-environment happy-dom */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ParentDirectionNote } from "./ParentDirectionNote";
vi.mock("./ceo/RenameCorporationSection", () => ({
  RenameCorporationSection: () => <div>Rename confirmation</div>,
}));

describe("parent direction branding", () => {
  it("offers rename and banner controls and submits a banner for the subsidiary", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal("fetch", fetchMock);
    const refresh = vi.fn();
    render(
      <ParentDirectionNote
        corpId="7"
        corporation={{ _id: "abcdef012345abcdef012345", headerImageUrl: "/banner" } as never}
        parent={{ _id: "p", name: "Parent" }}
        onRefresh={refresh}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(await screen.findByText("Rename confirmation")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Change banner"), {
      target: { files: [new File(["image"], "banner.png", { type: "image/png" })] },
    });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/upload/corporation-header",
        expect.objectContaining({ method: "POST" })
      )
    );
    const form = fetchMock.mock.calls[0][1].body as FormData;
    expect(form.get("corporationId")).toBe("abcdef012345abcdef012345");
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Remove banner" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/corporations/7/settings",
        expect.objectContaining({ body: JSON.stringify({ headerImageUrl: null }) })
      )
    );
  });
});
