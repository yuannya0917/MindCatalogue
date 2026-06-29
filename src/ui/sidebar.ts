import { buildDirectoryTree, type DirectoryTreeNode } from "../core/tree";
import { demoNodes } from "../mock/demo-nodes";
import sidebarStyles from "./sidebar.css?raw";
import sidebarTemplate from "./sidebar.html?raw";

const SIDEBAR_HOST_ID = "ai-catalogue-sidebar-host";

export function createSidebar() {
  if (document.getElementById(SIDEBAR_HOST_ID)) {
    return;
  }

  const host = document.createElement("div");
  host.id = SIDEBAR_HOST_ID;
  document.documentElement.append(host);

  const shadow = host.attachShadow({ mode: "open" });
  shadow.append(createStyle(), createShell());
  renderDemoTree(shadow);
}

function createShell() {
  const template = document.createElement("template");
  template.innerHTML = sidebarTemplate.trim();
  return template.content.cloneNode(true);
}

function createStyle() {
  const style = document.createElement("style");
  style.textContent = sidebarStyles;
  return style;
}

function renderDemoTree(root: ShadowRoot) {
  const treeContainer = root.querySelector(".tree");

  if (!(treeContainer instanceof HTMLElement)) {
    return;
  }

  const { roots } = buildDirectoryTree(demoNodes);
  treeContainer.replaceChildren(...roots.map((node) => renderTreeNode(node)));
}

function renderTreeNode(node: DirectoryTreeNode) {
  const item = document.createElement("section");
  item.className = "tree-node";
  item.style.setProperty("--depth", String(node.depth));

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
