import type { TreeNode } from "./types";

export interface DirectoryTreeNode extends TreeNode {
  children: DirectoryTreeNode[];
  depth: number;
}

export interface BuildDirectoryTreeResult {
  roots: DirectoryTreeNode[];
  orphanIds: string[];
  cycleIds: string[];
}

/** 根据节点的 parentId 关系构建可渲染的目录树，并记录孤儿节点和环形引用。 */
export function buildDirectoryTree(nodes: TreeNode[]): BuildDirectoryTreeResult {
  const sortedNodes = [...nodes].sort(compareTreeNodes);
  const nodeById = new Map<string, DirectoryTreeNode>();
  const childrenByParentId = new Map<string | null, DirectoryTreeNode[]>();
  const orphanIds: string[] = [];
  const cycleIds: string[] = [];

  for (const node of sortedNodes) {
    nodeById.set(node.id, {
      ...node,
      children: [],
      depth: 0
    });
  }

  for (const node of nodeById.values()) {
    let parentId = node.parentId;

    if (parentId && !nodeById.has(parentId)) {
      orphanIds.push(node.id);
      parentId = null;
    }

    if (parentId && createsCycle(node.id, parentId, nodeById)) {
      cycleIds.push(node.id);
      parentId = null;
    }

    const siblings = childrenByParentId.get(parentId) ?? [];
    siblings.push(node);
    childrenByParentId.set(parentId, siblings);
  }

  attachChildren(null, 0, childrenByParentId);

  return {
    roots: childrenByParentId.get(null) ?? [],
    orphanIds,
    cycleIds
  };
}

/** 递归把子节点挂到父节点下，同时写入每个节点在树中的深度。 */
function attachChildren(
  parentId: string | null,
  depth: number,
  childrenByParentId: Map<string | null, DirectoryTreeNode[]>
) {
  const children = childrenByParentId.get(parentId) ?? [];

  for (const child of children) {
    child.depth = depth;
    child.children = childrenByParentId.get(child.id) ?? [];
    attachChildren(child.id, depth + 1, childrenByParentId);
  }
}

/** 检查把 parentId 作为 nodeId 的父级是否会形成循环引用。 */
function createsCycle(
  nodeId: string,
  parentId: string,
  nodeById: Map<string, DirectoryTreeNode>
) {
  let currentParentId: string | null = parentId;
  const visited = new Set<string>();

  while (currentParentId) {
    if (currentParentId === nodeId) {
      return true;
    }

    if (visited.has(currentParentId)) {
      return true;
    }

    visited.add(currentParentId);
    currentParentId = nodeById.get(currentParentId)?.parentId ?? null;
  }

  return false;
}

/** 按会话顺序和创建时间稳定排序目录节点。 */
function compareTreeNodes(left: TreeNode, right: TreeNode) {
  if (left.order !== right.order) {
    return left.order - right.order;
  }

  return left.createdAt - right.createdAt;
}
