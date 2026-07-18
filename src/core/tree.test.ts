import { describe, expect, it } from "vitest";
import { buildDirectoryTree } from "./tree";
import type { TreeNode } from "./types";

describe("buildDirectoryTree", () => {
  it("builds nested trees from parentId links", () => {
    const result = buildDirectoryTree([
      createNode("root", null, 1),
      createNode("child", "root", 2),
      createNode("grandchild", "child", 3),
      createNode("sibling", null, 4)
    ]);

    expect(result.roots.map((node) => node.id)).toEqual(["root", "sibling"]);
    expect(result.roots[0]?.children.map((node) => node.id)).toEqual(["child"]);
    expect(result.roots[0]?.depth).toBe(0);
    expect(result.roots[0]?.children[0]?.depth).toBe(1);
    expect(result.roots[0]?.children[0]?.children[0]?.id).toBe("grandchild");
    expect(result.roots[0]?.children[0]?.children[0]?.depth).toBe(2);
  });

  it("promotes orphan nodes to roots", () => {
    const result = buildDirectoryTree([createNode("orphan", "missing", 1)]);

    expect(result.roots.map((node) => node.id)).toEqual(["orphan"]);
    expect(result.orphanIds).toEqual(["orphan"]);
  });

  it("breaks cycles by promoting the cycle node to root", () => {
    const result = buildDirectoryTree([
      createNode("a", "b", 1),
      createNode("b", "a", 2)
    ]);

    expect(result.roots.map((node) => node.id)).toContain("a");
    expect(result.cycleIds).toContain("a");
  });
});

/** 创建用于目录树单元测试的最小 TreeNode。 */
function createNode(id: string, parentId: string | null, order: number): TreeNode {
  return {
    id,
    platform: "doubao",
    conversationId: "conversation",
    text: id,
    textHash: `hash-${id}`,
    parentId,
    order,
    relationSource: "unknown",
    collapsed: false,
    createdAt: order,
    updatedAt: order
  };
}
