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
  getConversation,
  getConversationNodes,
  upsertConversation,
  upsertConversationNode
} from "../core/catalogue-storage";
import { hashText } from "../core/text";
import { sendExtensionLog } from "../core/extension-log";
import type { RelationSource, TreeNode } from "../core/types";

const PLATFORM = "doubao";
const FOLLOW_UP_TTL_MS = 5 * 60 * 1000;
const PENDING_MESSAGE_TTL_MS = 2 * 60 * 1000;
const MESSAGE_SETTLE_MS = 500;
const TRACKING_ORIGIN = "created-with-extension";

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
  /** 停止页面监听和 DOM 观察，释放目录捕获控制器。 */
  disconnect(): void;
}

export interface StartDoubaoCatalogueOptions {
  /** 当当前会话目录节点发生变化时通知 UI 重新渲染。 */
  onNodesChange(nodes: TreeNode[]): void;
}

/** 启动豆包目录捕获控制器，并返回可断开的生命周期句柄。 */
export function startDoubaoCatalogue({
  onNodesChange
}: StartDoubaoCatalogueOptions): DoubaoCatalogueController | null {
  const state = createDoubaoCatalogueState(onNodesChange);
  state.start();

  return {
    /** 暴露给调用方的停止入口，用于卸载目录捕获控制器。 */
    disconnect() {
      state.stop();
    }
  };
}

/** 创建豆包目录捕获的内部状态机，负责扫描页面、捕获追问关系和提交节点。 */
function createDoubaoCatalogueState(onNodesChange: (nodes: TreeNode[]) => void) {
  let currentConversationId: string | null = null;
  let pendingFollowUp: PendingFollowUp | null = null;
  let pendingUserMessage: PendingUserMessage | null = null;
  let observedProvisionalConversation = false;
  let isScanning = false;

  const observer = new MutationObserver(() => {
    void scan();
  });

  /** 绑定页面事件和 DOM 观察器，并立即执行一次扫描。 */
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

  /** 解绑页面事件和 DOM 观察器，停止目录捕获。 */
  function stop() {
    debug("stop controller");
    document.removeEventListener("click", handleClick, true);
    observer.disconnect();
  }

  /** 扫描当前豆包会话，捕获稳定的新增用户消息并同步目录节点。 */
  async function scan() {
    if (isScanning || !isDoubaoPage()) {
      return;
    }

    isScanning = true;

    try {
      const conversationId = getDoubaoConversationId();

      if (!conversationId || isProvisionalConversationId(conversationId)) {
        if (conversationId && isProvisionalConversationId(conversationId)) {
          observedProvisionalConversation = true;
          debug("observe provisional conversation creation", {
            conversationId
          });
        } else if (observedProvisionalConversation) {
          observedProvisionalConversation = false;
          debug("cancel provisional conversation tracking");
        }
        debug("skip scan without final conversation id", {
          href: window.location.href,
          conversationId
        });
        resetPendingState();
        onNodesChange([]);
        return;
      }

      const existingConversation = await getConversation(
        PLATFORM,
        conversationId
      );
      const wasCreatedWithExtension =
        existingConversation?.trackingOrigin === TRACKING_ORIGIN;
      const shouldTrack =
        wasCreatedWithExtension || observedProvisionalConversation;

      if (conversationId !== currentConversationId) {
        const previousConversationId = currentConversationId;
        currentConversationId = conversationId;
        resetPendingState();
        const nodes = shouldTrack
          ? await getConversationNodes(PLATFORM, conversationId)
          : [];

        debug("conversation changed", {
          previousConversationId,
          conversationId,
          shouldTrack,
          nodes
        });
        onNodesChange(nodes);
      }

      if (!shouldTrack) {
        debug("skip conversation not created with extension", {
          conversationId
        });
        return;
      }

      await upsertConversation({
        platform: PLATFORM,
        conversationId,
        url: window.location.href,
        trackingOrigin: TRACKING_ORIGIN,
        createdAt: Date.now(),
        updatedAt: Date.now()
      });
      observedProvisionalConversation = false;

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

  /** 捕获追问按钮点击，用于把下一条用户消息挂到上一轮问题下面。 */
  function handleClick(event: MouseEvent) {
    const target = event.target;

    if (!(target instanceof Element)) {
      return;
    }

    const followUpControl = findFollowUpControl(target);

    if (!followUpControl) {
      return;
    }

    debug("follow-up control clicked", {
      tagName: followUpControl.tagName,
      className: followUpControl.className
    });
    void captureFollowUpFromControl(followUpControl);
  }

  /** 从追问控件所在的助手消息反推出父级用户问题节点。 */
  async function captureFollowUpFromControl(control: HTMLElement) {
    const conversationId = getDoubaoConversationId();

    if (!conversationId) {
      debug("ignore follow-up click without conversation id");
      return;
    }

    const conversation = await getConversation(PLATFORM, conversationId);

    if (conversation?.trackingOrigin !== TRACKING_ORIGIN) {
      debug("ignore follow-up click in untracked conversation", {
        conversationId
      });
      pendingFollowUp = null;
      return;
    }

    const assistantMessage = findAssistantMessageForFollowUpControl(control);

    if (!assistantMessage) {
      debug("follow-up click has no assistant message container", {
        control: describeElement(control),
        loadedMessageCount: getDoubaoMessageElements().length
      });
      pendingFollowUp = null;
      return;
    }

    const userMessage = findPreviousDoubaoUserMessage(assistantMessage);
    const userSourceMessageId = userMessage?.dataset.messageId;

    if (!userSourceMessageId) {
      debug("follow-up click has no previous user message");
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
      userSourceMessageId
    });
  }

  /** 查找下一条尚未入库且文本稳定的用户消息，并暂存等待助手回答稳定。 */
  async function captureNextUserMessage(conversationId: string) {
    if (pendingUserMessage) {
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

    for (const [index, element] of userElements.entries()) {
      const sourceMessageId = element.dataset.messageId;

      if (!sourceMessageId || knownSourceMessageIds.has(sourceMessageId)) {
        continue;
      }

      const stableMessage = await collectStableUserMessage(element);

      if (!stableMessage) {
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

  /** 当助手回答已稳定时，把暂存的用户消息提交为目录节点。 */
  async function commitPendingMessageIfStable(conversationId: string) {
    if (
      !pendingUserMessage ||
      pendingUserMessage.conversationId !== conversationId
    ) {
      return false;
    }

    if (!pendingUserMessage.element.isConnected) {
      debug("discard disconnected pending user message", {
        sourceMessageId: pendingUserMessage.sourceMessageId
      });
      pendingUserMessage = null;
      return false;
    }

    if (!isAssistantAfterUserStable(pendingUserMessage.element)) {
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
      node,
      nodes
    });
    onNodesChange(nodes);
    return true;
  }

  /** 取出仍在有效期内的追问上下文，并清空这次待消费状态。 */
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

  /** 清理超时的追问上下文和待提交用户消息，避免旧状态污染新扫描。 */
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
        sourceMessageId: pendingUserMessage.sourceMessageId
      });
      pendingUserMessage = null;
    }
  }

  /** 清空所有跨扫描暂存状态，通常用于切换或离开会话。 */
  function resetPendingState() {
    pendingFollowUp = null;
    pendingUserMessage = null;
  }

  return { start, stop };
}

