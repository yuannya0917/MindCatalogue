import { createSidebar } from "../src/ui/sidebar";

export default defineContentScript({
  matches: [
    "https://www.doubao.com/*",
    "https://chatgpt.com/*",
    "https://chat.openai.com/*"
  ],
  /** 启动内容脚本，并把目录侧边栏挂载到当前页面。 */
  main() {
    console.log("[AI Catalogue] content script boot", {
      href: window.location.href
    });
    createSidebar();
  }
});
