import { describe, expect, it } from "vitest";
import { profileLabels } from "../src/profile-label.js";
import type { ScopeReporterProfile, ScopeReporterTrial } from "../src/reporter-contract.js";

describe("profileLabels", () => {
  it("extracts routed models and extension labels with trailing whitespace and separators", () => {
    const profile = {
      id: "auto",
      model: "auto",
      extensions: ["/skills/guide///"],
    } as ScopeReporterProfile;
    const trial = {
      profile,
      trajectoryMetadata: { modelDisplayName: "auto [gpt-6.1-terra]  \n" },
    } as ScopeReporterTrial;

    expect(profileLabels([profile], [trial]).get("auto")).toBe("Auto (GPT-6.1 Terra) + guide skill");
  });
});
