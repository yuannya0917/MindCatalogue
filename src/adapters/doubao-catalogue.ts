import {
  extractDoubaoUserMessageText,
  findPreviousDoubaoUserMessage,
  getDoubaoConversationId,
  getDoubaoMessageElements,
  getDoubaoUserMessageElements,
  isDoubaoUserMessageElement,
  isDoubaoPage
} from "./doubao";
import {
  getConversationNodes,
  upsertConversation,
  upsertConversationNode
} from "../core/catalogue-storage";
import { hashText } from "../core/text";
import type { RelationSource, TreeNode } from "../core/types";

const PLATFORM = "doubao";
const FOLLOW_UP_TTL_MS = 5 * 60 * 1000;
const PENDING_MESSAGE_TTL_MS = 2 * 60 * 1000;
const MESSAGE_SETTLE_MS = 500;
const DEBUG_PREFIX = "[AI Catalogue][Doubao]";

interface PendingFollowUp {
  parentNodeId: string;
  conversationId: string;
  createdAt: number;
}

interface PendingUserMessage {
  conversationId: string;
  element: HTMLElement;
  sourceMessageId: string;
  text: string;
  textHash: string;
  parentId: string | null;
  relationSource: RelationSource;
  order: number;
  createdAt: number;
}

export interface DoubaoCatalogueController {
  disconnect(): void;
}

export interface StartDoubaoCatalogueOptions {
  onNodesChange(nodes: TreeNode[]): void;
}

export function startDoubaoCatalogue({
  onNodesChange
}: StartDoubaoCatalogueOptions): DoubaoCatalogueController | null {
  const state = createDoubaoCatalogueState(onNodesChange);
  state.start();

  return {
    disconnect() {
      state.stop();
    }
  };
}

