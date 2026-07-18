import { isExtensionLogMessage } from "../src/core/extension-log";

export default defineBackground(() => {
  browser.runtime.onMessage.addListener((message, sender) => {
    if (!isExtensionLogMessage(message)) {
      return;
    }

    const prefix = `[AI Catalogue][${message.scope}]`;
    const source = sender.tab?.url ?? sender.url;
    const details = message.data === undefined
      ? { source }
      : { source, data: message.data };

    if (message.level === "error") {
      console.error(prefix, message.message, details);
    } else if (message.level === "warn") {
      console.warn(prefix, message.message, details);
    } else {
      console.log(prefix, message.message, details);
    }
  });
});
