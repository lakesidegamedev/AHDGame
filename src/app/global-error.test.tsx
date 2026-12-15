/** @vitest-environment happy-dom */
import { fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import GlobalError from "./global-error";

vi.mock("@/lib/errors/useReportedError", () => ({
  useReportedError: () => ({
    code: "CRITICAL_ERROR",
    digest: "fixture-digest",
    route: "/map",
    time: "2026-01-01T00:00:00.000Z",
  }),
}));

const reference =
  "code=CRITICAL_ERROR digest=fixture-digest route=/map time=2026-01-01T00:00:00.000Z";

function renderError(reset = vi.fn()) {
  const error = new Error("Unexpected failure");
  return render(<GlobalError error={error} reset={reset} />, { container: document });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("selects the error reference for manual copying when clipboard access is missing", () => {
  vi.stubGlobal("navigator", {});
  const view = renderError();
  expect(view.container.documentElement.lang).toBe("en");
  expect(view.getByText("fixture-digest")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Copy details" }));
  expect(view.getByRole("status").textContent).toBe("Copy the reference above manually.");
  expect(view.getByText(reference)).toBeTruthy();
  expect(view.container.getSelection()?.toString()).toBe(reference);
});

it("offers manual copying when the clipboard rejects the write", async () => {
  const writeText = vi.fn().mockRejectedValue(new Error("Clipboard permission denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const view = renderError();

  fireEvent.click(view.getByRole("button", { name: "Copy details" }));

  expect(writeText).toHaveBeenCalledWith(reference);
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe("Copy the reference above manually.")
  );
});

it("supports boundary reset and a full page reload", () => {
  const reset = vi.fn();
  const reload = vi.spyOn(window.location, "reload").mockImplementation(() => {});
  const view = renderError(reset);

  fireEvent.click(view.getByRole("button", { name: "Try again" }));
  expect(reset).toHaveBeenCalledOnce();
  fireEvent.click(view.getByRole("button", { name: "Reload page" }));
  expect(reload).toHaveBeenCalledOnce();
});
