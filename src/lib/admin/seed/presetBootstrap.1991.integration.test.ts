import { describe } from "vitest";
import { registerPresetBootstrapChecks } from "@/lib/test-utils/__fixtures__/presetBootstrapChecks";

describe("1991 world bootstrap", () => {
  registerPresetBootstrapChecks("1991-default");
});
