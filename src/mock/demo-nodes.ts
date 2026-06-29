import type { TreeNode } from "../core/types";

const now = Date.now();

export const demoNodes: TreeNode[] = [
  createDemoNode({
    id: "demo-1",
    text: "机器学习是什么？",
    parentId: null,
    order: 1
  }),
  createDemoNode({
    id: "demo-1-1",
    text: "监督学习和无监督学习有什么区别？",
    parentId: "demo-1",
    order: 2,
    relationSource: "rule"
  }),
  createDemoNode({
    id: "demo-1-1-1",
    text: "能不能用生活里的例子解释？",
    parentId: "demo-1-1",
    order: 3,
    relationSource: "rule"
  }),
  createDemoNode({
    id: "demo-1-2",
    text: "梯度下降怎么理解？",
    parentId: "demo-1",
    order: 4,
    relationSource: "adapter"
  }),
  createDemoNode({
    id: "demo-2",
    text: "帮我梳理这篇论文的研究问题",
    parentId: null,
    order: 5
  }),
  createDemoNode({
    id: "demo-2-1",
    text: "方法部分具体创新在哪里？",
    parentId: "demo-2",
    order: 6,
    relationSource: "adapter"
  }),
  createDemoNode({
    id: "demo-2-2",
    text: "实验设计有没有明显缺陷？",
    parentId: "demo-2",
    order: 7,
    relationSource: "rule"
  })
];

function createDemoNode(
  node: Pick<TreeNode, "id" | "text" | "parentId" | "order"> & Partial<TreeNode>
): TreeNode {
  return {
    id: node.id,
    platform: "doubao",
    conversationId: "demo-conversation",
    text: node.text,
    parentId: node.parentId,
    order: node.order,
    anchorId: `anchor-${node.id}`,
    relationSource: node.relationSource ?? "adapter",
    isManual: node.isManual ?? false,
    collapsed: node.collapsed ?? false,
    createdAt: now + node.order,
    updatedAt: now + node.order,
    sourceMessageId: node.sourceMessageId ?? node.id,
    sourceIdType: node.sourceIdType ?? "data-msg-id"
  };
}