/**
 * 豆包的追问控件可能是 div，也可能点击到内部 svg；沿祖先向上查找，
 * 避免依赖带构建哈希的 toolItem class 名。
 */
function findFollowUpControl(target: Element) {
  let current: Element | null = target;

  for (let depth = 0; current && depth < 6; depth += 1) {
    if (current instanceof HTMLElement) {
      const accessibleNames = [
        current.getAttribute("aria-label"),
        current.getAttribute("title"),
        current.textContent
      ]
        .filter((value): value is string => Boolean(value))
        .map((value) => value.trim());

      if (accessibleNames.includes("追问")) {
        return current;
      }
    }

    current = current.parentElement;
  }

  return null;
}

/** 等待一小段时间后再次读取消息，确认消息 id 和文本没有继续变化。 */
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

/** 判断用户消息之后的助手消息是否已经出现可操作按钮，表示回答基本完成。 */
function isAssistantAfterUserStable(userMessage: HTMLElement) {
  const assistantMessage = findNextMessageElement(userMessage);

  if (!assistantMessage) {
    return false;
  }

  const isStable = (
    hasRegenerateButton(assistantMessage) ||
    hasFollowUpButton(assistantMessage) ||
    hasActionButtonCluster(assistantMessage) ||
    hasStableActionNearMessage(assistantMessage)
  );

  if (isStable) {
    debug("assistant response stable", {
      assistantSourceMessageId: assistantMessage.dataset.messageId ?? null
    });
  }

  return isStable;
}

/** 获取指定消息之后的下一条消息 DOM。 */
function findNextMessageElement(message: HTMLElement) {
  const messages = getDoubaoMessageElements();
  const messageIndex = messages.indexOf(message);

  if (messageIndex < 0) {
    return null;
  }

  return messages[messageIndex + 1] ?? null;
}

