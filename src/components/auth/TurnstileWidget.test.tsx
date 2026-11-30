// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

it("retries a failed script and a failed challenge without resetting the form", async () => {
  vi.stubEnv("NEXT_PUBLIC_TURNSTILE_SITE_KEY", "test");
  const { TurnstileWidget } = await import("./TurnstileWidget");
  const verify = vi.fn();
  const expire = vi.fn();
  const submit = vi.fn();
  const scripts: HTMLScriptElement[] = [];
  const append = vi.spyOn(document.head, "appendChild").mockImplementation((node) => {
    if (node instanceof HTMLScriptElement) scripts.push(node);
    return node;
  });
  const { unmount } = render(
    <form onSubmit={submit}>
      <input aria-label="Username" defaultValue="test player" />
      <TurnstileWidget onVerify={verify} onExpire={expire} />
    </form>
  );
  try {
    const script = () => scripts[scripts.length - 1];
    fireEvent.error(script());
    fireEvent.click(await screen.findByRole("button", { name: "Retry verification" }));
    const renderChallenge = vi
      .fn<NonNullable<Window["turnstile"]>["render"]>()
      .mockReturnValue("widget");
    window.turnstile = { render: renderChallenge, remove: vi.fn() };
    expect(scripts).toHaveLength(2);
    fireEvent.load(script());
    await waitFor(() => expect(renderChallenge).toHaveBeenCalledTimes(1));
    const first = renderChallenge.mock.calls[0][1];
    first["error-callback"]?.();
    fireEvent.click(await screen.findByRole("button", { name: "Retry verification" }));
    await waitFor(() => expect(renderChallenge).toHaveBeenCalledTimes(2));
    first.callback("stale");
    renderChallenge.mock.calls[1][1].callback("fresh");
    expect(verify.mock.calls).toEqual([["fresh"]]);
    expect(expire).toHaveBeenCalled();
    expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("test player");
    expect(submit).not.toHaveBeenCalled();
  } finally {
    append.mockRestore();
    unmount();
    delete window.turnstile;
    vi.unstubAllEnvs();
  }
});
