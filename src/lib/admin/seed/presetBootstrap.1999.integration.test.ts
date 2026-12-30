import { describe } from "vitest";
import { registerPresetBootstrapChecks } from "@/lib/test-utils/__fixtures__/presetBootstrapChecks";

describe("1999 world bootstrap", () => {
  registerPresetBootstrapChecks("1999-default");
});