function createDoubaoCatalogueState(onNodesChange: (nodes: TreeNode[]) => void) {
  let currentConversationId: string | null = null;
  let pendingFollowUp: PendingFollowUp | null = null;
  let pendingUserMessage: PendingUserMessage | null = null;
  let isScanning = false;

  const observer = new MutationObserver(() => {
    void scan();
  });

  function start() {
    debug("start controller", {
      href: window.location.href,
      isDoubaoPage: isDoubaoPage()
    });
    document.addEventListener("click", handleClick, true);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-label", "title", "data-loading", "data-state"]
    });
    void scan();
  }

  function stop() {
    debug("stop controller");
    document.removeEventListener("click", handleClick, true);
    observer.disconnect();
  }

  async function scan() {
    if (isScanning || !isDoubaoPage()) {
      return;
    }

    isScanning = true;

    try {
      const conversationId = getDoubaoConversationId();

      if (!conversationId || isProvisionalConversationId(conversationId)) {
        debug("skip scan without final conversation id", {
          href: window.location.href,
          conversationId
        });
        resetPendingState();
        onNodesChange([]);
        return;
      }

      if (conversationId !== currentConversationId) {
        debug("conversation changed", {
          previousConversationId: currentConversationId,
          conversationId
        });
        currentConversationId = conversationId;
        resetPendingState();
        onNodesChange(await getConversationNodes(PLATFORM, conversationId));
      }

      await upsertConversation({
        platform: PLATFORM,
        conversationId,
        url: window.location.href,
        createdAt: Date.now(),
        updatedAt: Date.now()
      });

      let didCommit = false;

      do {
        expirePendingState();
        await captureNextUserMessage(conversationId);
        didCommit = await commitPendingMessageIfStable(conversationId);
      } while (didCommit);
    } finally {
      isScanning = false;
    }
  }

  function handleClick(event: MouseEvent) {
    const target = event.target;

    if (!(target instanceof HTMLElement)) {
      return;
    }

    const button = target.closest("button");

    if (!button || button.textContent?.trim() !== "追问") {
      return;
    }

    debug("follow-up button clicked", {
      text: button.textContent?.trim()
    });
    void captureFollowUpFromButton(button);
  }

  async function captureFollowUpFromButton(button: HTMLButtonElement) {
    const conversationId = getDoubaoConversationId();

    if (!conversationId) {
      debug("ignore follow-up click without conversation id");
      return;
    }

    const assistantMessage = findAssistantMessageForFollowUpButton(button);

    if (!assistantMessage) {
      debug("follow-up click has no assistant message container");
      pendingFollowUp = null;
      return;
    }

    const userMessage = findPreviousDoubaoUserMessage(assistantMessage);
    const userSourceMessageId = userMessage?.dataset.messageId;

    if (!userSourceMessageId) {
      debug("follow-up click has no previous user message", {
        assistantSourceMessageId: assistantMessage.dataset.messageId ?? null
      });
      pendingFollowUp = null;
      return;
    }

    const parentNode = (await getConversationNodes(PLATFORM, conversationId)).find(
      (node) => node.sourceMessageId === userSourceMessageId
    );
    const parentNodeId =
      parentNode?.id ?? createNodeId(conversationId, userSourceMessageId, 0, "");

    pendingFollowUp = {
      parentNodeId,
      conversationId,
      createdAt: Date.now()
    };

    debug("capture follow-up context", {
      conversationId,
      parentNodeId,
      parentNodeFound: Boolean(parentNode),
      userSourceMessageId,
      assistantSourceMessageId: assistantMessage.dataset.messageId ?? null
    });
  }

  async function captureNextUserMessage(conversationId: string) {
    if (pendingUserMessage) {
      debug("pending user message already exists", {
        sourceMessageId: pendingUserMessage.sourceMessageId,
        text: pendingUserMessage.text
      });
      return;
    }

    const nodes = await getConversationNodes(PLATFORM, conversationId);
    const knownSourceMessageIds = new Set(
      nodes
        .map((node) => node.sourceMessageId)
        .filter((sourceMessageId): sourceMessageId is string =>
          Boolean(sourceMessageId)
        )
    );
    const userElements = getDoubaoUserMessageElements();

    debug("scan user messages", {
      conversationId,
      totalUserMessages: userElements.length,
      knownUserMessages: knownSourceMessageIds.size
    });

    for (const [index, element] of userElements.entries()) {
      const sourceMessageId = element.dataset.messageId;

      if (!sourceMessageId || knownSourceMessageIds.has(sourceMessageId)) {
        continue;
      }

      const stableMessage = await collectStableUserMessage(element);

      if (!stableMessage) {
        debug("skip unstable user message", {
          sourceMessageId
        });
        continue;
      }

      const followUp = consumeValidPendingFollowUp(conversationId);

      pendingUserMessage = {
        conversationId,
        element,
        sourceMessageId: stableMessage.sourceMessageId,
        text: stableMessage.text,
        textHash: await hashText(stableMessage.text),
        parentId: followUp?.parentNodeId ?? null,
        relationSource: followUp ? "adapter" : "unknown",
        order: index + 1,
        createdAt: Date.now()
      };
      debug("capture pending user message", {
        conversationId,
        sourceMessageId: pendingUserMessage.sourceMessageId,
        text: pendingUserMessage.text,
        parentId: pendingUserMessage.parentId,
        relationSource: pendingUserMessage.relationSource,
        order: pendingUserMessage.order
      });
      return;
    }
  }

  async function commitPendingMessageIfStable(conversationId: string) {
    if (
      !pendingUserMessage ||
      pendingUserMessage.conversationId !== conversationId
    ) {
      return false;
    }

    if (!pendingUserMessage.element.isConnected) {
      debug("discard pending user message because element disconnected", {
        sourceMessageId: pendingUserMessage.sourceMessageId
      });
      pendingUserMessage = null;
      return false;
    }

    if (!isAssistantAfterUserStable(pendingUserMessage.element)) {
      debug("pending user message waits for stable assistant", {
        sourceMessageId: pendingUserMessage.sourceMessageId,
        text: pendingUserMessage.text
      });
      return false;
    }

    const node: TreeNode = {
      id: createNodeId(
        conversationId,
        pendingUserMessage.sourceMessageId,
        pendingUserMessage.order,
        pendingUserMessage.textHash
      ),
      platform: PLATFORM,
      conversationId,
      text: pendingUserMessage.text,
      textHash: pendingUserMessage.textHash,
      parentId: pendingUserMessage.parentId,
      order: pendingUserMessage.order,
      relationSource: pendingUserMessage.relationSource,
      collapsed: false,
      createdAt: pendingUserMessage.createdAt,
      updatedAt: Date.now(),
      sourceMessageId: pendingUserMessage.sourceMessageId,
      sourceIdType: "data-message-id"
    };

    const nodes = await upsertConversationNode(node);
    pendingFollowUp = null;
    pendingUserMessage = null;
    debug("commit tree node", {
      id: node.id,
      text: node.text,
      parentId: node.parentId,
      nodeCount: nodes.length
    });
    onNodesChange(nodes);
    return true;
  }

  function consumeValidPendingFollowUp(conversationId: string) {
    if (!pendingFollowUp) {
      return null;
    }

    const isValid =
      pendingFollowUp.conversationId === conversationId &&
      Date.now() - pendingFollowUp.createdAt <= FOLLOW_UP_TTL_MS;
    const followUp = isValid ? pendingFollowUp : null;

    pendingFollowUp = null;
    return followUp;
  }

  function expirePendingState() {
    const now = Date.now();

    if (
      pendingFollowUp &&
      now - pendingFollowUp.createdAt > FOLLOW_UP_TTL_MS
    ) {
      debug("expire pending follow-up", {
        parentNodeId: pendingFollowUp.parentNodeId
      });
      pendingFollowUp = null;
    }

    if (
      pendingUserMessage &&
      now - pendingUserMessage.createdAt > PENDING_MESSAGE_TTL_MS
    ) {
      debug("expire pending user message", {
        sourceMessageId: pendingUserMessage.sourceMessageId,
        text: pendingUserMessage.text
      });
      pendingUserMessage = null;
    }
  }

  function resetPendingState() {
    pendingFollowUp = null;
    pendingUserMessage = null;
  }

  return { start, stop };
}

