import { describe } from "vitest";
import { registerPresetBootstrapChecks } from "@/lib/test-utils/__fixtures__/presetBootstrapChecks";

describe("2027 world bootstrap", () => {
  registerPresetBootstrapChecks("2027-default");
});
