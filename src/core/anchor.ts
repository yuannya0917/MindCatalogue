const ANCHOR_ATTRIBUTE = "data-ai-catalogue-anchor";

/** 将节点 id 转成适合放进 DOM 属性和 CSS 选择器的安全字符串。 */
export function toSafeAnchorPart(value: string) {
  return value.replace(/[^a-zA-Z0-9_-]/g, "-");
}

/** 根据目录节点 id 派生运行时锚点 id；锚点不持久化，只在需要时重新计算。 */
export function getNodeAnchorId(nodeId: string) {
  return `ai-catalogue-${toSafeAnchorPart(nodeId)}`;
}

/** 给消息 DOM 注入运行时锚点，后续点击目录时可以优先快速定位。 */
export function attachNodeAnchor(element: HTMLElement, nodeId: string) {
  element.setAttribute(ANCHOR_ATTRIBUTE, getNodeAnchorId(nodeId));
}

/** 在指定 DOM 范围内按节点 id 查找已经注入过的运行时锚点。 */
export function findElementByNodeAnchor(root: ParentNode, nodeId: string) {
  const anchorId = getNodeAnchorId(nodeId);
  return root.querySelector<HTMLElement>(
    `[${ANCHOR_ATTRIBUTE}="${anchorId}"]`
  );
}
