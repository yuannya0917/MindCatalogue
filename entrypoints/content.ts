import { createSidebar } from "../src/ui/sidebar";

export default defineContentScript({
  matches: [
    "https://www.doubao.com/*",
    "https://chatgpt.com/*",
    "https://chat.openai.com/*"
  ],
  main() {
    console.log("[AI Catalogue] content script boot", {
      href: window.location.href
    });
    createSidebar();
  }
});
