var content = (function() {
	//#region node_modules/wxt/dist/utils/define-content-script.mjs
	function defineContentScript(definition) {
		return definition;
	}
	//#endregion
	//#region src/core/tree.ts
	function buildDirectoryTree(nodes) {
		const sortedNodes = [...nodes].sort(compareTreeNodes);
		const nodeById = /* @__PURE__ */ new Map();
		const childrenByParentId = /* @__PURE__ */ new Map();
		const orphanIds = [];
		const cycleIds = [];
		for (const node of sortedNodes) nodeById.set(node.id, {
			...node,
			children: [],
			depth: 0
		});
		for (const node of nodeById.values()) {
			let parentId = node.parentId;
			if (parentId && !nodeById.has(parentId)) {
				orphanIds.push(node.id);
				parentId = null;
			}
			if (parentId && createsCycle(node.id, parentId, nodeById)) {
				cycleIds.push(node.id);
				parentId = null;
			}
			const siblings = childrenByParentId.get(parentId) ?? [];
			siblings.push(node);
			childrenByParentId.set(parentId, siblings);
		}
		attachChildren(null, 0, childrenByParentId);
		return {
			roots: childrenByParentId.get(null) ?? [],
			orphanIds,
			cycleIds
		};
	}
	function attachChildren(parentId, depth, childrenByParentId) {
		const children = childrenByParentId.get(parentId) ?? [];
		for (const child of children) {
			child.depth = depth;
			child.children = childrenByParentId.get(child.id) ?? [];
			attachChildren(child.id, depth + 1, childrenByParentId);
		}
	}
	function createsCycle(nodeId, parentId, nodeById) {
		let currentParentId = parentId;
		const visited = /* @__PURE__ */ new Set();
		while (currentParentId) {
			if (currentParentId === nodeId) return true;
			if (visited.has(currentParentId)) return true;
			visited.add(currentParentId);
			currentParentId = nodeById.get(currentParentId)?.parentId ?? null;
		}
		return false;
	}
	function compareTreeNodes(left, right) {
		if (left.order !== right.order) return left.order - right.order;
		return left.createdAt - right.createdAt;
	}
	//#endregion
	//#region src/mock/demo-nodes.ts
	var now = Date.now();
	var demoNodes = [
		createDemoNode({
			id: "demo-1",
			text: "机器学习是什么？",
			parentId: null,
			order: 1
		}),
		createDemoNode({
			id: "demo-1-1",
			text: "监督学习和无监督学习有什么区别？",
			parentId: "demo-1",
			order: 2,
			relationSource: "rule"
		}),
		createDemoNode({
			id: "demo-1-1-1",
			text: "能不能用生活里的例子解释？",
			parentId: "demo-1-1",
			order: 3,
			relationSource: "rule"
		}),
		createDemoNode({
			id: "demo-1-2",
			text: "梯度下降怎么理解？",
			parentId: "demo-1",
			order: 4,
			relationSource: "adapter"
		}),
		createDemoNode({
			id: "demo-2",
			text: "帮我梳理这篇论文的研究问题",
			parentId: null,
			order: 5
		}),
		createDemoNode({
			id: "demo-2-1",
			text: "方法部分具体创新在哪里？",
			parentId: "demo-2",
			order: 6,
			relationSource: "adapter"
		}),
		createDemoNode({
			id: "demo-2-2",
			text: "实验设计有没有明显缺陷？",
			parentId: "demo-2",
			order: 7,
			relationSource: "rule"
		})
	];
	function createDemoNode(node) {
		return {
			id: node.id,
			platform: "doubao",
			conversationId: "demo-conversation",
			text: node.text,
			parentId: node.parentId,
			order: node.order,
			anchorId: `anchor-${node.id}`,
			relationSource: node.relationSource ?? "adapter",
			isManual: node.isManual ?? false,
			collapsed: node.collapsed ?? false,
			createdAt: now + node.order,
			updatedAt: now + node.order,
			sourceMessageId: node.sourceMessageId ?? node.id,
			sourceIdType: node.sourceIdType ?? "data-msg-id"
		};
	}
	//#endregion
	//#region src/ui/sidebar.css?raw
	var sidebar_default$1 = ":host {\n  position: fixed;\n  top: 96px;\n  right: 16px;\n  z-index: 2147483647;\n  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif;\n}\n\n.ai-catalogue {\n  width: 280px;\n  max-height: calc(100vh - 128px);\n  box-sizing: border-box;\n  overflow: auto;\n  border: 1px solid rgba(15, 23, 42, 0.12);\n  border-radius: 8px;\n  background: rgba(255, 255, 255, 0.96);\n  box-shadow: 0 16px 40px rgba(15, 23, 42, 0.16);\n  color: #111827;\n}\n\n.sidebar-header {\n  padding: 14px 14px 10px;\n  border-bottom: 1px solid rgba(15, 23, 42, 0.08);\n}\n\nh2 {\n  margin: 0;\n  font-size: 15px;\n  font-weight: 650;\n  line-height: 1.3;\n}\n\n.sidebar-content {\n  padding: 10px 8px 12px;\n}\n\n.empty {\n  margin: 0;\n  color: #6b7280;\n  font-size: 13px;\n  line-height: 1.5;\n}\n\n.tree {\n  display: flex;\n  flex-direction: column;\n  gap: 2px;\n}\n\n.tree-node {\n  display: block;\n}\n\n.tree-node-button {\n  display: grid;\n  grid-template-columns: 16px minmax(0, 1fr);\n  align-items: start;\n  width: 100%;\n  min-height: 30px;\n  box-sizing: border-box;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: #111827;\n  cursor: pointer;\n  font: inherit;\n  padding: 6px 8px 6px calc(8px + var(--depth) * 14px);\n  text-align: left;\n}\n\n.tree-node-button:hover {\n  background: rgba(17, 24, 39, 0.06);\n}\n\n.tree-node-button.is-active {\n  background: rgba(37, 99, 235, 0.1);\n  color: #1d4ed8;\n}\n\n.tree-node-marker {\n  color: #6b7280;\n  font-size: 11px;\n  line-height: 18px;\n}\n\n.tree-node-text {\n  min-width: 0;\n  overflow: hidden;\n  color: inherit;\n  font-size: 13px;\n  line-height: 18px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.tree-node-children {\n  display: contents;\n}\n";
	//#endregion
	//#region src/ui/sidebar.html?raw
	var sidebar_default = "<aside class=\"ai-catalogue\" aria-label=\"AI follow-up catalogue\">\n  <header class=\"sidebar-header\">\n    <h2>追问目录</h2>\n  </header>\n  <main class=\"sidebar-content\">\n    <nav class=\"tree\" aria-label=\"Question tree\"></nav>\n  </main>\n</aside>\n";
	//#endregion
	//#region src/ui/sidebar.ts
	var SIDEBAR_HOST_ID = "ai-catalogue-sidebar-host";
	function createSidebar() {
		if (document.getElementById(SIDEBAR_HOST_ID)) return;
		const host = document.createElement("div");
		host.id = SIDEBAR_HOST_ID;
		document.documentElement.append(host);
		const shadow = host.attachShadow({ mode: "open" });
		shadow.append(createStyle(), createShell());
		renderDemoTree(shadow);
	}
	function createShell() {
		const template = document.createElement("template");
		template.innerHTML = sidebar_default.trim();
		return template.content.cloneNode(true);
	}
	function createStyle() {
		const style = document.createElement("style");
		style.textContent = sidebar_default$1;
		return style;
	}
	function renderDemoTree(root) {
		const treeContainer = root.querySelector(".tree");
		if (!(treeContainer instanceof HTMLElement)) return;
		const { roots } = buildDirectoryTree(demoNodes);
		treeContainer.replaceChildren(...roots.map((node) => renderTreeNode(node)));
	}
	function renderTreeNode(node) {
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
	function markActiveNode(button) {
		const root = button.getRootNode();
		if (!(root instanceof ShadowRoot)) return;
		root.querySelectorAll(".tree-node-button.is-active").forEach((activeButton) => {
			activeButton.classList.remove("is-active");
		});
		button.classList.add("is-active");
	}
	//#endregion
	//#region entrypoints/content.ts
	var content_default = defineContentScript({
		matches: [
			"https://www.doubao.com/*",
			"https://chatgpt.com/*",
			"https://chat.openai.com/*"
		],
		main() {
			createSidebar();
		}
	});
	//#endregion
	//#region node_modules/wxt/dist/utils/internal/logger.mjs
	function print$1(method, ...args) {
		if (typeof args[0] === "string") method(`[wxt] ${args.shift()}`, ...args);
		else method("[wxt]", ...args);
	}
	/** Wrapper around `console` with a "[wxt]" prefix */
	var logger$1 = {
		debug: (...args) => print$1(console.debug, ...args),
		log: (...args) => print$1(console.log, ...args),
		warn: (...args) => print$1(console.warn, ...args),
		error: (...args) => print$1(console.error, ...args)
	};
	//#endregion
	//#region node_modules/wxt/dist/browser.mjs
	/**
	* Contains the `browser` export which you should use to access the extension
	* APIs in your project:
	*
	* ```ts
	* import { browser } from 'wxt/browser';
	*
	* browser.runtime.onInstalled.addListener(() => {
	*   // ...
	* });
	* ```
	*
	* @module wxt/browser
	*/
	var browser = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;
	//#endregion
	//#region node_modules/wxt/dist/utils/internal/custom-events.mjs
	var WxtLocationChangeEvent = class WxtLocationChangeEvent extends Event {
		static EVENT_NAME = getUniqueEventName("wxt:locationchange");
		constructor(newUrl, oldUrl) {
			super(WxtLocationChangeEvent.EVENT_NAME, {});
			this.newUrl = newUrl;
			this.oldUrl = oldUrl;
		}
	};
	/**
	* Returns an event name unique to the extension and content script that's
	* running.
	*/
	function getUniqueEventName(eventName) {
		return `${browser?.runtime?.id}:content:${eventName}`;
	}
	//#endregion
	//#region node_modules/wxt/dist/utils/internal/location-watcher.mjs
	var supportsNavigationApi = typeof globalThis.navigation?.addEventListener === "function";
	/**
	* Create a util that watches for URL changes, dispatching the custom event when
	* detected. Stops watching when content script is invalidated. Uses Navigation
	* API when available, otherwise falls back to polling.
	*/
	function createLocationWatcher(ctx) {
		let lastUrl;
		let watching = false;
		return { run() {
			if (watching) return;
			watching = true;
			lastUrl = new URL(location.href);
			if (supportsNavigationApi) globalThis.navigation.addEventListener("navigate", (event) => {
				const newUrl = new URL(event.destination.url);
				if (newUrl.href === lastUrl.href) return;
				window.dispatchEvent(new WxtLocationChangeEvent(newUrl, lastUrl));
				lastUrl = newUrl;
			}, { signal: ctx.signal });
			else ctx.setInterval(() => {
				const newUrl = new URL(location.href);
				if (newUrl.href !== lastUrl.href) {
					window.dispatchEvent(new WxtLocationChangeEvent(newUrl, lastUrl));
					lastUrl = newUrl;
				}
			}, 1e3);
		} };
	}
	//#endregion
	//#region node_modules/wxt/dist/utils/content-script-context.mjs
	/**
	* Implements
	* [`AbortController`](https://developer.mozilla.org/en-US/docs/Web/API/AbortController).
	* Used to detect and stop content script code when the script is invalidated.
	*
	* It also provides several utilities like `ctx.setTimeout` and
	* `ctx.setInterval` that should be used in content scripts instead of
	* `window.setTimeout` or `window.setInterval`.
	*
	* To create context for testing, you can use the class's constructor:
	*
	* ```ts
	* import { ContentScriptContext } from 'wxt/utils/content-scripts-context';
	*
	* test('storage listener should be removed when context is invalidated', () => {
	*   const ctx = new ContentScriptContext('test');
	*   const item = storage.defineItem('local:count', { defaultValue: 0 });
	*   const watcher = vi.fn();
	*
	*   const unwatch = item.watch(watcher);
	*   ctx.onInvalidated(unwatch); // Listen for invalidate here
	*
	*   await item.setValue(1);
	*   expect(watcher).toBeCalledTimes(1);
	*   expect(watcher).toBeCalledWith(1, 0);
	*
	*   ctx.notifyInvalidated(); // Use this function to invalidate the context
	*   await item.setValue(2);
	*   expect(watcher).toBeCalledTimes(1);
	* });
	* ```
	*/
	var ContentScriptContext = class ContentScriptContext {
		static SCRIPT_STARTED_MESSAGE_TYPE = getUniqueEventName("wxt:content-script-started");
		id;
		abortController;
		locationWatcher = createLocationWatcher(this);
		constructor(contentScriptName, options) {
			this.contentScriptName = contentScriptName;
			this.options = options;
			this.id = Math.random().toString(36).slice(2);
			this.abortController = new AbortController();
			this.stopOldScripts();
			this.listenForNewerScripts();
		}
		get signal() {
			return this.abortController.signal;
		}
		abort(reason) {
			return this.abortController.abort(reason);
		}
		get isInvalid() {
			if (browser.runtime?.id == null) this.notifyInvalidated();
			return this.signal.aborted;
		}
		get isValid() {
			return !this.isInvalid;
		}
		/**
		* Add a listener that is called when the content script's context is
		* invalidated.
		*
		* @example
		*   browser.runtime.onMessage.addListener(cb);
		*   const removeInvalidatedListener = ctx.onInvalidated(() => {
		*     browser.runtime.onMessage.removeListener(cb);
		*   });
		*   // ...
		*   removeInvalidatedListener();
		*
		* @returns A function to remove the listener.
		*/
		onInvalidated(cb) {
			this.signal.addEventListener("abort", cb);
			return () => this.signal.removeEventListener("abort", cb);
		}
		/**
		* Return a promise that never resolves. Useful if you have an async function
		* that shouldn't run after the context is expired.
		*
		* @example
		*   const getValueFromStorage = async () => {
		*     if (ctx.isInvalid) return ctx.block();
		*
		*     // ...
		*   };
		*/
		block() {
			return new Promise(() => {});
		}
		/**
		* Wrapper around `window.setInterval` that automatically clears the interval
		* when invalidated.
		*
		* Intervals can be cleared by calling the normal `clearInterval` function.
		*/
		setInterval(handler, timeout) {
			const id = setInterval(() => {
				if (this.isValid) handler();
			}, timeout);
			this.onInvalidated(() => clearInterval(id));
			return id;
		}
		/**
		* Wrapper around `window.setTimeout` that automatically clears the interval
		* when invalidated.
		*
		* Timeouts can be cleared by calling the normal `setTimeout` function.
		*/
		setTimeout(handler, timeout) {
			const id = setTimeout(() => {
				if (this.isValid) handler();
			}, timeout);
			this.onInvalidated(() => clearTimeout(id));
			return id;
		}
		/**
		* Wrapper around `window.requestAnimationFrame` that automatically cancels
		* the request when invalidated.
		*
		* Callbacks can be canceled by calling the normal `cancelAnimationFrame`
		* function.
		*/
		requestAnimationFrame(callback) {
			const id = requestAnimationFrame((...args) => {
				if (this.isValid) callback(...args);
			});
			this.onInvalidated(() => cancelAnimationFrame(id));
			return id;
		}
		/**
		* Wrapper around `window.requestIdleCallback` that automatically cancels the
		* request when invalidated.
		*
		* Callbacks can be canceled by calling the normal `cancelIdleCallback`
		* function.
		*/
		requestIdleCallback(callback, options) {
			const id = requestIdleCallback((...args) => {
				if (!this.signal.aborted) callback(...args);
			}, options);
			this.onInvalidated(() => cancelIdleCallback(id));
			return id;
		}
		addEventListener(target, type, handler, options) {
			if (type === "wxt:locationchange") {
				if (this.isValid) this.locationWatcher.run();
			}
			target.addEventListener?.(type.startsWith("wxt:") ? getUniqueEventName(type) : type, handler, {
				...options,
				signal: this.signal
			});
		}
		/**
		* @internal
		* Abort the abort controller and execute all `onInvalidated` listeners.
		*/
		notifyInvalidated() {
			this.abort("Content script context invalidated");
			logger$1.debug(`Content script "${this.contentScriptName}" context invalidated`);
		}
		stopOldScripts() {
			document.dispatchEvent(new CustomEvent(ContentScriptContext.SCRIPT_STARTED_MESSAGE_TYPE, { detail: {
				contentScriptName: this.contentScriptName,
				messageId: this.id
			} }));
			if (!this.options?.noScriptStartedPostMessage) window.postMessage({
				type: ContentScriptContext.SCRIPT_STARTED_MESSAGE_TYPE,
				contentScriptName: this.contentScriptName,
				messageId: this.id
			}, "*");
		}
		verifyScriptStartedEvent(event) {
			const isSameContentScript = event.detail?.contentScriptName === this.contentScriptName;
			const isFromSelf = event.detail?.messageId === this.id;
			return isSameContentScript && !isFromSelf;
		}
		listenForNewerScripts() {
			const cb = (event) => {
				if (!(event instanceof CustomEvent) || !this.verifyScriptStartedEvent(event)) return;
				this.notifyInvalidated();
			};
			document.addEventListener(ContentScriptContext.SCRIPT_STARTED_MESSAGE_TYPE, cb);
			this.onInvalidated(() => document.removeEventListener(ContentScriptContext.SCRIPT_STARTED_MESSAGE_TYPE, cb));
		}
	};
	//#endregion
	//#region \0virtual:wxt-content-script-isolated-world-entrypoint?E:/AIcatalogue/entrypoints/content.ts
	function print(method, ...args) {
		if (typeof args[0] === "string") method(`[wxt] ${args.shift()}`, ...args);
		else method("[wxt]", ...args);
	}
	/** Wrapper around `console` with a "[wxt]" prefix */
	var logger = {
		debug: (...args) => print(console.debug, ...args),
		log: (...args) => print(console.log, ...args),
		warn: (...args) => print(console.warn, ...args),
		error: (...args) => print(console.error, ...args)
	};
	//#endregion
	return (async () => {
		try {
			const { main, ...options } = content_default;
			return await main(new ContentScriptContext("content", options));
		} catch (err) {
			logger.error(`The content script "content" crashed on startup!`, err);
			throw err;
		}
	})();
})();

content;
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiY29udGVudC5qcyIsIm5hbWVzIjpbInByaW50IiwibG9nZ2VyIiwiYnJvd3NlciJdLCJzb3VyY2VzIjpbIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9kZWZpbmUtY29udGVudC1zY3JpcHQubWpzIiwiLi4vLi4vLi4vc3JjL2NvcmUvdHJlZS50cyIsIi4uLy4uLy4uL3NyYy9tb2NrL2RlbW8tbm9kZXMudHMiLCIuLi8uLi8uLi9zcmMvdWkvc2lkZWJhci50cyIsIi4uLy4uLy4uL2VudHJ5cG9pbnRzL2NvbnRlbnQudHMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvaW50ZXJuYWwvbG9nZ2VyLm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy9Ad3h0LWRldi9icm93c2VyL3NyYy9pbmRleC5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvYnJvd3Nlci5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvaW50ZXJuYWwvY3VzdG9tLWV2ZW50cy5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvaW50ZXJuYWwvbG9jYXRpb24td2F0Y2hlci5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvY29udGVudC1zY3JpcHQtY29udGV4dC5tanMiXSwic291cmNlc0NvbnRlbnQiOlsiLy8jcmVnaW9uIHNyYy91dGlscy9kZWZpbmUtY29udGVudC1zY3JpcHQudHNcbmZ1bmN0aW9uIGRlZmluZUNvbnRlbnRTY3JpcHQoZGVmaW5pdGlvbikge1xuXHRyZXR1cm4gZGVmaW5pdGlvbjtcbn1cbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgZGVmaW5lQ29udGVudFNjcmlwdCB9O1xuIiwiaW1wb3J0IHR5cGUgeyBUcmVlTm9kZSB9IGZyb20gXCIuL3R5cGVzXCI7XG5cbmV4cG9ydCBpbnRlcmZhY2UgRGlyZWN0b3J5VHJlZU5vZGUgZXh0ZW5kcyBUcmVlTm9kZSB7XG4gIGNoaWxkcmVuOiBEaXJlY3RvcnlUcmVlTm9kZVtdO1xuICBkZXB0aDogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEJ1aWxkRGlyZWN0b3J5VHJlZVJlc3VsdCB7XG4gIHJvb3RzOiBEaXJlY3RvcnlUcmVlTm9kZVtdO1xuICBvcnBoYW5JZHM6IHN0cmluZ1tdO1xuICBjeWNsZUlkczogc3RyaW5nW107XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBidWlsZERpcmVjdG9yeVRyZWUobm9kZXM6IFRyZWVOb2RlW10pOiBCdWlsZERpcmVjdG9yeVRyZWVSZXN1bHQge1xuICBjb25zdCBzb3J0ZWROb2RlcyA9IFsuLi5ub2Rlc10uc29ydChjb21wYXJlVHJlZU5vZGVzKTtcbiAgY29uc3Qgbm9kZUJ5SWQgPSBuZXcgTWFwPHN0cmluZywgRGlyZWN0b3J5VHJlZU5vZGU+KCk7XG4gIGNvbnN0IGNoaWxkcmVuQnlQYXJlbnRJZCA9IG5ldyBNYXA8c3RyaW5nIHwgbnVsbCwgRGlyZWN0b3J5VHJlZU5vZGVbXT4oKTtcbiAgY29uc3Qgb3JwaGFuSWRzOiBzdHJpbmdbXSA9IFtdO1xuICBjb25zdCBjeWNsZUlkczogc3RyaW5nW10gPSBbXTtcblxuICBmb3IgKGNvbnN0IG5vZGUgb2Ygc29ydGVkTm9kZXMpIHtcbiAgICBub2RlQnlJZC5zZXQobm9kZS5pZCwge1xuICAgICAgLi4ubm9kZSxcbiAgICAgIGNoaWxkcmVuOiBbXSxcbiAgICAgIGRlcHRoOiAwXG4gICAgfSk7XG4gIH1cblxuICBmb3IgKGNvbnN0IG5vZGUgb2Ygbm9kZUJ5SWQudmFsdWVzKCkpIHtcbiAgICBsZXQgcGFyZW50SWQgPSBub2RlLnBhcmVudElkO1xuXG4gICAgaWYgKHBhcmVudElkICYmICFub2RlQnlJZC5oYXMocGFyZW50SWQpKSB7XG4gICAgICBvcnBoYW5JZHMucHVzaChub2RlLmlkKTtcbiAgICAgIHBhcmVudElkID0gbnVsbDtcbiAgICB9XG5cbiAgICBpZiAocGFyZW50SWQgJiYgY3JlYXRlc0N5Y2xlKG5vZGUuaWQsIHBhcmVudElkLCBub2RlQnlJZCkpIHtcbiAgICAgIGN5Y2xlSWRzLnB1c2gobm9kZS5pZCk7XG4gICAgICBwYXJlbnRJZCA9IG51bGw7XG4gICAgfVxuXG4gICAgY29uc3Qgc2libGluZ3MgPSBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KHBhcmVudElkKSA/PyBbXTtcbiAgICBzaWJsaW5ncy5wdXNoKG5vZGUpO1xuICAgIGNoaWxkcmVuQnlQYXJlbnRJZC5zZXQocGFyZW50SWQsIHNpYmxpbmdzKTtcbiAgfVxuXG4gIGF0dGFjaENoaWxkcmVuKG51bGwsIDAsIGNoaWxkcmVuQnlQYXJlbnRJZCk7XG5cbiAgcmV0dXJuIHtcbiAgICByb290czogY2hpbGRyZW5CeVBhcmVudElkLmdldChudWxsKSA/PyBbXSxcbiAgICBvcnBoYW5JZHMsXG4gICAgY3ljbGVJZHNcbiAgfTtcbn1cblxuZnVuY3Rpb24gYXR0YWNoQ2hpbGRyZW4oXG4gIHBhcmVudElkOiBzdHJpbmcgfCBudWxsLFxuICBkZXB0aDogbnVtYmVyLFxuICBjaGlsZHJlbkJ5UGFyZW50SWQ6IE1hcDxzdHJpbmcgfCBudWxsLCBEaXJlY3RvcnlUcmVlTm9kZVtdPlxuKSB7XG4gIGNvbnN0IGNoaWxkcmVuID0gY2hpbGRyZW5CeVBhcmVudElkLmdldChwYXJlbnRJZCkgPz8gW107XG5cbiAgZm9yIChjb25zdCBjaGlsZCBvZiBjaGlsZHJlbikge1xuICAgIGNoaWxkLmRlcHRoID0gZGVwdGg7XG4gICAgY2hpbGQuY2hpbGRyZW4gPSBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KGNoaWxkLmlkKSA/PyBbXTtcbiAgICBhdHRhY2hDaGlsZHJlbihjaGlsZC5pZCwgZGVwdGggKyAxLCBjaGlsZHJlbkJ5UGFyZW50SWQpO1xuICB9XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZXNDeWNsZShcbiAgbm9kZUlkOiBzdHJpbmcsXG4gIHBhcmVudElkOiBzdHJpbmcsXG4gIG5vZGVCeUlkOiBNYXA8c3RyaW5nLCBEaXJlY3RvcnlUcmVlTm9kZT5cbikge1xuICBsZXQgY3VycmVudFBhcmVudElkOiBzdHJpbmcgfCBudWxsID0gcGFyZW50SWQ7XG4gIGNvbnN0IHZpc2l0ZWQgPSBuZXcgU2V0PHN0cmluZz4oKTtcblxuICB3aGlsZSAoY3VycmVudFBhcmVudElkKSB7XG4gICAgaWYgKGN1cnJlbnRQYXJlbnRJZCA9PT0gbm9kZUlkKSB7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9XG5cbiAgICBpZiAodmlzaXRlZC5oYXMoY3VycmVudFBhcmVudElkKSkge1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfVxuXG4gICAgdmlzaXRlZC5hZGQoY3VycmVudFBhcmVudElkKTtcbiAgICBjdXJyZW50UGFyZW50SWQgPSBub2RlQnlJZC5nZXQoY3VycmVudFBhcmVudElkKT8ucGFyZW50SWQgPz8gbnVsbDtcbiAgfVxuXG4gIHJldHVybiBmYWxzZTtcbn1cblxuZnVuY3Rpb24gY29tcGFyZVRyZWVOb2RlcyhsZWZ0OiBUcmVlTm9kZSwgcmlnaHQ6IFRyZWVOb2RlKSB7XG4gIGlmIChsZWZ0Lm9yZGVyICE9PSByaWdodC5vcmRlcikge1xuICAgIHJldHVybiBsZWZ0Lm9yZGVyIC0gcmlnaHQub3JkZXI7XG4gIH1cblxuICByZXR1cm4gbGVmdC5jcmVhdGVkQXQgLSByaWdodC5jcmVhdGVkQXQ7XG59XG4iLCJpbXBvcnQgdHlwZSB7IFRyZWVOb2RlIH0gZnJvbSBcIi4uL2NvcmUvdHlwZXNcIjtcblxuY29uc3Qgbm93ID0gRGF0ZS5ub3coKTtcblxuZXhwb3J0IGNvbnN0IGRlbW9Ob2RlczogVHJlZU5vZGVbXSA9IFtcbiAgY3JlYXRlRGVtb05vZGUoe1xuICAgIGlkOiBcImRlbW8tMVwiLFxuICAgIHRleHQ6IFwi5py65Zmo5a2m5Lmg5piv5LuA5LmI77yfXCIsXG4gICAgcGFyZW50SWQ6IG51bGwsXG4gICAgb3JkZXI6IDFcbiAgfSksXG4gIGNyZWF0ZURlbW9Ob2RlKHtcbiAgICBpZDogXCJkZW1vLTEtMVwiLFxuICAgIHRleHQ6IFwi55uR552j5a2m5Lmg5ZKM5peg55uR552j5a2m5Lmg5pyJ5LuA5LmI5Yy65Yir77yfXCIsXG4gICAgcGFyZW50SWQ6IFwiZGVtby0xXCIsXG4gICAgb3JkZXI6IDIsXG4gICAgcmVsYXRpb25Tb3VyY2U6IFwicnVsZVwiXG4gIH0pLFxuICBjcmVhdGVEZW1vTm9kZSh7XG4gICAgaWQ6IFwiZGVtby0xLTEtMVwiLFxuICAgIHRleHQ6IFwi6IO95LiN6IO955So55Sf5rS76YeM55qE5L6L5a2Q6Kej6YeK77yfXCIsXG4gICAgcGFyZW50SWQ6IFwiZGVtby0xLTFcIixcbiAgICBvcmRlcjogMyxcbiAgICByZWxhdGlvblNvdXJjZTogXCJydWxlXCJcbiAgfSksXG4gIGNyZWF0ZURlbW9Ob2RlKHtcbiAgICBpZDogXCJkZW1vLTEtMlwiLFxuICAgIHRleHQ6IFwi5qKv5bqm5LiL6ZmN5oCO5LmI55CG6Kej77yfXCIsXG4gICAgcGFyZW50SWQ6IFwiZGVtby0xXCIsXG4gICAgb3JkZXI6IDQsXG4gICAgcmVsYXRpb25Tb3VyY2U6IFwiYWRhcHRlclwiXG4gIH0pLFxuICBjcmVhdGVEZW1vTm9kZSh7XG4gICAgaWQ6IFwiZGVtby0yXCIsXG4gICAgdGV4dDogXCLluK7miJHmorPnkIbov5nnr4forrrmlofnmoTnoJTnqbbpl67pophcIixcbiAgICBwYXJlbnRJZDogbnVsbCxcbiAgICBvcmRlcjogNVxuICB9KSxcbiAgY3JlYXRlRGVtb05vZGUoe1xuICAgIGlkOiBcImRlbW8tMi0xXCIsXG4gICAgdGV4dDogXCLmlrnms5Xpg6jliIblhbfkvZPliJvmlrDlnKjlk6rph4zvvJ9cIixcbiAgICBwYXJlbnRJZDogXCJkZW1vLTJcIixcbiAgICBvcmRlcjogNixcbiAgICByZWxhdGlvblNvdXJjZTogXCJhZGFwdGVyXCJcbiAgfSksXG4gIGNyZWF0ZURlbW9Ob2RlKHtcbiAgICBpZDogXCJkZW1vLTItMlwiLFxuICAgIHRleHQ6IFwi5a6e6aqM6K6+6K6h5pyJ5rKh5pyJ5piO5pi+57y66Zm377yfXCIsXG4gICAgcGFyZW50SWQ6IFwiZGVtby0yXCIsXG4gICAgb3JkZXI6IDcsXG4gICAgcmVsYXRpb25Tb3VyY2U6IFwicnVsZVwiXG4gIH0pXG5dO1xuXG5mdW5jdGlvbiBjcmVhdGVEZW1vTm9kZShcbiAgbm9kZTogUGljazxUcmVlTm9kZSwgXCJpZFwiIHwgXCJ0ZXh0XCIgfCBcInBhcmVudElkXCIgfCBcIm9yZGVyXCI+ICYgUGFydGlhbDxUcmVlTm9kZT5cbik6IFRyZWVOb2RlIHtcbiAgcmV0dXJuIHtcbiAgICBpZDogbm9kZS5pZCxcbiAgICBwbGF0Zm9ybTogXCJkb3ViYW9cIixcbiAgICBjb252ZXJzYXRpb25JZDogXCJkZW1vLWNvbnZlcnNhdGlvblwiLFxuICAgIHRleHQ6IG5vZGUudGV4dCxcbiAgICBwYXJlbnRJZDogbm9kZS5wYXJlbnRJZCxcbiAgICBvcmRlcjogbm9kZS5vcmRlcixcbiAgICBhbmNob3JJZDogYGFuY2hvci0ke25vZGUuaWR9YCxcbiAgICByZWxhdGlvblNvdXJjZTogbm9kZS5yZWxhdGlvblNvdXJjZSA/PyBcImFkYXB0ZXJcIixcbiAgICBpc01hbnVhbDogbm9kZS5pc01hbnVhbCA/PyBmYWxzZSxcbiAgICBjb2xsYXBzZWQ6IG5vZGUuY29sbGFwc2VkID8/IGZhbHNlLFxuICAgIGNyZWF0ZWRBdDogbm93ICsgbm9kZS5vcmRlcixcbiAgICB1cGRhdGVkQXQ6IG5vdyArIG5vZGUub3JkZXIsXG4gICAgc291cmNlTWVzc2FnZUlkOiBub2RlLnNvdXJjZU1lc3NhZ2VJZCA/PyBub2RlLmlkLFxuICAgIHNvdXJjZUlkVHlwZTogbm9kZS5zb3VyY2VJZFR5cGUgPz8gXCJkYXRhLW1zZy1pZFwiXG4gIH07XG59XG4iLCJpbXBvcnQgeyBidWlsZERpcmVjdG9yeVRyZWUsIHR5cGUgRGlyZWN0b3J5VHJlZU5vZGUgfSBmcm9tIFwiLi4vY29yZS90cmVlXCI7XG5pbXBvcnQgeyBkZW1vTm9kZXMgfSBmcm9tIFwiLi4vbW9jay9kZW1vLW5vZGVzXCI7XG5pbXBvcnQgc2lkZWJhclN0eWxlcyBmcm9tIFwiLi9zaWRlYmFyLmNzcz9yYXdcIjtcbmltcG9ydCBzaWRlYmFyVGVtcGxhdGUgZnJvbSBcIi4vc2lkZWJhci5odG1sP3Jhd1wiO1xuXG5jb25zdCBTSURFQkFSX0hPU1RfSUQgPSBcImFpLWNhdGFsb2d1ZS1zaWRlYmFyLWhvc3RcIjtcblxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVNpZGViYXIoKSB7XG4gIGlmIChkb2N1bWVudC5nZXRFbGVtZW50QnlJZChTSURFQkFSX0hPU1RfSUQpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgaG9zdCA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJkaXZcIik7XG4gIGhvc3QuaWQgPSBTSURFQkFSX0hPU1RfSUQ7XG4gIGRvY3VtZW50LmRvY3VtZW50RWxlbWVudC5hcHBlbmQoaG9zdCk7XG5cbiAgY29uc3Qgc2hhZG93ID0gaG9zdC5hdHRhY2hTaGFkb3coeyBtb2RlOiBcIm9wZW5cIiB9KTtcbiAgc2hhZG93LmFwcGVuZChjcmVhdGVTdHlsZSgpLCBjcmVhdGVTaGVsbCgpKTtcbiAgcmVuZGVyRGVtb1RyZWUoc2hhZG93KTtcbn1cblxuZnVuY3Rpb24gY3JlYXRlU2hlbGwoKSB7XG4gIGNvbnN0IHRlbXBsYXRlID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInRlbXBsYXRlXCIpO1xuICB0ZW1wbGF0ZS5pbm5lckhUTUwgPSBzaWRlYmFyVGVtcGxhdGUudHJpbSgpO1xuICByZXR1cm4gdGVtcGxhdGUuY29udGVudC5jbG9uZU5vZGUodHJ1ZSk7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZVN0eWxlKCkge1xuICBjb25zdCBzdHlsZSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJzdHlsZVwiKTtcbiAgc3R5bGUudGV4dENvbnRlbnQgPSBzaWRlYmFyU3R5bGVzO1xuICByZXR1cm4gc3R5bGU7XG59XG5cbmZ1bmN0aW9uIHJlbmRlckRlbW9UcmVlKHJvb3Q6IFNoYWRvd1Jvb3QpIHtcbiAgY29uc3QgdHJlZUNvbnRhaW5lciA9IHJvb3QucXVlcnlTZWxlY3RvcihcIi50cmVlXCIpO1xuXG4gIGlmICghKHRyZWVDb250YWluZXIgaW5zdGFuY2VvZiBIVE1MRWxlbWVudCkpIHtcbiAgICByZXR1cm47XG4gIH1cblxuICBjb25zdCB7IHJvb3RzIH0gPSBidWlsZERpcmVjdG9yeVRyZWUoZGVtb05vZGVzKTtcbiAgdHJlZUNvbnRhaW5lci5yZXBsYWNlQ2hpbGRyZW4oLi4ucm9vdHMubWFwKChub2RlKSA9PiByZW5kZXJUcmVlTm9kZShub2RlKSkpO1xufVxuXG5mdW5jdGlvbiByZW5kZXJUcmVlTm9kZShub2RlOiBEaXJlY3RvcnlUcmVlTm9kZSkge1xuICBjb25zdCBpdGVtID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInNlY3Rpb25cIik7XG4gIGl0ZW0uY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGVcIjtcbiAgaXRlbS5zdHlsZS5zZXRQcm9wZXJ0eShcIi0tZGVwdGhcIiwgU3RyaW5nKG5vZGUuZGVwdGgpKTtcblxuICBjb25zdCBidXR0b24gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiYnV0dG9uXCIpO1xuICBidXR0b24uY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGUtYnV0dG9uXCI7XG4gIGJ1dHRvbi50eXBlID0gXCJidXR0b25cIjtcbiAgYnV0dG9uLmRhdGFzZXQubm9kZUlkID0gbm9kZS5pZDtcbiAgYnV0dG9uLnRpdGxlID0gbm9kZS50ZXh0O1xuXG4gIGNvbnN0IG1hcmtlciA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJzcGFuXCIpO1xuICBtYXJrZXIuY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGUtbWFya2VyXCI7XG4gIG1hcmtlci50ZXh0Q29udGVudCA9IG5vZGUuY2hpbGRyZW4ubGVuZ3RoID4gMCA/IFwi4pa+XCIgOiBcIlwiO1xuXG4gIGNvbnN0IHRleHQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3BhblwiKTtcbiAgdGV4dC5jbGFzc05hbWUgPSBcInRyZWUtbm9kZS10ZXh0XCI7XG4gIHRleHQudGV4dENvbnRlbnQgPSBub2RlLnRleHQ7XG5cbiAgYnV0dG9uLmFwcGVuZChtYXJrZXIsIHRleHQpO1xuICBidXR0b24uYWRkRXZlbnRMaXN0ZW5lcihcImNsaWNrXCIsICgpID0+IHtcbiAgICBtYXJrQWN0aXZlTm9kZShidXR0b24pO1xuICB9KTtcblxuICBpdGVtLmFwcGVuZChidXR0b24pO1xuXG4gIGlmICghbm9kZS5jb2xsYXBzZWQgJiYgbm9kZS5jaGlsZHJlbi5sZW5ndGggPiAwKSB7XG4gICAgY29uc3QgY2hpbGRyZW4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiZGl2XCIpO1xuICAgIGNoaWxkcmVuLmNsYXNzTmFtZSA9IFwidHJlZS1ub2RlLWNoaWxkcmVuXCI7XG4gICAgY2hpbGRyZW4uYXBwZW5kKC4uLm5vZGUuY2hpbGRyZW4ubWFwKChjaGlsZCkgPT4gcmVuZGVyVHJlZU5vZGUoY2hpbGQpKSk7XG4gICAgaXRlbS5hcHBlbmQoY2hpbGRyZW4pO1xuICB9XG5cbiAgcmV0dXJuIGl0ZW07XG59XG5cbmZ1bmN0aW9uIG1hcmtBY3RpdmVOb2RlKGJ1dHRvbjogSFRNTEJ1dHRvbkVsZW1lbnQpIHtcbiAgY29uc3Qgcm9vdCA9IGJ1dHRvbi5nZXRSb290Tm9kZSgpO1xuXG4gIGlmICghKHJvb3QgaW5zdGFuY2VvZiBTaGFkb3dSb290KSkge1xuICAgIHJldHVybjtcbiAgfVxuXG4gIHJvb3QucXVlcnlTZWxlY3RvckFsbChcIi50cmVlLW5vZGUtYnV0dG9uLmlzLWFjdGl2ZVwiKS5mb3JFYWNoKChhY3RpdmVCdXR0b24pID0+IHtcbiAgICBhY3RpdmVCdXR0b24uY2xhc3NMaXN0LnJlbW92ZShcImlzLWFjdGl2ZVwiKTtcbiAgfSk7XG4gIGJ1dHRvbi5jbGFzc0xpc3QuYWRkKFwiaXMtYWN0aXZlXCIpO1xufVxuIiwiaW1wb3J0IHsgY3JlYXRlU2lkZWJhciB9IGZyb20gXCIuLi9zcmMvdWkvc2lkZWJhclwiO1xuXG5leHBvcnQgZGVmYXVsdCBkZWZpbmVDb250ZW50U2NyaXB0KHtcbiAgbWF0Y2hlczogW1xuICAgIFwiaHR0cHM6Ly93d3cuZG91YmFvLmNvbS8qXCIsXG4gICAgXCJodHRwczovL2NoYXRncHQuY29tLypcIixcbiAgICBcImh0dHBzOi8vY2hhdC5vcGVuYWkuY29tLypcIlxuICBdLFxuICBtYWluKCkge1xuICAgIGNyZWF0ZVNpZGViYXIoKTtcbiAgfVxufSk7XG4iLCIvLyNyZWdpb24gc3JjL3V0aWxzL2ludGVybmFsL2xvZ2dlci50c1xuZnVuY3Rpb24gcHJpbnQobWV0aG9kLCAuLi5hcmdzKSB7XG5cdGlmIChpbXBvcnQubWV0YS5lbnYuTU9ERSA9PT0gXCJwcm9kdWN0aW9uXCIpIHJldHVybjtcblx0aWYgKHR5cGVvZiBhcmdzWzBdID09PSBcInN0cmluZ1wiKSBtZXRob2QoYFt3eHRdICR7YXJncy5zaGlmdCgpfWAsIC4uLmFyZ3MpO1xuXHRlbHNlIG1ldGhvZChcIlt3eHRdXCIsIC4uLmFyZ3MpO1xufVxuLyoqIFdyYXBwZXIgYXJvdW5kIGBjb25zb2xlYCB3aXRoIGEgXCJbd3h0XVwiIHByZWZpeCAqL1xuY29uc3QgbG9nZ2VyID0ge1xuXHRkZWJ1ZzogKC4uLmFyZ3MpID0+IHByaW50KGNvbnNvbGUuZGVidWcsIC4uLmFyZ3MpLFxuXHRsb2c6ICguLi5hcmdzKSA9PiBwcmludChjb25zb2xlLmxvZywgLi4uYXJncyksXG5cdHdhcm46ICguLi5hcmdzKSA9PiBwcmludChjb25zb2xlLndhcm4sIC4uLmFyZ3MpLFxuXHRlcnJvcjogKC4uLmFyZ3MpID0+IHByaW50KGNvbnNvbGUuZXJyb3IsIC4uLmFyZ3MpXG59O1xuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBsb2dnZXIgfTtcbiIsIi8vICNyZWdpb24gc25pcHBldFxuZXhwb3J0IGNvbnN0IGJyb3dzZXIgPSBnbG9iYWxUaGlzLmJyb3dzZXI/LnJ1bnRpbWU/LmlkXG4gID8gZ2xvYmFsVGhpcy5icm93c2VyXG4gIDogZ2xvYmFsVGhpcy5jaHJvbWU7XG4vLyAjZW5kcmVnaW9uIHNuaXBwZXRcbiIsImltcG9ydCB7IGJyb3dzZXIgYXMgYnJvd3NlciQxIH0gZnJvbSBcIkB3eHQtZGV2L2Jyb3dzZXJcIjtcbi8vI3JlZ2lvbiBzcmMvYnJvd3Nlci50c1xuLyoqXG4qIENvbnRhaW5zIHRoZSBgYnJvd3NlcmAgZXhwb3J0IHdoaWNoIHlvdSBzaG91bGQgdXNlIHRvIGFjY2VzcyB0aGUgZXh0ZW5zaW9uXG4qIEFQSXMgaW4geW91ciBwcm9qZWN0OlxuKlxuKiBgYGB0c1xuKiBpbXBvcnQgeyBicm93c2VyIH0gZnJvbSAnd3h0L2Jyb3dzZXInO1xuKlxuKiBicm93c2VyLnJ1bnRpbWUub25JbnN0YWxsZWQuYWRkTGlzdGVuZXIoKCkgPT4ge1xuKiAgIC8vIC4uLlxuKiB9KTtcbiogYGBgXG4qXG4qIEBtb2R1bGUgd3h0L2Jyb3dzZXJcbiovXG5jb25zdCBicm93c2VyID0gYnJvd3NlciQxO1xuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBicm93c2VyIH07XG4iLCJpbXBvcnQgeyBicm93c2VyIH0gZnJvbSBcInd4dC9icm93c2VyXCI7XG4vLyNyZWdpb24gc3JjL3V0aWxzL2ludGVybmFsL2N1c3RvbS1ldmVudHMudHNcbnZhciBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50ID0gY2xhc3MgV3h0TG9jYXRpb25DaGFuZ2VFdmVudCBleHRlbmRzIEV2ZW50IHtcblx0c3RhdGljIEVWRU5UX05BTUUgPSBnZXRVbmlxdWVFdmVudE5hbWUoXCJ3eHQ6bG9jYXRpb25jaGFuZ2VcIik7XG5cdGNvbnN0cnVjdG9yKG5ld1VybCwgb2xkVXJsKSB7XG5cdFx0c3VwZXIoV3h0TG9jYXRpb25DaGFuZ2VFdmVudC5FVkVOVF9OQU1FLCB7fSk7XG5cdFx0dGhpcy5uZXdVcmwgPSBuZXdVcmw7XG5cdFx0dGhpcy5vbGRVcmwgPSBvbGRVcmw7XG5cdH1cbn07XG4vKipcbiogUmV0dXJucyBhbiBldmVudCBuYW1lIHVuaXF1ZSB0byB0aGUgZXh0ZW5zaW9uIGFuZCBjb250ZW50IHNjcmlwdCB0aGF0J3NcbiogcnVubmluZy5cbiovXG5mdW5jdGlvbiBnZXRVbmlxdWVFdmVudE5hbWUoZXZlbnROYW1lKSB7XG5cdHJldHVybiBgJHticm93c2VyPy5ydW50aW1lPy5pZH06JHtpbXBvcnQubWV0YS5lbnYuRU5UUllQT0lOVH06JHtldmVudE5hbWV9YDtcbn1cbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgV3h0TG9jYXRpb25DaGFuZ2VFdmVudCwgZ2V0VW5pcXVlRXZlbnROYW1lIH07XG4iLCJpbXBvcnQgeyBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50IH0gZnJvbSBcIi4vY3VzdG9tLWV2ZW50cy5tanNcIjtcbi8vI3JlZ2lvbiBzcmMvdXRpbHMvaW50ZXJuYWwvbG9jYXRpb24td2F0Y2hlci50c1xuY29uc3Qgc3VwcG9ydHNOYXZpZ2F0aW9uQXBpID0gdHlwZW9mIGdsb2JhbFRoaXMubmF2aWdhdGlvbj8uYWRkRXZlbnRMaXN0ZW5lciA9PT0gXCJmdW5jdGlvblwiO1xuLyoqXG4qIENyZWF0ZSBhIHV0aWwgdGhhdCB3YXRjaGVzIGZvciBVUkwgY2hhbmdlcywgZGlzcGF0Y2hpbmcgdGhlIGN1c3RvbSBldmVudCB3aGVuXG4qIGRldGVjdGVkLiBTdG9wcyB3YXRjaGluZyB3aGVuIGNvbnRlbnQgc2NyaXB0IGlzIGludmFsaWRhdGVkLiBVc2VzIE5hdmlnYXRpb25cbiogQVBJIHdoZW4gYXZhaWxhYmxlLCBvdGhlcndpc2UgZmFsbHMgYmFjayB0byBwb2xsaW5nLlxuKi9cbmZ1bmN0aW9uIGNyZWF0ZUxvY2F0aW9uV2F0Y2hlcihjdHgpIHtcblx0bGV0IGxhc3RVcmw7XG5cdGxldCB3YXRjaGluZyA9IGZhbHNlO1xuXHRyZXR1cm4geyBydW4oKSB7XG5cdFx0aWYgKHdhdGNoaW5nKSByZXR1cm47XG5cdFx0d2F0Y2hpbmcgPSB0cnVlO1xuXHRcdGxhc3RVcmwgPSBuZXcgVVJMKGxvY2F0aW9uLmhyZWYpO1xuXHRcdGlmIChzdXBwb3J0c05hdmlnYXRpb25BcGkpIGdsb2JhbFRoaXMubmF2aWdhdGlvbi5hZGRFdmVudExpc3RlbmVyKFwibmF2aWdhdGVcIiwgKGV2ZW50KSA9PiB7XG5cdFx0XHRjb25zdCBuZXdVcmwgPSBuZXcgVVJMKGV2ZW50LmRlc3RpbmF0aW9uLnVybCk7XG5cdFx0XHRpZiAobmV3VXJsLmhyZWYgPT09IGxhc3RVcmwuaHJlZikgcmV0dXJuO1xuXHRcdFx0d2luZG93LmRpc3BhdGNoRXZlbnQobmV3IFd4dExvY2F0aW9uQ2hhbmdlRXZlbnQobmV3VXJsLCBsYXN0VXJsKSk7XG5cdFx0XHRsYXN0VXJsID0gbmV3VXJsO1xuXHRcdH0sIHsgc2lnbmFsOiBjdHguc2lnbmFsIH0pO1xuXHRcdGVsc2UgY3R4LnNldEludGVydmFsKCgpID0+IHtcblx0XHRcdGNvbnN0IG5ld1VybCA9IG5ldyBVUkwobG9jYXRpb24uaHJlZik7XG5cdFx0XHRpZiAobmV3VXJsLmhyZWYgIT09IGxhc3RVcmwuaHJlZikge1xuXHRcdFx0XHR3aW5kb3cuZGlzcGF0Y2hFdmVudChuZXcgV3h0TG9jYXRpb25DaGFuZ2VFdmVudChuZXdVcmwsIGxhc3RVcmwpKTtcblx0XHRcdFx0bGFzdFVybCA9IG5ld1VybDtcblx0XHRcdH1cblx0XHR9LCAxZTMpO1xuXHR9IH07XG59XG4vLyNlbmRyZWdpb25cbmV4cG9ydCB7IGNyZWF0ZUxvY2F0aW9uV2F0Y2hlciB9O1xuIiwiaW1wb3J0IHsgbG9nZ2VyIH0gZnJvbSBcIi4vaW50ZXJuYWwvbG9nZ2VyLm1qc1wiO1xuaW1wb3J0IHsgZ2V0VW5pcXVlRXZlbnROYW1lIH0gZnJvbSBcIi4vaW50ZXJuYWwvY3VzdG9tLWV2ZW50cy5tanNcIjtcbmltcG9ydCB7IGNyZWF0ZUxvY2F0aW9uV2F0Y2hlciB9IGZyb20gXCIuL2ludGVybmFsL2xvY2F0aW9uLXdhdGNoZXIubWpzXCI7XG5pbXBvcnQgeyBicm93c2VyIH0gZnJvbSBcInd4dC9icm93c2VyXCI7XG4vLyNyZWdpb24gc3JjL3V0aWxzL2NvbnRlbnQtc2NyaXB0LWNvbnRleHQudHNcbi8qKlxuKiBJbXBsZW1lbnRzXG4qIFtgQWJvcnRDb250cm9sbGVyYF0oaHR0cHM6Ly9kZXZlbG9wZXIubW96aWxsYS5vcmcvZW4tVVMvZG9jcy9XZWIvQVBJL0Fib3J0Q29udHJvbGxlcikuXG4qIFVzZWQgdG8gZGV0ZWN0IGFuZCBzdG9wIGNvbnRlbnQgc2NyaXB0IGNvZGUgd2hlbiB0aGUgc2NyaXB0IGlzIGludmFsaWRhdGVkLlxuKlxuKiBJdCBhbHNvIHByb3ZpZGVzIHNldmVyYWwgdXRpbGl0aWVzIGxpa2UgYGN0eC5zZXRUaW1lb3V0YCBhbmRcbiogYGN0eC5zZXRJbnRlcnZhbGAgdGhhdCBzaG91bGQgYmUgdXNlZCBpbiBjb250ZW50IHNjcmlwdHMgaW5zdGVhZCBvZlxuKiBgd2luZG93LnNldFRpbWVvdXRgIG9yIGB3aW5kb3cuc2V0SW50ZXJ2YWxgLlxuKlxuKiBUbyBjcmVhdGUgY29udGV4dCBmb3IgdGVzdGluZywgeW91IGNhbiB1c2UgdGhlIGNsYXNzJ3MgY29uc3RydWN0b3I6XG4qXG4qIGBgYHRzXG4qIGltcG9ydCB7IENvbnRlbnRTY3JpcHRDb250ZXh0IH0gZnJvbSAnd3h0L3V0aWxzL2NvbnRlbnQtc2NyaXB0cy1jb250ZXh0JztcbipcbiogdGVzdCgnc3RvcmFnZSBsaXN0ZW5lciBzaG91bGQgYmUgcmVtb3ZlZCB3aGVuIGNvbnRleHQgaXMgaW52YWxpZGF0ZWQnLCAoKSA9PiB7XG4qICAgY29uc3QgY3R4ID0gbmV3IENvbnRlbnRTY3JpcHRDb250ZXh0KCd0ZXN0Jyk7XG4qICAgY29uc3QgaXRlbSA9IHN0b3JhZ2UuZGVmaW5lSXRlbSgnbG9jYWw6Y291bnQnLCB7IGRlZmF1bHRWYWx1ZTogMCB9KTtcbiogICBjb25zdCB3YXRjaGVyID0gdmkuZm4oKTtcbipcbiogICBjb25zdCB1bndhdGNoID0gaXRlbS53YXRjaCh3YXRjaGVyKTtcbiogICBjdHgub25JbnZhbGlkYXRlZCh1bndhdGNoKTsgLy8gTGlzdGVuIGZvciBpbnZhbGlkYXRlIGhlcmVcbipcbiogICBhd2FpdCBpdGVtLnNldFZhbHVlKDEpO1xuKiAgIGV4cGVjdCh3YXRjaGVyKS50b0JlQ2FsbGVkVGltZXMoMSk7XG4qICAgZXhwZWN0KHdhdGNoZXIpLnRvQmVDYWxsZWRXaXRoKDEsIDApO1xuKlxuKiAgIGN0eC5ub3RpZnlJbnZhbGlkYXRlZCgpOyAvLyBVc2UgdGhpcyBmdW5jdGlvbiB0byBpbnZhbGlkYXRlIHRoZSBjb250ZXh0XG4qICAgYXdhaXQgaXRlbS5zZXRWYWx1ZSgyKTtcbiogICBleHBlY3Qod2F0Y2hlcikudG9CZUNhbGxlZFRpbWVzKDEpO1xuKiB9KTtcbiogYGBgXG4qL1xudmFyIENvbnRlbnRTY3JpcHRDb250ZXh0ID0gY2xhc3MgQ29udGVudFNjcmlwdENvbnRleHQge1xuXHRzdGF0aWMgU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFID0gZ2V0VW5pcXVlRXZlbnROYW1lKFwid3h0OmNvbnRlbnQtc2NyaXB0LXN0YXJ0ZWRcIik7XG5cdGlkO1xuXHRhYm9ydENvbnRyb2xsZXI7XG5cdGxvY2F0aW9uV2F0Y2hlciA9IGNyZWF0ZUxvY2F0aW9uV2F0Y2hlcih0aGlzKTtcblx0Y29uc3RydWN0b3IoY29udGVudFNjcmlwdE5hbWUsIG9wdGlvbnMpIHtcblx0XHR0aGlzLmNvbnRlbnRTY3JpcHROYW1lID0gY29udGVudFNjcmlwdE5hbWU7XG5cdFx0dGhpcy5vcHRpb25zID0gb3B0aW9ucztcblx0XHR0aGlzLmlkID0gTWF0aC5yYW5kb20oKS50b1N0cmluZygzNikuc2xpY2UoMik7XG5cdFx0dGhpcy5hYm9ydENvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG5cdFx0dGhpcy5zdG9wT2xkU2NyaXB0cygpO1xuXHRcdHRoaXMubGlzdGVuRm9yTmV3ZXJTY3JpcHRzKCk7XG5cdH1cblx0Z2V0IHNpZ25hbCgpIHtcblx0XHRyZXR1cm4gdGhpcy5hYm9ydENvbnRyb2xsZXIuc2lnbmFsO1xuXHR9XG5cdGFib3J0KHJlYXNvbikge1xuXHRcdHJldHVybiB0aGlzLmFib3J0Q29udHJvbGxlci5hYm9ydChyZWFzb24pO1xuXHR9XG5cdGdldCBpc0ludmFsaWQoKSB7XG5cdFx0aWYgKGJyb3dzZXIucnVudGltZT8uaWQgPT0gbnVsbCkgdGhpcy5ub3RpZnlJbnZhbGlkYXRlZCgpO1xuXHRcdHJldHVybiB0aGlzLnNpZ25hbC5hYm9ydGVkO1xuXHR9XG5cdGdldCBpc1ZhbGlkKCkge1xuXHRcdHJldHVybiAhdGhpcy5pc0ludmFsaWQ7XG5cdH1cblx0LyoqXG5cdCogQWRkIGEgbGlzdGVuZXIgdGhhdCBpcyBjYWxsZWQgd2hlbiB0aGUgY29udGVudCBzY3JpcHQncyBjb250ZXh0IGlzXG5cdCogaW52YWxpZGF0ZWQuXG5cdCpcblx0KiBAZXhhbXBsZVxuXHQqICAgYnJvd3Nlci5ydW50aW1lLm9uTWVzc2FnZS5hZGRMaXN0ZW5lcihjYik7XG5cdCogICBjb25zdCByZW1vdmVJbnZhbGlkYXRlZExpc3RlbmVyID0gY3R4Lm9uSW52YWxpZGF0ZWQoKCkgPT4ge1xuXHQqICAgICBicm93c2VyLnJ1bnRpbWUub25NZXNzYWdlLnJlbW92ZUxpc3RlbmVyKGNiKTtcblx0KiAgIH0pO1xuXHQqICAgLy8gLi4uXG5cdCogICByZW1vdmVJbnZhbGlkYXRlZExpc3RlbmVyKCk7XG5cdCpcblx0KiBAcmV0dXJucyBBIGZ1bmN0aW9uIHRvIHJlbW92ZSB0aGUgbGlzdGVuZXIuXG5cdCovXG5cdG9uSW52YWxpZGF0ZWQoY2IpIHtcblx0XHR0aGlzLnNpZ25hbC5hZGRFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgY2IpO1xuXHRcdHJldHVybiAoKSA9PiB0aGlzLnNpZ25hbC5yZW1vdmVFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgY2IpO1xuXHR9XG5cdC8qKlxuXHQqIFJldHVybiBhIHByb21pc2UgdGhhdCBuZXZlciByZXNvbHZlcy4gVXNlZnVsIGlmIHlvdSBoYXZlIGFuIGFzeW5jIGZ1bmN0aW9uXG5cdCogdGhhdCBzaG91bGRuJ3QgcnVuIGFmdGVyIHRoZSBjb250ZXh0IGlzIGV4cGlyZWQuXG5cdCpcblx0KiBAZXhhbXBsZVxuXHQqICAgY29uc3QgZ2V0VmFsdWVGcm9tU3RvcmFnZSA9IGFzeW5jICgpID0+IHtcblx0KiAgICAgaWYgKGN0eC5pc0ludmFsaWQpIHJldHVybiBjdHguYmxvY2soKTtcblx0KlxuXHQqICAgICAvLyAuLi5cblx0KiAgIH07XG5cdCovXG5cdGJsb2NrKCkge1xuXHRcdHJldHVybiBuZXcgUHJvbWlzZSgoKSA9PiB7fSk7XG5cdH1cblx0LyoqXG5cdCogV3JhcHBlciBhcm91bmQgYHdpbmRvdy5zZXRJbnRlcnZhbGAgdGhhdCBhdXRvbWF0aWNhbGx5IGNsZWFycyB0aGUgaW50ZXJ2YWxcblx0KiB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogSW50ZXJ2YWxzIGNhbiBiZSBjbGVhcmVkIGJ5IGNhbGxpbmcgdGhlIG5vcm1hbCBgY2xlYXJJbnRlcnZhbGAgZnVuY3Rpb24uXG5cdCovXG5cdHNldEludGVydmFsKGhhbmRsZXIsIHRpbWVvdXQpIHtcblx0XHRjb25zdCBpZCA9IHNldEludGVydmFsKCgpID0+IHtcblx0XHRcdGlmICh0aGlzLmlzVmFsaWQpIGhhbmRsZXIoKTtcblx0XHR9LCB0aW1lb3V0KTtcblx0XHR0aGlzLm9uSW52YWxpZGF0ZWQoKCkgPT4gY2xlYXJJbnRlcnZhbChpZCkpO1xuXHRcdHJldHVybiBpZDtcblx0fVxuXHQvKipcblx0KiBXcmFwcGVyIGFyb3VuZCBgd2luZG93LnNldFRpbWVvdXRgIHRoYXQgYXV0b21hdGljYWxseSBjbGVhcnMgdGhlIGludGVydmFsXG5cdCogd2hlbiBpbnZhbGlkYXRlZC5cblx0KlxuXHQqIFRpbWVvdXRzIGNhbiBiZSBjbGVhcmVkIGJ5IGNhbGxpbmcgdGhlIG5vcm1hbCBgc2V0VGltZW91dGAgZnVuY3Rpb24uXG5cdCovXG5cdHNldFRpbWVvdXQoaGFuZGxlciwgdGltZW91dCkge1xuXHRcdGNvbnN0IGlkID0gc2V0VGltZW91dCgoKSA9PiB7XG5cdFx0XHRpZiAodGhpcy5pc1ZhbGlkKSBoYW5kbGVyKCk7XG5cdFx0fSwgdGltZW91dCk7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGNsZWFyVGltZW91dChpZCkpO1xuXHRcdHJldHVybiBpZDtcblx0fVxuXHQvKipcblx0KiBXcmFwcGVyIGFyb3VuZCBgd2luZG93LnJlcXVlc3RBbmltYXRpb25GcmFtZWAgdGhhdCBhdXRvbWF0aWNhbGx5IGNhbmNlbHNcblx0KiB0aGUgcmVxdWVzdCB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogQ2FsbGJhY2tzIGNhbiBiZSBjYW5jZWxlZCBieSBjYWxsaW5nIHRoZSBub3JtYWwgYGNhbmNlbEFuaW1hdGlvbkZyYW1lYFxuXHQqIGZ1bmN0aW9uLlxuXHQqL1xuXHRyZXF1ZXN0QW5pbWF0aW9uRnJhbWUoY2FsbGJhY2spIHtcblx0XHRjb25zdCBpZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSgoLi4uYXJncykgPT4ge1xuXHRcdFx0aWYgKHRoaXMuaXNWYWxpZCkgY2FsbGJhY2soLi4uYXJncyk7XG5cdFx0fSk7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGNhbmNlbEFuaW1hdGlvbkZyYW1lKGlkKSk7XG5cdFx0cmV0dXJuIGlkO1xuXHR9XG5cdC8qKlxuXHQqIFdyYXBwZXIgYXJvdW5kIGB3aW5kb3cucmVxdWVzdElkbGVDYWxsYmFja2AgdGhhdCBhdXRvbWF0aWNhbGx5IGNhbmNlbHMgdGhlXG5cdCogcmVxdWVzdCB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogQ2FsbGJhY2tzIGNhbiBiZSBjYW5jZWxlZCBieSBjYWxsaW5nIHRoZSBub3JtYWwgYGNhbmNlbElkbGVDYWxsYmFja2Bcblx0KiBmdW5jdGlvbi5cblx0Ki9cblx0cmVxdWVzdElkbGVDYWxsYmFjayhjYWxsYmFjaywgb3B0aW9ucykge1xuXHRcdGNvbnN0IGlkID0gcmVxdWVzdElkbGVDYWxsYmFjaygoLi4uYXJncykgPT4ge1xuXHRcdFx0aWYgKCF0aGlzLnNpZ25hbC5hYm9ydGVkKSBjYWxsYmFjayguLi5hcmdzKTtcblx0XHR9LCBvcHRpb25zKTtcblx0XHR0aGlzLm9uSW52YWxpZGF0ZWQoKCkgPT4gY2FuY2VsSWRsZUNhbGxiYWNrKGlkKSk7XG5cdFx0cmV0dXJuIGlkO1xuXHR9XG5cdGFkZEV2ZW50TGlzdGVuZXIodGFyZ2V0LCB0eXBlLCBoYW5kbGVyLCBvcHRpb25zKSB7XG5cdFx0aWYgKHR5cGUgPT09IFwid3h0OmxvY2F0aW9uY2hhbmdlXCIpIHtcblx0XHRcdGlmICh0aGlzLmlzVmFsaWQpIHRoaXMubG9jYXRpb25XYXRjaGVyLnJ1bigpO1xuXHRcdH1cblx0XHR0YXJnZXQuYWRkRXZlbnRMaXN0ZW5lcj8uKHR5cGUuc3RhcnRzV2l0aChcInd4dDpcIikgPyBnZXRVbmlxdWVFdmVudE5hbWUodHlwZSkgOiB0eXBlLCBoYW5kbGVyLCB7XG5cdFx0XHQuLi5vcHRpb25zLFxuXHRcdFx0c2lnbmFsOiB0aGlzLnNpZ25hbFxuXHRcdH0pO1xuXHR9XG5cdC8qKlxuXHQqIEBpbnRlcm5hbFxuXHQqIEFib3J0IHRoZSBhYm9ydCBjb250cm9sbGVyIGFuZCBleGVjdXRlIGFsbCBgb25JbnZhbGlkYXRlZGAgbGlzdGVuZXJzLlxuXHQqL1xuXHRub3RpZnlJbnZhbGlkYXRlZCgpIHtcblx0XHR0aGlzLmFib3J0KFwiQ29udGVudCBzY3JpcHQgY29udGV4dCBpbnZhbGlkYXRlZFwiKTtcblx0XHRsb2dnZXIuZGVidWcoYENvbnRlbnQgc2NyaXB0IFwiJHt0aGlzLmNvbnRlbnRTY3JpcHROYW1lfVwiIGNvbnRleHQgaW52YWxpZGF0ZWRgKTtcblx0fVxuXHRzdG9wT2xkU2NyaXB0cygpIHtcblx0XHRkb2N1bWVudC5kaXNwYXRjaEV2ZW50KG5ldyBDdXN0b21FdmVudChDb250ZW50U2NyaXB0Q29udGV4dC5TQ1JJUFRfU1RBUlRFRF9NRVNTQUdFX1RZUEUsIHsgZGV0YWlsOiB7XG5cdFx0XHRjb250ZW50U2NyaXB0TmFtZTogdGhpcy5jb250ZW50U2NyaXB0TmFtZSxcblx0XHRcdG1lc3NhZ2VJZDogdGhpcy5pZFxuXHRcdH0gfSkpO1xuXHRcdGlmICghdGhpcy5vcHRpb25zPy5ub1NjcmlwdFN0YXJ0ZWRQb3N0TWVzc2FnZSkgd2luZG93LnBvc3RNZXNzYWdlKHtcblx0XHRcdHR5cGU6IENvbnRlbnRTY3JpcHRDb250ZXh0LlNDUklQVF9TVEFSVEVEX01FU1NBR0VfVFlQRSxcblx0XHRcdGNvbnRlbnRTY3JpcHROYW1lOiB0aGlzLmNvbnRlbnRTY3JpcHROYW1lLFxuXHRcdFx0bWVzc2FnZUlkOiB0aGlzLmlkXG5cdFx0fSwgXCIqXCIpO1xuXHR9XG5cdHZlcmlmeVNjcmlwdFN0YXJ0ZWRFdmVudChldmVudCkge1xuXHRcdGNvbnN0IGlzU2FtZUNvbnRlbnRTY3JpcHQgPSBldmVudC5kZXRhaWw/LmNvbnRlbnRTY3JpcHROYW1lID09PSB0aGlzLmNvbnRlbnRTY3JpcHROYW1lO1xuXHRcdGNvbnN0IGlzRnJvbVNlbGYgPSBldmVudC5kZXRhaWw/Lm1lc3NhZ2VJZCA9PT0gdGhpcy5pZDtcblx0XHRyZXR1cm4gaXNTYW1lQ29udGVudFNjcmlwdCAmJiAhaXNGcm9tU2VsZjtcblx0fVxuXHRsaXN0ZW5Gb3JOZXdlclNjcmlwdHMoKSB7XG5cdFx0Y29uc3QgY2IgPSAoZXZlbnQpID0+IHtcblx0XHRcdGlmICghKGV2ZW50IGluc3RhbmNlb2YgQ3VzdG9tRXZlbnQpIHx8ICF0aGlzLnZlcmlmeVNjcmlwdFN0YXJ0ZWRFdmVudChldmVudCkpIHJldHVybjtcblx0XHRcdHRoaXMubm90aWZ5SW52YWxpZGF0ZWQoKTtcblx0XHR9O1xuXHRcdGRvY3VtZW50LmFkZEV2ZW50TGlzdGVuZXIoQ29udGVudFNjcmlwdENvbnRleHQuU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFLCBjYik7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGRvY3VtZW50LnJlbW92ZUV2ZW50TGlzdGVuZXIoQ29udGVudFNjcmlwdENvbnRleHQuU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFLCBjYikpO1xuXHR9XG59O1xuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBDb250ZW50U2NyaXB0Q29udGV4dCB9O1xuIl0sInhfZ29vZ2xlX2lnbm9yZUxpc3QiOlswLDUsNiw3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