import type { PlatformId, TreeNode } from "./types";

export interface ConversationRecord {
  platform: PlatformId;
  conversationId: string;
  url: string;
  /** 只有插件亲眼观察到创建流程的会话才允许生成目录。 */
  trackingOrigin?: "created-with-extension";
  createdAt: number;
  updatedAt: number;
}

/** 新增或更新会话元数据，保留首次创建时间并刷新更新时间。 */
export async function upsertConversation(record: ConversationRecord) {
  const existing = await getConversation(record.platform, record.conversationId);

  await storage.setItem(getConversationKey(record.platform, record.conversationId), {
    ...record,
    createdAt: existing?.createdAt ?? record.createdAt,
    updatedAt: record.updatedAt
  });
}

/** 从本地扩展存储读取指定平台会话的元数据。 */
export async function getConversation(
  platform: PlatformId,
  conversationId: string
) {
  return storage.getItem<ConversationRecord>(
    getConversationKey(platform, conversationId)
  );
}

/** 读取指定会话下已经捕获到的目录节点列表。 */
export async function getConversationNodes(
  platform: PlatformId,
  conversationId: string
) {
  return (
    (await storage.getItem<TreeNode[]>(getNodesKey(platform, conversationId))) ??
    []
  );
}

/** 按节点 id 或平台消息 id 合并写入目录节点，并保持节点顺序稳定。 */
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

/** 生成会话元数据在本地存储中的键名。 */
function getConversationKey(
  platform: PlatformId,
  conversationId: string
): `local:${string}` {
  return `local:conversation:${platform}:${conversationId}`;
}

/** 生成会话目录节点列表在本地存储中的键名。 */
function getNodesKey(
  platform: PlatformId,
  conversationId: string
): `local:${string}` {
  return `local:nodes:${platform}:${conversationId}`;
}
