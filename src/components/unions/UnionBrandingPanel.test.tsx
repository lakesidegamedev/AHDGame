/** @vitest-environment happy-dom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { UnionBrandingPanel } from "./UnionBrandingPanel";

it("saves the name and refreshes the union", async () => {
  const refresh = vi.fn();
  const fetchMock = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));
  render(
    <UnionBrandingPanel unionId="union1" name="Old union" disabled={false} onUpdated={refresh} />
  );
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "New union" } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
  expect(fetchMock).toHaveBeenCalledWith(
    "/api/unions/union1/branding",
    expect.objectContaining({ method: "PATCH", body: JSON.stringify({ name: "New union" }) })
  );
  fetchMock.mockRestore();
});
