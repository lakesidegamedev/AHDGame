import { describe } from "vitest";
import { registerPresetBootstrapChecks } from "@/lib/test-utils/__fixtures__/presetBootstrapChecks";

describe("2023 world bootstrap", () => {
  registerPresetBootstrapChecks("2023-default");
});
