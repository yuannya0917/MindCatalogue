import { describe, expect, it } from "vitest";
import {
  selectBestMessageCandidate,
  type MessageElementCandidate
} from "./dom-locator";

describe("selectBestMessageCandidate", () => {
  it("returns the only candidate with matching text hash", () => {
    const target = createCandidate("target", 2, "same");

    expect(
      selectBestMessageCandidate(
        { textHash: "same", order: 2 },
        [createCandidate("other", 1, "other"), target]
      )
    ).toBe(target);
  });

  it("uses order distance when multiple candidates have the same text hash", () => {
    const early = createCandidate("early", 1, "same");
    const late = createCandidate("late", 8, "same");

    expect(
      selectBestMessageCandidate(
        { textHash: "same", order: 7 },
        [early, late]
      )
    ).toBe(late);
  });
});

/** 创建用于匹配算法测试的候选消息元素。 */
function createCandidate(
  label: string,
  order: number,
  textHash: string
): MessageElementCandidate {
  return {
    element: { dataset: { label } } as unknown as HTMLElement,
    order,
    textHash
  };
}
