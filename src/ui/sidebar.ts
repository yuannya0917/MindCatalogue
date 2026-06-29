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
  const aside = document.createElement("aside");
  aside.className = "ai-catalogue";

  const title = document.createElement("h2");
  title.textContent = "追问目录";

  const empty = document.createElement("p");
  empty.className = "empty";
  empty.textContent = "等待识别当前对话中的问题";

  aside.append(title, empty);
  return aside;
}

function createStyle() {
  const style = document.createElement("style");
  style.textContent = `
    :host {
      position: fixed;
      top: 96px;
      right: 16px;
      z-index: 2147483647;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    .ai-catalogue {
      width: 280px;
      max-height: calc(100vh - 128px);
      box-sizing: border-box;
      overflow: auto;
      border: 1px solid rgba(15, 23, 42, 0.12);
      border-radius: 8px;
      background: rgba(255, 255, 255, 0.96);
      box-shadow: 0 16px 40px rgba(15, 23, 42, 0.16);
      color: #111827;
      padding: 14px;
    }

    h2 {
      margin: 0 0 12px;
      font-size: 15px;
      font-weight: 650;
      line-height: 1.3;
    }

    .empty {
      margin: 0;
      color: #6b7280;
      font-size: 13px;
      line-height: 1.5;
    }
  `;
  return style;
}