/** 从追问控件向上或按位置查找对应的助手消息容器。 */
function findAssistantMessageForFollowUpControl(control: HTMLElement) {
  const closestMessage = control.closest<HTMLElement>("[data-message-id]");

  if (closestMessage && !isDoubaoUserMessageElement(closestMessage)) {
    return closestMessage;
  }

  const structuralMessage = findAssistantMessageByLocalStructure(control);

  if (structuralMessage) {
    debug("matched assistant message by local DOM structure", {
      assistantSourceMessageId: structuralMessage.dataset.messageId ?? null
    });
    return structuralMessage;
  }

  return findNearestAssistantMessageByPosition(control);
}

/**
 * 工具栏经常与回答消息互为兄弟节点。逐层检查控件之前的兄弟分支，
 * 以及只包含少量消息的局部祖先，避免退化为从整个对话中猜测。
 */
function findAssistantMessageByLocalStructure(control: HTMLElement) {
  let branch: HTMLElement | null = control;

  for (let depth = 0; branch && depth < 8; depth += 1) {
    let sibling = branch.previousElementSibling;

    while (sibling) {
      const assistantMessage = findLastAssistantMessage(sibling);

      if (assistantMessage) {
        return assistantMessage;
      }

      sibling = sibling.previousElementSibling;
    }

    const parentElement: HTMLElement | null = branch.parentElement;

    if (!parentElement) {
      break;
    }

    const localMessages = getDoubaoMessageElements(parentElement);

    if (localMessages.length > 0 && localMessages.length <= 2) {
      const precedingAssistant = [...localMessages]
        .filter((message) => !isDoubaoUserMessageElement(message))
        .filter((message) =>
          Boolean(
            message.compareDocumentPosition(control) &
              Node.DOCUMENT_POSITION_FOLLOWING
          )
        )
        .at(-1);

      if (precedingAssistant) {
        return precedingAssistant;
      }
    }

    branch = parentElement;
  }

  return null;
}

/** 返回一个 DOM 分支中最后出现的 assistant 消息。 */
function findLastAssistantMessage(root: Element) {
  const directMessage = root.matches("[data-message-id]")
    ? root as HTMLElement
    : null;

  if (directMessage && !isDoubaoUserMessageElement(directMessage)) {
    return directMessage;
  }

  return getDoubaoMessageElements(root)
    .filter((message) => !isDoubaoUserMessageElement(message))
    .at(-1) ?? null;
}

/** 在按钮附近按视觉位置查找最近的助手消息。 */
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
    return null;
  }

  return nearest.message;
}

/** 判断助手消息内是否出现重新生成按钮。 */
function hasRegenerateButton(element: HTMLElement) {
  return getButtonAccessibleTexts(element).some((text) =>
    text.includes("重新生成")
  );
}

/** 判断助手消息内是否出现追问按钮。 */
function hasFollowUpButton(element: HTMLElement) {
  return getButtonAccessibleTexts(element).some((text) => text === "追问");
}

/** 判断助手消息内是否出现一组稳定的操作按钮。 */
function hasActionButtonCluster(element: HTMLElement) {
  return getActionLikeButtons(element).length >= 3;
}

/** 判断助手消息附近是否出现稳定操作按钮，用于兼容按钮不在消息容器内的布局。 */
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

    return isNearBelowMessage;
  });
}

/** 收集看起来像消息操作区按钮的按钮元素，并排除插件自己的侧边栏按钮。 */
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

/** 获取指定元素内所有按钮的可访问文本。 */
function getButtonAccessibleTexts(element: HTMLElement) {
  return Array.from(element.querySelectorAll<HTMLButtonElement>("button")).map(
    getButtonAccessibleText
  );
}

/** 合并按钮的 aria-label、title 和文本内容，得到稳定的可访问文本。 */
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

/** 根据平台会话、平台消息 id 或文本指纹生成目录节点 id。 */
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

/** 判断当前会话 id 是否仍是豆包生成正式 id 前的本地临时 id。 */
function isProvisionalConversationId(conversationId: string) {
  return conversationId === "local_id" || conversationId.startsWith("local_");
}

/** 等待指定毫秒数，用于给页面异步渲染和虚拟列表留出稳定时间。 */
function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/** 把元素的关键调试信息转换为可跨扩展消息传输的普通对象。 */
function describeElement(element: HTMLElement) {
  const rect = element.getBoundingClientRect();

  return {
    tagName: element.tagName,
    className: element.className,
    text: element.textContent?.trim() ?? "",
    rect: {
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      left: rect.left,
      width: rect.width,
      height: rect.height
    }
  };
}

/** 把豆包采集状态转发到扩展后台调试台。 */
function debug(message: string, data?: unknown) {
  sendExtensionLog("Doubao", message, data);
}
