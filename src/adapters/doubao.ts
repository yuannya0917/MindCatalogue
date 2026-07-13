import {
  attachNodeAnchor,
  findElementByNodeAnchor
} from "../core/anchor";
import { findBestMessageMatch } from "../core/dom-locator";
import type { TreeNode } from "../core/types";

const MESSAGE_ID_SELECTOR = "[data-message-id]";
const USER_BUBBLE_SELECTOR = ".bg-g-send-msg-bubble-bg";
const MAX_SCROLL_ATTEMPTS = 24;
const SCROLL_SETTLE_MS = 220;

/** 判断当前页面是否是豆包对话页。 */
export function isDoubaoPage(location: Location = window.location) {
  return (
    location.hostname === "www.doubao.com" &&
    (location.pathname === "/chat" || location.pathname.startsWith("/chat/"))
  );
}

/** 从豆包对话页 URL 中提取 conversationId。 */
export function getDoubaoConversationId(location: Location = window.location) {
  const match = location.pathname.match(/^\/chat\/([^/?#]+)/);
  return match?.[1] ?? null;
}

/** 按目录节点跳转到豆包页面中的用户问题消息。 */
export async function scrollDoubaoToNode(
  node: TreeNode,
  root: ParentNode = document
) {
  const anchoredElement = findElementByNodeAnchor(root, node.id);

  if (anchoredElement) {
    scrollMessageIntoView(anchoredElement);
    return true;
  }

  const loadedElement = await findLoadedDoubaoUserMessage(node, root);

  if (loadedElement) {
    attachNodeAnchor(loadedElement, node.id);
    scrollMessageIntoView(loadedElement);
    return true;
  }

  return scrollAndFindDoubaoUserMessage(node, root);
}

/** 查找豆包页面当前可见/已加载的用户消息 DOM。 */
export function getDoubaoUserMessageElements(root: ParentNode = document) {
  return getDoubaoMessageElements(root).filter(isDoubaoUserMessageElement);
}

/** 查找豆包页面当前可见或已加载的全部消息 DOM。 */
export function getDoubaoMessageElements(root: ParentNode = document) {
  return Array.from(root.querySelectorAll<HTMLElement>(MESSAGE_ID_SELECTOR));
}

/** 从豆包用户消息 DOM 中提取问题文本。 */
export function extractDoubaoUserMessageText(element: HTMLElement) {
  const bubble = element.querySelector<HTMLElement>(USER_BUBBLE_SELECTOR);
  return (bubble ?? element).innerText;
}

/** 查找豆包虚拟列表的滚动容器。 */
export function getDoubaoMessageScroller(root: ParentNode = document) {
  const scrollers = Array.from(root.querySelectorAll<HTMLElement>(".scroller"));

  return scrollers.find((element) => {
    return (
      element.scrollHeight > element.clientHeight &&
      element.querySelector(MESSAGE_ID_SELECTOR)
    );
  }) ?? null;
}

/** 判断一个带 data-message-id 的消息 DOM 是否是用户发送的问题。 */
export function isDoubaoUserMessageElement(element: HTMLElement) {
  return (
    element.classList.contains("justify-end") ||
    Boolean(element.querySelector(USER_BUBBLE_SELECTOR))
  );
}

/** 从指定消息向前查找最近一条用户消息。 */
export function findPreviousDoubaoUserMessage(
  message: HTMLElement,
  root: ParentNode = document
) {
  const messages = getDoubaoMessageElements(root);
  const messageIndex = messages.indexOf(message);

  if (messageIndex <= 0) {
    return null;
  }

  for (let index = messageIndex - 1; index >= 0; index -= 1) {
    const candidate = messages[index];

    if (candidate && isDoubaoUserMessageElement(candidate)) {
      return candidate;
    }
  }

  return null;
}

/** 在当前已加载的豆包用户消息里查找目标节点。 */
async function findLoadedDoubaoUserMessage(
  node: TreeNode,
  root: ParentNode
) {
  const sourceElement = findDoubaoMessageBySourceId(node, root);

  if (sourceElement && isDoubaoUserMessageElement(sourceElement)) {
    return sourceElement;
  }

  return findBestMessageMatch({
    node,
    elements: getDoubaoUserMessageElements(root),
    extractText: extractDoubaoUserMessageText
  });
}

/** 优先用豆包自己的 data-message-id 查找消息 DOM。 */
function findDoubaoMessageBySourceId(node: TreeNode, root: ParentNode) {
  if (!node.sourceMessageId) {
    return null;
  }

  return root.querySelector<HTMLElement>(
    `[data-message-id="${node.sourceMessageId}"]`
  );
}

/** 对豆包虚拟列表向上滚动加载旧消息，并在每次加载后重试定位。 */
async function scrollAndFindDoubaoUserMessage(
  node: TreeNode,
  root: ParentNode
) {
  const scroller = getDoubaoMessageScroller(root);

  if (!scroller) {
    return false;
  }

  for (let attempt = 0; attempt < MAX_SCROLL_ATTEMPTS; attempt += 1) {
    const beforeScrollTop = scroller.scrollTop;
    scrollTowardOlderMessages(scroller);
    await wait(SCROLL_SETTLE_MS);

    const element = await findLoadedDoubaoUserMessage(node, root);

    if (element) {
      attachNodeAnchor(element, node.id);
      scrollMessageIntoView(element);
      return true;
    }

    if (scroller.scrollTop === beforeScrollTop && scroller.scrollTop <= 0) {
      break;
    }
  }

  return false;
}

/** 将豆包滚动容器向更早的消息方向移动一屏。 */
function scrollTowardOlderMessages(scroller: HTMLElement) {
  scroller.scrollBy({
    top: -Math.max(scroller.clientHeight * 0.85, 480),
    behavior: "auto"
  });
}

/** 将匹配到的消息滚动到视口中间，方便用户确认跳转结果。 */
function scrollMessageIntoView(element: HTMLElement) {
  element.scrollIntoView({
    block: "center",
    inline: "nearest",
    behavior: "smooth"
  });
}

/** 等待虚拟列表完成一轮 DOM 更新。 */
function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}
