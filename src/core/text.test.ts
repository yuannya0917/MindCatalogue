import { describe, expect, it } from "vitest";
import { hashText, normalizeMessageText } from "./text";

describe("normalizeMessageText", () => {
  it("removes extra whitespace and zero-width characters", () => {
    expect(normalizeMessageText("  你好\u200b\n\n   世界  ")).toBe("你好 世界");
  });
});

describe("hashText", () => {
  it("returns the same hash for equivalent normalized text", async () => {
    await expect(hashText("你好\n世界")).resolves.toBe(await hashText("  你好 世界 "));
  });

  it("returns different hashes for different text", async () => {
    await expect(hashText("问题 A")).resolves.not.toBe(await hashText("问题 B"));
  });
});
