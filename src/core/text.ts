/** 将消息文本标准化，避免换行、连续空白、零宽字符导致同一问题算出不同哈希。 */
export function normalizeMessageText(text: string) {
  return text
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** 根据标准化后的消息文本计算 SHA-256 哈希，用作刷新后恢复定位的文本指纹。 */
export async function hashText(text: string) {
  const normalizedText = normalizeMessageText(text);
  const bytes = new TextEncoder().encode(normalizedText);
  const digest = await crypto.subtle.digest("SHA-256", bytes);

  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}
