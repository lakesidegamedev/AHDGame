import { describe } from "vitest";
import { registerPresetBootstrapChecks } from "@/lib/test-utils/__fixtures__/presetBootstrapChecks";

describe("2019 world bootstrap", () => {
  registerPresetBootstrapChecks("2019-default");
});
