import { describe, expect, it } from "vitest";
import { buildDirectoryTree } from "./tree";
import type { TreeNode } from "./types";

describe("buildDirectoryTree", () => {
  it("builds nested trees from parentId links", () => {
    const result = buildDirectoryTree([
      createNode("root", null, 1),
      createNode("child", "root", 2),
      createNode("sibling", null, 3)
    ]);

    expect(result.roots.map((node) => node.id)).toEqual(["root", "sibling"]);
    expect(result.roots[0]?.children.map((node) => node.id)).toEqual(["child"]);
    expect(result.roots[0]?.depth).toBe(0);
    expect(result.roots[0]?.children[0]?.depth).toBe(1);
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

function createNode(id: string, parentId: string | null, order: number): TreeNode {
  return {
    id,
    platform: "doubao",
    conversationId: "conversation",
    text: id,
    parentId,
    order,
    anchorId: `anchor-${id}`,
    relationSource: "unknown",
    isManual: false,
    collapsed: false,
    createdAt: order,
    updatedAt: order
  };
}