async function collectStableUserMessage(element: HTMLElement) {
  const firstText = extractDoubaoUserMessageText(element);
  const firstId = element.dataset.messageId;

  await wait(MESSAGE_SETTLE_MS);

  if (!element.isConnected) {
    return null;
  }

  const secondText = extractDoubaoUserMessageText(element);
  const secondId = element.dataset.messageId;

  if (!secondId || !secondText.trim()) {
    return null;
  }

  if (firstId !== secondId || firstText !== secondText) {
    return null;
  }

  return {
    sourceMessageId: secondId,
    text: secondText
  };
}

function isAssistantAfterUserStable(userMessage: HTMLElement) {
  const assistantMessage = findNextMessageElement(userMessage);

  if (!assistantMessage) {
    debug("no assistant message after pending user message");
    return false;
  }

  return (
    hasRegenerateButton(assistantMessage) ||
    hasFollowUpButton(assistantMessage) ||
    hasActionButtonCluster(assistantMessage) ||
    hasStableActionNearMessage(assistantMessage)
  );
}

function findNextMessageElement(message: HTMLElement) {
  const messages = getDoubaoMessageElements();
  const messageIndex = messages.indexOf(message);

  if (messageIndex < 0) {
    return null;
  }

  return messages[messageIndex + 1] ?? null;
}

function findAssistantMessageForFollowUpButton(button: HTMLButtonElement) {
  const closestMessage = button.closest<HTMLElement>("[data-message-id]");

  if (closestMessage && !isDoubaoUserMessageElement(closestMessage)) {
    return closestMessage;
  }

  return findNearestAssistantMessageByPosition(button);
}

function findNearestAssistantMessageByPosition(button: HTMLElement) {
  const buttonRect = button.getBoundingClientRect();
  const buttonCenterY = buttonRect.top + buttonRect.height / 2;
  const buttonCenterX = buttonRect.left + buttonRect.width / 2;

  const candidates = getDoubaoMessageElements()
    .filter((message) => !isDoubaoUserMessageElement(message))
    .map((message) => {
      const rect = message.getBoundingClientRect();
      const verticalDistance =
        buttonCenterY >= rect.top && buttonCenterY <= rect.bottom
          ? 0
          : Math.min(
              Math.abs(buttonCenterY - rect.top),
              Math.abs(buttonCenterY - rect.bottom)
            );
      const horizontalOverlap =
        buttonCenterX >= rect.left - 240 && buttonCenterX <= rect.right + 240;

      return {
        message,
        verticalDistance,
        horizontalOverlap
      };
    })
    .filter((candidate) => candidate.horizontalOverlap)
    .sort((left, right) => left.verticalDistance - right.verticalDistance);

  const nearest = candidates[0];

  if (!nearest || nearest.verticalDistance > 240) {
    debug("no assistant message near follow-up button", {
      candidateCount: candidates.length,
      nearestDistance: nearest?.verticalDistance ?? null
    });
    return null;
  }

  debug("matched assistant message by follow-up button position", {
    assistantSourceMessageId: nearest.message.dataset.messageId ?? null,
    verticalDistance: nearest.verticalDistance
  });
  return nearest.message;
}

