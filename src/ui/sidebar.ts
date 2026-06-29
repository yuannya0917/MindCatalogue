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
