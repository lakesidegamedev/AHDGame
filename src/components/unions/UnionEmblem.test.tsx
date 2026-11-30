/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { UnionEmblem } from "./UnionEmblem";

vi.mock("next/image", () => ({ default: ({ src }: { src: string }) => <img src={src} alt="" /> }));
it("uses the uploaded logo in preference to the seeded emblem", () => {
  render(
    <UnionEmblem
      name="Free German Trade Union Federation"
      logoUrl="/api/uploads/union-logos/custom.webp"
      sectorType="manufacturing"
    />
  );
  expect(screen.getByRole("presentation").getAttribute("src")).toBe(
    "/api/uploads/union-logos/custom.webp"
  );
});
