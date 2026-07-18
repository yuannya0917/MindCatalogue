import { createSidebar } from "../src/ui/sidebar";
import { sendExtensionLog } from "../src/core/extension-log";

export default defineContentScript({
  matches: [
    "https://www.doubao.com/*",
    "https://chatgpt.com/*",
    "https://chat.openai.com/*"
  ],
  /** 启动内容脚本，并把目录侧边栏挂载到当前页面。 */
  main() {
    sendExtensionLog("Content", "content script boot", {
      href: window.location.href
    });
    createSidebar();
  }
});
