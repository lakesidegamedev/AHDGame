import { describe } from "vitest";
import { registerPresetBootstrapChecks } from "@/lib/test-utils/__fixtures__/presetBootstrapChecks";

describe("1953 world bootstrap", () => {
  registerPresetBootstrapChecks("1953-default");
});
