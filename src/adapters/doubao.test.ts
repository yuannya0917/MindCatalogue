import { describe, expect, it } from "vitest";
import {
  extractDoubaoUserMessageText,
  getDoubaoConversationId,
  getDoubaoUserMessageElements,
  isDoubaoPage
} from "./doubao";

describe("isDoubaoPage", () => {
  it("matches doubao chat pages", () => {
    expect(isDoubaoPage(createLocation("https://www.doubao.com/chat/123"))).toBe(
      true
    );
  });

  it("does not match non-chat pages", () => {
    expect(isDoubaoPage(createLocation("https://www.doubao.com/settings"))).toBe(
      false
    );
  });
});

describe("getDoubaoConversationId", () => {
  it("extracts conversation id from chat url", () => {
    expect(
      getDoubaoConversationId(
        createLocation("https://www.doubao.com/chat/38432261102772738?channel=test")
      )
    ).toBe("38432261102772738");
  });
});

describe("getDoubaoUserMessageElements", () => {
  it("keeps user messages and excludes assistant messages", () => {
    const userMessage = createMessageElement({
      messageId: "user-1",
      isUser: true,
      text: "用户问题"
    });
    const assistantMessage = createMessageElement({
      messageId: "assistant-1",
      isUser: false,
      text: "助手回答"
    });
    const root = {
      querySelectorAll: () => [userMessage, assistantMessage]
    } as unknown as ParentNode;

    const messages = getDoubaoUserMessageElements(root);

    expect(messages).toHaveLength(1);
    expect(messages[0]?.dataset.messageId).toBe("user-1");
  });
});

describe("extractDoubaoUserMessageText", () => {
  it("extracts text from the user message bubble", () => {
    const element = createMessageElement({
      messageId: "user-1",
      isUser: true,
      text: "真正的问题"
    });

    expect(extractDoubaoUserMessageText(element)).toBe("真正的问题");
  });
});

/** 创建模拟豆包消息 DOM 的轻量测试替身。 */
function createMessageElement({
  messageId,
  isUser,
  text
}: {
  messageId: string;
  isUser: boolean;
  text: string;
}) {
  return {
    dataset: { messageId },
    innerText: text,
    classList: {
      contains: (className: string) => isUser && className === "justify-end"
    },
    querySelector: (selector: string) => {
      if (isUser && selector === ".bg-g-send-msg-bubble-bg") {
        return { innerText: text };
      }

      return null;
    }
  } as unknown as HTMLElement;
}

/** 创建可传给适配器 URL 解析函数的 Location 测试替身。 */
function createLocation(url: string) {
  return new URL(url) as unknown as Location;
}
