import { defineConfig } from "wxt";

export default defineConfig({
  manifest: {
    name: "AI Catalogue",
    description: "Turn AI follow-up conversations into a navigable question tree.",
    permissions: ["storage"],
    host_permissions: [
      "https://www.doubao.com/*",
      "https://chatgpt.com/*",
      "https://chat.openai.com/*"
    ]
  }
});
