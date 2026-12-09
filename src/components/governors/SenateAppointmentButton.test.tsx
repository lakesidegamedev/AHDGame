/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SenateAppointmentButton } from "./SenateAppointmentButton";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("opens the appointment for the chosen Senate class and refreshes after confirmation", async () => {
  const appointeeId = "000000000000000000000001";
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({
        candidates: [{ appointeeId, appointeeType: "character", name: "Nominee", party: "1" }],
      })
    )
    .mockResolvedValueOnce(Response.json({ success: true }));
  vi.stubGlobal("fetch", fetchMock);

  render(<SenateAppointmentButton state="CA" senateClass={1} />);
  fireEvent.click(screen.getByRole("button", { name: "Appoint replacement" }));
  expect(screen.getByRole("dialog", { name: "Appoint US Senator for CA" })).toBeTruthy();
  const picker = await screen.findByRole("combobox");
  fireEvent.change(picker, { target: { value: `character:${appointeeId}` } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm appointment" }));

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(fetchMock).toHaveBeenNthCalledWith(1, "/api/governors/eligible-appointees?senateClass=1");
  expect(fetchMock).toHaveBeenNthCalledWith(
    2,
    "/api/governors/appoint-senator",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ appointeeId, appointeeType: "character", senateClass: 1 }),
    })
  );
  expect(refresh).toHaveBeenCalledOnce();
});
