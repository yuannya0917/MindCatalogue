export const EXTENSION_LOG_MESSAGE_TYPE = "ai-catalogue:extension-log";

export type ExtensionLogLevel = "debug" | "warn" | "error";

export interface ExtensionLogMessage {
  type: typeof EXTENSION_LOG_MESSAGE_TYPE;
  level: ExtensionLogLevel;
  scope: string;
  message: string;
  data?: unknown;
}

/** 把内容脚本中的状态发送到扩展后台调试台，避免污染网页 Console。 */
export function sendExtensionLog(
  scope: string,
  message: string,
  data?: unknown,
  level: ExtensionLogLevel = "debug"
) {
  const payload: ExtensionLogMessage = {
    type: EXTENSION_LOG_MESSAGE_TYPE,
    level,
    scope,
    message,
    data
  };

  void browser.runtime.sendMessage(payload).catch(() => undefined);
}

/** 判断一条扩展内部消息是否是结构化调试日志。 */
export function isExtensionLogMessage(
  value: unknown
): value is ExtensionLogMessage {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Partial<ExtensionLogMessage>;

  return (
    candidate.type === EXTENSION_LOG_MESSAGE_TYPE &&
    (candidate.level === "debug" ||
      candidate.level === "warn" ||
      candidate.level === "error") &&
    typeof candidate.scope === "string" &&
    typeof candidate.message === "string"
  );
}
