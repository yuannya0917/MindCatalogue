import { describe, expect, it } from "vitest";
import { getNodeAnchorId, toSafeAnchorPart } from "./anchor";

describe("toSafeAnchorPart", () => {
  it("replaces selector-unfriendly characters", () => {
    expect(toSafeAnchorPart("doubao:conversation/user 1")).toBe(
      "doubao-conversation-user-1"
    );
  });
});

describe("getNodeAnchorId", () => {
  it("derives a stable runtime anchor id from node id", () => {
    expect(getNodeAnchorId("doubao:conversation:user:1")).toBe(
      "ai-catalogue-doubao-conversation-user-1"
    );
  });
});
