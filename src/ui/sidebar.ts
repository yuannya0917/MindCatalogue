import { buildDirectoryTree, type DirectoryTreeNode } from "../core/tree";
import type { TreeNode } from "../core/types";
import { isDoubaoPage, scrollDoubaoToNode } from "../adapters/doubao";
import { startDoubaoCatalogue } from "../adapters/doubao-catalogue";
import { sendExtensionLog } from "../core/extension-log";
import sidebarStyles from "./sidebar.css?raw";
import sidebarTemplate from "./sidebar.html?raw";

const SIDEBAR_HOST_ID = "ai-catalogue-sidebar-host";

/** 创建目录侧边栏的 Shadow DOM，并订阅平台目录数据变化。 */
export function createSidebar() {
  if (document.getElementById(SIDEBAR_HOST_ID)) {
    return;
  }

  const host = document.createElement("div");
  host.id = SIDEBAR_HOST_ID;
  document.documentElement.append(host);

  const shadow = host.attachShadow({ mode: "open" });
  shadow.append(createStyle(), createShell());
  renderTree(shadow, []);

  startDoubaoCatalogue({
    /** 收到目录节点变化后刷新侧边栏树。 */
    onNodesChange(nodes) {
      renderTree(shadow, nodes);
    }
  });
}

/** 从 HTML 模板创建侧边栏的 DOM 结构。 */
function createShell() {
  const template = document.createElement("template");
  template.innerHTML = sidebarTemplate.trim();
  return template.content.cloneNode(true);
}

/** 创建隔离在 Shadow DOM 内的样式标签。 */
function createStyle() {
  const style = document.createElement("style");
  style.textContent = sidebarStyles;
  return style;
}

/** 根据目录节点数据重新渲染整棵侧边栏树。 */
function renderTree(root: ShadowRoot, nodes: TreeNode[]) {
  const treeContainer = root.querySelector(".tree");

  if (!(treeContainer instanceof HTMLElement)) {
    return;
  }

  if (nodes.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty";
    empty.textContent = "暂无追问";
    treeContainer.replaceChildren(empty);
    return;
  }

  const { roots } = buildDirectoryTree(nodes);
  treeContainer.replaceChildren(...roots.map((node) => renderTreeNode(node)));
}

/** 渲染单个目录节点及其未折叠的子节点。 */
function renderTreeNode(node: DirectoryTreeNode) {
  const item = document.createElement("section");
  item.className = "tree-node";
  item.dataset.depth = String(node.depth);
  item.style.setProperty("--tree-indent", `${node.depth * 16}px`);

  const button = document.createElement("button");
  button.className = "tree-node-button";
  button.type = "button";
  button.dataset.nodeId = node.id;
  button.title = node.text;

  const marker = document.createElement("span");
  marker.className = "tree-node-marker";
  marker.textContent = node.children.length > 0 ? "▾" : "";

  const text = document.createElement("span");
  text.className = "tree-node-text";
  text.textContent = node.text;

  button.append(marker, text);
  button.addEventListener("click", () => {
    markActiveNode(button);
    void scrollToSourceMessage(node);
  });

  item.append(button);

  if (!node.collapsed && node.children.length > 0) {
    const children = document.createElement("div");
    children.className = "tree-node-children";
    children.append(...node.children.map((child) => renderTreeNode(child)));
    item.append(children);
  }

  return item;
}

/** 根据节点信息跳回原始对话消息，目前只在豆包页面生效。 */
async function scrollToSourceMessage(node: DirectoryTreeNode) {
  if (!isDoubaoPage()) {
    return;
  }

  const didScroll = await scrollDoubaoToNode(node);

  if (!didScroll) {
    sendExtensionLog("Sidebar", "未能定位豆包消息", node, "warn");
  }
}

/** 更新侧边栏中当前被点击的目录节点高亮状态。 */
function markActiveNode(button: HTMLButtonElement) {
  const root = button.getRootNode();

  if (!(root instanceof ShadowRoot)) {
    return;
  }

  root.querySelectorAll(".tree-node-button.is-active").forEach((activeButton) => {
    activeButton.classList.remove("is-active");
  });
  button.classList.add("is-active");
}
