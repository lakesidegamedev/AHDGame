import { describe } from "vitest";
import { registerPresetBootstrapChecks } from "@/lib/test-utils/__fixtures__/presetBootstrapChecks";

describe("1979 world bootstrap", () => {
  registerPresetBootstrapChecks("1979-default");
});
