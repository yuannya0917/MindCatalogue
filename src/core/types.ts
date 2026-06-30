export type PlatformId = "doubao" | "chatgpt";

export type RelationSource = "adapter" | "rule" | "manual" | "unknown";

export type SourceIdType =
  | "data-msg-id"
  | "data-message-id"
  | "text-hash"
  | "index"
  | "unknown";

export interface TreeNode {
  /** 插件生成的稳定目录节点 id。 */
  id: string;
  /** 当前节点所属的 AI 对话平台。 */
  platform: PlatformId;
  /** 当前节点所属的平台会话 id。 */
  conversationId: string;
  /** 展示在目录中的用户问题文本。 */
  text: string;
  /** 标准化后的问题文本哈希，用于刷新后恢复 DOM 定位。 */
  textHash: string;
  /** 父级问题节点 id；根问题为 null。 */
  parentId: string | null;
  /** 同一会话内用户问题的正序序号，从 1 开始。 */
  order: number;
  /** 父子关系的来源。 */
  relationSource: RelationSource;
  /** 当前节点的子节点是否在目录 UI 中折叠。 */
  collapsed: boolean;
  /** 节点创建时间戳，单位为毫秒。 */
  createdAt: number;
  /** 节点最后更新时间戳，单位为毫秒。 */
  updatedAt: number;
  /** 平台提供的原始消息 id；没有则为空。 */
  sourceMessageId?: string | null;
  /** 原始消息 id 的来源类型。 */
  sourceIdType?: SourceIdType;
}