function hasRegenerateButton(element: HTMLElement) {
  const didMatch = getButtonAccessibleTexts(element).some((text) =>
    text.includes("重新生成")
  );

  if (didMatch) {
    debug("stable assistant matched regenerate button");
  }

  return didMatch;
}

function hasFollowUpButton(element: HTMLElement) {
  const didMatch = getButtonAccessibleTexts(element).some((text) => text === "追问");

  if (didMatch) {
    debug("stable assistant matched follow-up button");
  }

  return didMatch;
}

function hasActionButtonCluster(element: HTMLElement) {
  const buttons = getActionLikeButtons(element);
  const didMatch = buttons.length >= 3;

  if (didMatch) {
    debug("stable assistant matched action button cluster", {
      buttonCount: buttons.length,
      texts: buttons.map(getButtonAccessibleText)
    });
  }

  return didMatch;
}

function hasStableActionNearMessage(message: HTMLElement) {
  const messageRect = message.getBoundingClientRect();
  const buttons = getActionLikeButtons(document);
  const nearbyButtons = buttons.filter((button) => {
    const buttonRect = button.getBoundingClientRect();
    const verticalDistance = Math.max(0, buttonRect.top - messageRect.bottom);

    return (
      verticalDistance <= 180 &&
      buttonRect.bottom >= messageRect.top &&
      buttonRect.left <= messageRect.right &&
      buttonRect.right >= messageRect.left
    );
  });

  if (nearbyButtons.length >= 3) {
    debug("stable assistant matched nearby action button cluster", {
      buttonCount: nearbyButtons.length,
      texts: nearbyButtons.map(getButtonAccessibleText)
    });
    return true;
  }

  return nearbyButtons.some((button) => {
    const text = getButtonAccessibleText(button);

    if (text !== "追问" && !text.includes("重新生成")) {
      return false;
    }

    const buttonRect = button.getBoundingClientRect();
    const verticalDistance = Math.max(0, buttonRect.top - messageRect.bottom);
    const isNearBelowMessage =
      verticalDistance <= 160 &&
      buttonRect.bottom >= messageRect.top &&
      buttonRect.left <= messageRect.right &&
      buttonRect.right >= messageRect.left;

    if (isNearBelowMessage) {
      debug("stable assistant matched nearby action button", {
        text,
        verticalDistance
      });
    }

    return isNearBelowMessage;
  });
}

function getActionLikeButtons(root: ParentNode) {
  return Array.from(root.querySelectorAll<HTMLButtonElement>("button")).filter(
    (button) => {
      if (button.closest(`#ai-catalogue-sidebar-host`)) {
        return false;
      }

      return (
        button.dataset.dbxName === "button" ||
        button.dataset.triggerType === "hover" ||
        button.hasAttribute("data-disabled") ||
        Boolean(getButtonAccessibleText(button))
      );
    }
  );
}

function getButtonAccessibleTexts(element: HTMLElement) {
  return Array.from(element.querySelectorAll<HTMLButtonElement>("button")).map(
    getButtonAccessibleText
  );
}

function getButtonAccessibleText(button: HTMLButtonElement) {
  return [
    button.getAttribute("aria-label"),
    button.getAttribute("title"),
    button.textContent
  ]
    .filter((value): value is string => Boolean(value))
    .join(" ")
    .trim();
}

function createNodeId(
  conversationId: string,
  sourceMessageId: string | null,
  order: number,
  textHash: string
) {
  if (sourceMessageId) {
    return `${PLATFORM}:${conversationId}:${sourceMessageId}`;
  }

  return `${PLATFORM}:${conversationId}:${order}:${textHash.slice(0, 8)}`;
}

function isProvisionalConversationId(conversationId: string) {
  return conversationId === "local_id" || conversationId.startsWith("local_");
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function debug(message: string, data?: unknown) {
  if (data === undefined) {
    console.log(DEBUG_PREFIX, message);
    return;
  }

  console.log(DEBUG_PREFIX, message, data);
}
