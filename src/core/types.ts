export type PlatformId = "doubao" | "chatgpt";

export type RelationSource = "adapter" | "rule" | "manual" | "unknown";

export type SourceIdType =
  | "data-msg-id"
  | "data-message-id"
  | "text-hash"
  | "index"
  | "unknown";

export interface TreeNode {
  id: string;
  platform: PlatformId;
  conversationId: string;
  text: string;
  parentId: string | null;
  order: number;
  anchorId: string;
  relationSource: RelationSource;
  isManual: boolean;
  collapsed: boolean;
  createdAt: number;
  updatedAt: number;
  sourceMessageId?: string | null;
  sourceIdType?: SourceIdType;
}
