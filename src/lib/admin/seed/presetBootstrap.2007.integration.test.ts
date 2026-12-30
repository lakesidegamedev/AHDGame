import { describe } from "vitest";
import { registerPresetBootstrapChecks } from "@/lib/test-utils/__fixtures__/presetBootstrapChecks";

describe("2007 world bootstrap", () => {
  registerPresetBootstrapChecks("2007-default");
});
