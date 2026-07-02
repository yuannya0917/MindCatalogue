import type { PlatformId, TreeNode } from "./types";

export interface ConversationRecord {
  platform: PlatformId;
  conversationId: string;
  url: string;
  createdAt: number;
  updatedAt: number;
}

export async function upsertConversation(record: ConversationRecord) {
  const existing = await getConversation(record.platform, record.conversationId);

  await storage.setItem(getConversationKey(record.platform, record.conversationId), {
    ...record,
    createdAt: existing?.createdAt ?? record.createdAt,
    updatedAt: record.updatedAt
  });
}

export async function getConversation(
  platform: PlatformId,
  conversationId: string
) {
  return storage.getItem<ConversationRecord>(
    getConversationKey(platform, conversationId)
  );
}

export async function getConversationNodes(
  platform: PlatformId,
  conversationId: string
) {
  return (
    (await storage.getItem<TreeNode[]>(getNodesKey(platform, conversationId))) ??
    []
  );
}

export async function upsertConversationNode(node: TreeNode) {
  const nodes = await getConversationNodes(node.platform, node.conversationId);
  const existingIndex = nodes.findIndex((candidate) => {
    if (candidate.id === node.id) {
      return true;
    }

    return Boolean(
      node.sourceMessageId &&
        candidate.sourceMessageId &&
        node.sourceMessageId === candidate.sourceMessageId
    );
  });

  const nextNodes =
    existingIndex >= 0
      ? nodes.map((candidate, index) =>
          index === existingIndex
            ? { ...candidate, ...node, createdAt: candidate.createdAt }
            : candidate
        )
      : [...nodes, node];

  nextNodes.sort((left, right) => {
    if (left.order !== right.order) {
      return left.order - right.order;
    }

    return left.createdAt - right.createdAt;
  });

  await storage.setItem(getNodesKey(node.platform, node.conversationId), nextNodes);
  return nextNodes;
}

function getConversationKey(
  platform: PlatformId,
  conversationId: string
): `local:${string}` {
  return `local:conversation:${platform}:${conversationId}`;
}

function getNodesKey(
  platform: PlatformId,
  conversationId: string
): `local:${string}` {
  return `local:nodes:${platform}:${conversationId}`;
}
