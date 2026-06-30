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
			textHash: `hash-${node.id}`,
			parentId: node.parentId,
			order: node.order,
			relationSource: node.relationSource ?? "adapter",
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
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiY29udGVudC5qcyIsIm5hbWVzIjpbInByaW50IiwibG9nZ2VyIiwiYnJvd3NlciJdLCJzb3VyY2VzIjpbIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9kZWZpbmUtY29udGVudC1zY3JpcHQubWpzIiwiLi4vLi4vLi4vc3JjL2NvcmUvdHJlZS50cyIsIi4uLy4uLy4uL3NyYy9tb2NrL2RlbW8tbm9kZXMudHMiLCIuLi8uLi8uLi9zcmMvdWkvc2lkZWJhci50cyIsIi4uLy4uLy4uL2VudHJ5cG9pbnRzL2NvbnRlbnQudHMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvaW50ZXJuYWwvbG9nZ2VyLm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy9Ad3h0LWRldi9icm93c2VyL3NyYy9pbmRleC5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvYnJvd3Nlci5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvaW50ZXJuYWwvY3VzdG9tLWV2ZW50cy5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvaW50ZXJuYWwvbG9jYXRpb24td2F0Y2hlci5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvY29udGVudC1zY3JpcHQtY29udGV4dC5tanMiXSwic291cmNlc0NvbnRlbnQiOlsiLy8jcmVnaW9uIHNyYy91dGlscy9kZWZpbmUtY29udGVudC1zY3JpcHQudHNcbmZ1bmN0aW9uIGRlZmluZUNvbnRlbnRTY3JpcHQoZGVmaW5pdGlvbikge1xuXHRyZXR1cm4gZGVmaW5pdGlvbjtcbn1cbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgZGVmaW5lQ29udGVudFNjcmlwdCB9O1xuIiwiaW1wb3J0IHR5cGUgeyBUcmVlTm9kZSB9IGZyb20gXCIuL3R5cGVzXCI7XG5cbmV4cG9ydCBpbnRlcmZhY2UgRGlyZWN0b3J5VHJlZU5vZGUgZXh0ZW5kcyBUcmVlTm9kZSB7XG4gIGNoaWxkcmVuOiBEaXJlY3RvcnlUcmVlTm9kZVtdO1xuICBkZXB0aDogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEJ1aWxkRGlyZWN0b3J5VHJlZVJlc3VsdCB7XG4gIHJvb3RzOiBEaXJlY3RvcnlUcmVlTm9kZVtdO1xuICBvcnBoYW5JZHM6IHN0cmluZ1tdO1xuICBjeWNsZUlkczogc3RyaW5nW107XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBidWlsZERpcmVjdG9yeVRyZWUobm9kZXM6IFRyZWVOb2RlW10pOiBCdWlsZERpcmVjdG9yeVRyZWVSZXN1bHQge1xuICBjb25zdCBzb3J0ZWROb2RlcyA9IFsuLi5ub2Rlc10uc29ydChjb21wYXJlVHJlZU5vZGVzKTtcbiAgY29uc3Qgbm9kZUJ5SWQgPSBuZXcgTWFwPHN0cmluZywgRGlyZWN0b3J5VHJlZU5vZGU+KCk7XG4gIGNvbnN0IGNoaWxkcmVuQnlQYXJlbnRJZCA9IG5ldyBNYXA8c3RyaW5nIHwgbnVsbCwgRGlyZWN0b3J5VHJlZU5vZGVbXT4oKTtcbiAgY29uc3Qgb3JwaGFuSWRzOiBzdHJpbmdbXSA9IFtdO1xuICBjb25zdCBjeWNsZUlkczogc3RyaW5nW10gPSBbXTtcblxuICBmb3IgKGNvbnN0IG5vZGUgb2Ygc29ydGVkTm9kZXMpIHtcbiAgICBub2RlQnlJZC5zZXQobm9kZS5pZCwge1xuICAgICAgLi4ubm9kZSxcbiAgICAgIGNoaWxkcmVuOiBbXSxcbiAgICAgIGRlcHRoOiAwXG4gICAgfSk7XG4gIH1cblxuICBmb3IgKGNvbnN0IG5vZGUgb2Ygbm9kZUJ5SWQudmFsdWVzKCkpIHtcbiAgICBsZXQgcGFyZW50SWQgPSBub2RlLnBhcmVudElkO1xuXG4gICAgaWYgKHBhcmVudElkICYmICFub2RlQnlJZC5oYXMocGFyZW50SWQpKSB7XG4gICAgICBvcnBoYW5JZHMucHVzaChub2RlLmlkKTtcbiAgICAgIHBhcmVudElkID0gbnVsbDtcbiAgICB9XG5cbiAgICBpZiAocGFyZW50SWQgJiYgY3JlYXRlc0N5Y2xlKG5vZGUuaWQsIHBhcmVudElkLCBub2RlQnlJZCkpIHtcbiAgICAgIGN5Y2xlSWRzLnB1c2gobm9kZS5pZCk7XG4gICAgICBwYXJlbnRJZCA9IG51bGw7XG4gICAgfVxuXG4gICAgY29uc3Qgc2libGluZ3MgPSBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KHBhcmVudElkKSA/PyBbXTtcbiAgICBzaWJsaW5ncy5wdXNoKG5vZGUpO1xuICAgIGNoaWxkcmVuQnlQYXJlbnRJZC5zZXQocGFyZW50SWQsIHNpYmxpbmdzKTtcbiAgfVxuXG4gIGF0dGFjaENoaWxkcmVuKG51bGwsIDAsIGNoaWxkcmVuQnlQYXJlbnRJZCk7XG5cbiAgcmV0dXJuIHtcbiAgICByb290czogY2hpbGRyZW5CeVBhcmVudElkLmdldChudWxsKSA/PyBbXSxcbiAgICBvcnBoYW5JZHMsXG4gICAgY3ljbGVJZHNcbiAgfTtcbn1cblxuZnVuY3Rpb24gYXR0YWNoQ2hpbGRyZW4oXG4gIHBhcmVudElkOiBzdHJpbmcgfCBudWxsLFxuICBkZXB0aDogbnVtYmVyLFxuICBjaGlsZHJlbkJ5UGFyZW50SWQ6IE1hcDxzdHJpbmcgfCBudWxsLCBEaXJlY3RvcnlUcmVlTm9kZVtdPlxuKSB7XG4gIGNvbnN0IGNoaWxkcmVuID0gY2hpbGRyZW5CeVBhcmVudElkLmdldChwYXJlbnRJZCkgPz8gW107XG5cbiAgZm9yIChjb25zdCBjaGlsZCBvZiBjaGlsZHJlbikge1xuICAgIGNoaWxkLmRlcHRoID0gZGVwdGg7XG4gICAgY2hpbGQuY2hpbGRyZW4gPSBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KGNoaWxkLmlkKSA/PyBbXTtcbiAgICBhdHRhY2hDaGlsZHJlbihjaGlsZC5pZCwgZGVwdGggKyAxLCBjaGlsZHJlbkJ5UGFyZW50SWQpO1xuICB9XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZXNDeWNsZShcbiAgbm9kZUlkOiBzdHJpbmcsXG4gIHBhcmVudElkOiBzdHJpbmcsXG4gIG5vZGVCeUlkOiBNYXA8c3RyaW5nLCBEaXJlY3RvcnlUcmVlTm9kZT5cbikge1xuICBsZXQgY3VycmVudFBhcmVudElkOiBzdHJpbmcgfCBudWxsID0gcGFyZW50SWQ7XG4gIGNvbnN0IHZpc2l0ZWQgPSBuZXcgU2V0PHN0cmluZz4oKTtcblxuICB3aGlsZSAoY3VycmVudFBhcmVudElkKSB7XG4gICAgaWYgKGN1cnJlbnRQYXJlbnRJZCA9PT0gbm9kZUlkKSB7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9XG5cbiAgICBpZiAodmlzaXRlZC5oYXMoY3VycmVudFBhcmVudElkKSkge1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfVxuXG4gICAgdmlzaXRlZC5hZGQoY3VycmVudFBhcmVudElkKTtcbiAgICBjdXJyZW50UGFyZW50SWQgPSBub2RlQnlJZC5nZXQoY3VycmVudFBhcmVudElkKT8ucGFyZW50SWQgPz8gbnVsbDtcbiAgfVxuXG4gIHJldHVybiBmYWxzZTtcbn1cblxuZnVuY3Rpb24gY29tcGFyZVRyZWVOb2RlcyhsZWZ0OiBUcmVlTm9kZSwgcmlnaHQ6IFRyZWVOb2RlKSB7XG4gIGlmIChsZWZ0Lm9yZGVyICE9PSByaWdodC5vcmRlcikge1xuICAgIHJldHVybiBsZWZ0Lm9yZGVyIC0gcmlnaHQub3JkZXI7XG4gIH1cblxuICByZXR1cm4gbGVmdC5jcmVhdGVkQXQgLSByaWdodC5jcmVhdGVkQXQ7XG59XG4iLCJpbXBvcnQgdHlwZSB7IFRyZWVOb2RlIH0gZnJvbSBcIi4uL2NvcmUvdHlwZXNcIjtcblxuY29uc3Qgbm93ID0gRGF0ZS5ub3coKTtcblxuZXhwb3J0IGNvbnN0IGRlbW9Ob2RlczogVHJlZU5vZGVbXSA9IFtcbiAgY3JlYXRlRGVtb05vZGUoe1xuICAgIGlkOiBcImRlbW8tMVwiLFxuICAgIHRleHQ6IFwi5py65Zmo5a2m5Lmg5piv5LuA5LmI77yfXCIsXG4gICAgcGFyZW50SWQ6IG51bGwsXG4gICAgb3JkZXI6IDFcbiAgfSksXG4gIGNyZWF0ZURlbW9Ob2RlKHtcbiAgICBpZDogXCJkZW1vLTEtMVwiLFxuICAgIHRleHQ6IFwi55uR552j5a2m5Lmg5ZKM5peg55uR552j5a2m5Lmg5pyJ5LuA5LmI5Yy65Yir77yfXCIsXG4gICAgcGFyZW50SWQ6IFwiZGVtby0xXCIsXG4gICAgb3JkZXI6IDIsXG4gICAgcmVsYXRpb25Tb3VyY2U6IFwicnVsZVwiXG4gIH0pLFxuICBjcmVhdGVEZW1vTm9kZSh7XG4gICAgaWQ6IFwiZGVtby0xLTEtMVwiLFxuICAgIHRleHQ6IFwi6IO95LiN6IO955So55Sf5rS76YeM55qE5L6L5a2Q6Kej6YeK77yfXCIsXG4gICAgcGFyZW50SWQ6IFwiZGVtby0xLTFcIixcbiAgICBvcmRlcjogMyxcbiAgICByZWxhdGlvblNvdXJjZTogXCJydWxlXCJcbiAgfSksXG4gIGNyZWF0ZURlbW9Ob2RlKHtcbiAgICBpZDogXCJkZW1vLTEtMlwiLFxuICAgIHRleHQ6IFwi5qKv5bqm5LiL6ZmN5oCO5LmI55CG6Kej77yfXCIsXG4gICAgcGFyZW50SWQ6IFwiZGVtby0xXCIsXG4gICAgb3JkZXI6IDQsXG4gICAgcmVsYXRpb25Tb3VyY2U6IFwiYWRhcHRlclwiXG4gIH0pLFxuICBjcmVhdGVEZW1vTm9kZSh7XG4gICAgaWQ6IFwiZGVtby0yXCIsXG4gICAgdGV4dDogXCLluK7miJHmorPnkIbov5nnr4forrrmlofnmoTnoJTnqbbpl67pophcIixcbiAgICBwYXJlbnRJZDogbnVsbCxcbiAgICBvcmRlcjogNVxuICB9KSxcbiAgY3JlYXRlRGVtb05vZGUoe1xuICAgIGlkOiBcImRlbW8tMi0xXCIsXG4gICAgdGV4dDogXCLmlrnms5Xpg6jliIblhbfkvZPliJvmlrDlnKjlk6rph4zvvJ9cIixcbiAgICBwYXJlbnRJZDogXCJkZW1vLTJcIixcbiAgICBvcmRlcjogNixcbiAgICByZWxhdGlvblNvdXJjZTogXCJhZGFwdGVyXCJcbiAgfSksXG4gIGNyZWF0ZURlbW9Ob2RlKHtcbiAgICBpZDogXCJkZW1vLTItMlwiLFxuICAgIHRleHQ6IFwi5a6e6aqM6K6+6K6h5pyJ5rKh5pyJ5piO5pi+57y66Zm377yfXCIsXG4gICAgcGFyZW50SWQ6IFwiZGVtby0yXCIsXG4gICAgb3JkZXI6IDcsXG4gICAgcmVsYXRpb25Tb3VyY2U6IFwicnVsZVwiXG4gIH0pXG5dO1xuXG5mdW5jdGlvbiBjcmVhdGVEZW1vTm9kZShcbiAgbm9kZTogUGljazxUcmVlTm9kZSwgXCJpZFwiIHwgXCJ0ZXh0XCIgfCBcInBhcmVudElkXCIgfCBcIm9yZGVyXCI+ICYgUGFydGlhbDxUcmVlTm9kZT5cbik6IFRyZWVOb2RlIHtcbiAgcmV0dXJuIHtcbiAgICBpZDogbm9kZS5pZCxcbiAgICBwbGF0Zm9ybTogXCJkb3ViYW9cIixcbiAgICBjb252ZXJzYXRpb25JZDogXCJkZW1vLWNvbnZlcnNhdGlvblwiLFxuICAgIHRleHQ6IG5vZGUudGV4dCxcbiAgICB0ZXh0SGFzaDogYGhhc2gtJHtub2RlLmlkfWAsXG4gICAgcGFyZW50SWQ6IG5vZGUucGFyZW50SWQsXG4gICAgb3JkZXI6IG5vZGUub3JkZXIsXG4gICAgcmVsYXRpb25Tb3VyY2U6IG5vZGUucmVsYXRpb25Tb3VyY2UgPz8gXCJhZGFwdGVyXCIsXG4gICAgY29sbGFwc2VkOiBub2RlLmNvbGxhcHNlZCA/PyBmYWxzZSxcbiAgICBjcmVhdGVkQXQ6IG5vdyArIG5vZGUub3JkZXIsXG4gICAgdXBkYXRlZEF0OiBub3cgKyBub2RlLm9yZGVyLFxuICAgIHNvdXJjZU1lc3NhZ2VJZDogbm9kZS5zb3VyY2VNZXNzYWdlSWQgPz8gbm9kZS5pZCxcbiAgICBzb3VyY2VJZFR5cGU6IG5vZGUuc291cmNlSWRUeXBlID8/IFwiZGF0YS1tc2ctaWRcIlxuICB9O1xufVxuIiwiaW1wb3J0IHsgYnVpbGREaXJlY3RvcnlUcmVlLCB0eXBlIERpcmVjdG9yeVRyZWVOb2RlIH0gZnJvbSBcIi4uL2NvcmUvdHJlZVwiO1xuaW1wb3J0IHsgZGVtb05vZGVzIH0gZnJvbSBcIi4uL21vY2svZGVtby1ub2Rlc1wiO1xuaW1wb3J0IHNpZGViYXJTdHlsZXMgZnJvbSBcIi4vc2lkZWJhci5jc3M/cmF3XCI7XG5pbXBvcnQgc2lkZWJhclRlbXBsYXRlIGZyb20gXCIuL3NpZGViYXIuaHRtbD9yYXdcIjtcblxuY29uc3QgU0lERUJBUl9IT1NUX0lEID0gXCJhaS1jYXRhbG9ndWUtc2lkZWJhci1ob3N0XCI7XG5cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTaWRlYmFyKCkge1xuICBpZiAoZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoU0lERUJBUl9IT1NUX0lEKSkge1xuICAgIHJldHVybjtcbiAgfVxuXG4gIGNvbnN0IGhvc3QgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiZGl2XCIpO1xuICBob3N0LmlkID0gU0lERUJBUl9IT1NUX0lEO1xuICBkb2N1bWVudC5kb2N1bWVudEVsZW1lbnQuYXBwZW5kKGhvc3QpO1xuXG4gIGNvbnN0IHNoYWRvdyA9IGhvc3QuYXR0YWNoU2hhZG93KHsgbW9kZTogXCJvcGVuXCIgfSk7XG4gIHNoYWRvdy5hcHBlbmQoY3JlYXRlU3R5bGUoKSwgY3JlYXRlU2hlbGwoKSk7XG4gIHJlbmRlckRlbW9UcmVlKHNoYWRvdyk7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZVNoZWxsKCkge1xuICBjb25zdCB0ZW1wbGF0ZSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJ0ZW1wbGF0ZVwiKTtcbiAgdGVtcGxhdGUuaW5uZXJIVE1MID0gc2lkZWJhclRlbXBsYXRlLnRyaW0oKTtcbiAgcmV0dXJuIHRlbXBsYXRlLmNvbnRlbnQuY2xvbmVOb2RlKHRydWUpO1xufVxuXG5mdW5jdGlvbiBjcmVhdGVTdHlsZSgpIHtcbiAgY29uc3Qgc3R5bGUgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3R5bGVcIik7XG4gIHN0eWxlLnRleHRDb250ZW50ID0gc2lkZWJhclN0eWxlcztcbiAgcmV0dXJuIHN0eWxlO1xufVxuXG5mdW5jdGlvbiByZW5kZXJEZW1vVHJlZShyb290OiBTaGFkb3dSb290KSB7XG4gIGNvbnN0IHRyZWVDb250YWluZXIgPSByb290LnF1ZXJ5U2VsZWN0b3IoXCIudHJlZVwiKTtcblxuICBpZiAoISh0cmVlQ29udGFpbmVyIGluc3RhbmNlb2YgSFRNTEVsZW1lbnQpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgeyByb290cyB9ID0gYnVpbGREaXJlY3RvcnlUcmVlKGRlbW9Ob2Rlcyk7XG4gIHRyZWVDb250YWluZXIucmVwbGFjZUNoaWxkcmVuKC4uLnJvb3RzLm1hcCgobm9kZSkgPT4gcmVuZGVyVHJlZU5vZGUobm9kZSkpKTtcbn1cblxuZnVuY3Rpb24gcmVuZGVyVHJlZU5vZGUobm9kZTogRGlyZWN0b3J5VHJlZU5vZGUpIHtcbiAgY29uc3QgaXRlbSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJzZWN0aW9uXCIpO1xuICBpdGVtLmNsYXNzTmFtZSA9IFwidHJlZS1ub2RlXCI7XG4gIGl0ZW0uc3R5bGUuc2V0UHJvcGVydHkoXCItLWRlcHRoXCIsIFN0cmluZyhub2RlLmRlcHRoKSk7XG5cbiAgY29uc3QgYnV0dG9uID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcImJ1dHRvblwiKTtcbiAgYnV0dG9uLmNsYXNzTmFtZSA9IFwidHJlZS1ub2RlLWJ1dHRvblwiO1xuICBidXR0b24udHlwZSA9IFwiYnV0dG9uXCI7XG4gIGJ1dHRvbi5kYXRhc2V0Lm5vZGVJZCA9IG5vZGUuaWQ7XG4gIGJ1dHRvbi50aXRsZSA9IG5vZGUudGV4dDtcblxuICBjb25zdCBtYXJrZXIgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3BhblwiKTtcbiAgbWFya2VyLmNsYXNzTmFtZSA9IFwidHJlZS1ub2RlLW1hcmtlclwiO1xuICBtYXJrZXIudGV4dENvbnRlbnQgPSBub2RlLmNoaWxkcmVuLmxlbmd0aCA+IDAgPyBcIuKWvlwiIDogXCJcIjtcblxuICBjb25zdCB0ZXh0ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInNwYW5cIik7XG4gIHRleHQuY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGUtdGV4dFwiO1xuICB0ZXh0LnRleHRDb250ZW50ID0gbm9kZS50ZXh0O1xuXG4gIGJ1dHRvbi5hcHBlbmQobWFya2VyLCB0ZXh0KTtcbiAgYnV0dG9uLmFkZEV2ZW50TGlzdGVuZXIoXCJjbGlja1wiLCAoKSA9PiB7XG4gICAgbWFya0FjdGl2ZU5vZGUoYnV0dG9uKTtcbiAgfSk7XG5cbiAgaXRlbS5hcHBlbmQoYnV0dG9uKTtcblxuICBpZiAoIW5vZGUuY29sbGFwc2VkICYmIG5vZGUuY2hpbGRyZW4ubGVuZ3RoID4gMCkge1xuICAgIGNvbnN0IGNoaWxkcmVuID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcImRpdlwiKTtcbiAgICBjaGlsZHJlbi5jbGFzc05hbWUgPSBcInRyZWUtbm9kZS1jaGlsZHJlblwiO1xuICAgIGNoaWxkcmVuLmFwcGVuZCguLi5ub2RlLmNoaWxkcmVuLm1hcCgoY2hpbGQpID0+IHJlbmRlclRyZWVOb2RlKGNoaWxkKSkpO1xuICAgIGl0ZW0uYXBwZW5kKGNoaWxkcmVuKTtcbiAgfVxuXG4gIHJldHVybiBpdGVtO1xufVxuXG5mdW5jdGlvbiBtYXJrQWN0aXZlTm9kZShidXR0b246IEhUTUxCdXR0b25FbGVtZW50KSB7XG4gIGNvbnN0IHJvb3QgPSBidXR0b24uZ2V0Um9vdE5vZGUoKTtcblxuICBpZiAoIShyb290IGluc3RhbmNlb2YgU2hhZG93Um9vdCkpIHtcbiAgICByZXR1cm47XG4gIH1cblxuICByb290LnF1ZXJ5U2VsZWN0b3JBbGwoXCIudHJlZS1ub2RlLWJ1dHRvbi5pcy1hY3RpdmVcIikuZm9yRWFjaCgoYWN0aXZlQnV0dG9uKSA9PiB7XG4gICAgYWN0aXZlQnV0dG9uLmNsYXNzTGlzdC5yZW1vdmUoXCJpcy1hY3RpdmVcIik7XG4gIH0pO1xuICBidXR0b24uY2xhc3NMaXN0LmFkZChcImlzLWFjdGl2ZVwiKTtcbn1cbiIsImltcG9ydCB7IGNyZWF0ZVNpZGViYXIgfSBmcm9tIFwiLi4vc3JjL3VpL3NpZGViYXJcIjtcblxuZXhwb3J0IGRlZmF1bHQgZGVmaW5lQ29udGVudFNjcmlwdCh7XG4gIG1hdGNoZXM6IFtcbiAgICBcImh0dHBzOi8vd3d3LmRvdWJhby5jb20vKlwiLFxuICAgIFwiaHR0cHM6Ly9jaGF0Z3B0LmNvbS8qXCIsXG4gICAgXCJodHRwczovL2NoYXQub3BlbmFpLmNvbS8qXCJcbiAgXSxcbiAgbWFpbigpIHtcbiAgICBjcmVhdGVTaWRlYmFyKCk7XG4gIH1cbn0pO1xuIiwiLy8jcmVnaW9uIHNyYy91dGlscy9pbnRlcm5hbC9sb2dnZXIudHNcbmZ1bmN0aW9uIHByaW50KG1ldGhvZCwgLi4uYXJncykge1xuXHRpZiAoaW1wb3J0Lm1ldGEuZW52Lk1PREUgPT09IFwicHJvZHVjdGlvblwiKSByZXR1cm47XG5cdGlmICh0eXBlb2YgYXJnc1swXSA9PT0gXCJzdHJpbmdcIikgbWV0aG9kKGBbd3h0XSAke2FyZ3Muc2hpZnQoKX1gLCAuLi5hcmdzKTtcblx0ZWxzZSBtZXRob2QoXCJbd3h0XVwiLCAuLi5hcmdzKTtcbn1cbi8qKiBXcmFwcGVyIGFyb3VuZCBgY29uc29sZWAgd2l0aCBhIFwiW3d4dF1cIiBwcmVmaXggKi9cbmNvbnN0IGxvZ2dlciA9IHtcblx0ZGVidWc6ICguLi5hcmdzKSA9PiBwcmludChjb25zb2xlLmRlYnVnLCAuLi5hcmdzKSxcblx0bG9nOiAoLi4uYXJncykgPT4gcHJpbnQoY29uc29sZS5sb2csIC4uLmFyZ3MpLFxuXHR3YXJuOiAoLi4uYXJncykgPT4gcHJpbnQoY29uc29sZS53YXJuLCAuLi5hcmdzKSxcblx0ZXJyb3I6ICguLi5hcmdzKSA9PiBwcmludChjb25zb2xlLmVycm9yLCAuLi5hcmdzKVxufTtcbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgbG9nZ2VyIH07XG4iLCIvLyAjcmVnaW9uIHNuaXBwZXRcbmV4cG9ydCBjb25zdCBicm93c2VyID0gZ2xvYmFsVGhpcy5icm93c2VyPy5ydW50aW1lPy5pZFxuICA/IGdsb2JhbFRoaXMuYnJvd3NlclxuICA6IGdsb2JhbFRoaXMuY2hyb21lO1xuLy8gI2VuZHJlZ2lvbiBzbmlwcGV0XG4iLCJpbXBvcnQgeyBicm93c2VyIGFzIGJyb3dzZXIkMSB9IGZyb20gXCJAd3h0LWRldi9icm93c2VyXCI7XG4vLyNyZWdpb24gc3JjL2Jyb3dzZXIudHNcbi8qKlxuKiBDb250YWlucyB0aGUgYGJyb3dzZXJgIGV4cG9ydCB3aGljaCB5b3Ugc2hvdWxkIHVzZSB0byBhY2Nlc3MgdGhlIGV4dGVuc2lvblxuKiBBUElzIGluIHlvdXIgcHJvamVjdDpcbipcbiogYGBgdHNcbiogaW1wb3J0IHsgYnJvd3NlciB9IGZyb20gJ3d4dC9icm93c2VyJztcbipcbiogYnJvd3Nlci5ydW50aW1lLm9uSW5zdGFsbGVkLmFkZExpc3RlbmVyKCgpID0+IHtcbiogICAvLyAuLi5cbiogfSk7XG4qIGBgYFxuKlxuKiBAbW9kdWxlIHd4dC9icm93c2VyXG4qL1xuY29uc3QgYnJvd3NlciA9IGJyb3dzZXIkMTtcbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgYnJvd3NlciB9O1xuIiwiaW1wb3J0IHsgYnJvd3NlciB9IGZyb20gXCJ3eHQvYnJvd3NlclwiO1xuLy8jcmVnaW9uIHNyYy91dGlscy9pbnRlcm5hbC9jdXN0b20tZXZlbnRzLnRzXG52YXIgV3h0TG9jYXRpb25DaGFuZ2VFdmVudCA9IGNsYXNzIFd4dExvY2F0aW9uQ2hhbmdlRXZlbnQgZXh0ZW5kcyBFdmVudCB7XG5cdHN0YXRpYyBFVkVOVF9OQU1FID0gZ2V0VW5pcXVlRXZlbnROYW1lKFwid3h0OmxvY2F0aW9uY2hhbmdlXCIpO1xuXHRjb25zdHJ1Y3RvcihuZXdVcmwsIG9sZFVybCkge1xuXHRcdHN1cGVyKFd4dExvY2F0aW9uQ2hhbmdlRXZlbnQuRVZFTlRfTkFNRSwge30pO1xuXHRcdHRoaXMubmV3VXJsID0gbmV3VXJsO1xuXHRcdHRoaXMub2xkVXJsID0gb2xkVXJsO1xuXHR9XG59O1xuLyoqXG4qIFJldHVybnMgYW4gZXZlbnQgbmFtZSB1bmlxdWUgdG8gdGhlIGV4dGVuc2lvbiBhbmQgY29udGVudCBzY3JpcHQgdGhhdCdzXG4qIHJ1bm5pbmcuXG4qL1xuZnVuY3Rpb24gZ2V0VW5pcXVlRXZlbnROYW1lKGV2ZW50TmFtZSkge1xuXHRyZXR1cm4gYCR7YnJvd3Nlcj8ucnVudGltZT8uaWR9OiR7aW1wb3J0Lm1ldGEuZW52LkVOVFJZUE9JTlR9OiR7ZXZlbnROYW1lfWA7XG59XG4vLyNlbmRyZWdpb25cbmV4cG9ydCB7IFd4dExvY2F0aW9uQ2hhbmdlRXZlbnQsIGdldFVuaXF1ZUV2ZW50TmFtZSB9O1xuIiwiaW1wb3J0IHsgV3h0TG9jYXRpb25DaGFuZ2VFdmVudCB9IGZyb20gXCIuL2N1c3RvbS1ldmVudHMubWpzXCI7XG4vLyNyZWdpb24gc3JjL3V0aWxzL2ludGVybmFsL2xvY2F0aW9uLXdhdGNoZXIudHNcbmNvbnN0IHN1cHBvcnRzTmF2aWdhdGlvbkFwaSA9IHR5cGVvZiBnbG9iYWxUaGlzLm5hdmlnYXRpb24/LmFkZEV2ZW50TGlzdGVuZXIgPT09IFwiZnVuY3Rpb25cIjtcbi8qKlxuKiBDcmVhdGUgYSB1dGlsIHRoYXQgd2F0Y2hlcyBmb3IgVVJMIGNoYW5nZXMsIGRpc3BhdGNoaW5nIHRoZSBjdXN0b20gZXZlbnQgd2hlblxuKiBkZXRlY3RlZC4gU3RvcHMgd2F0Y2hpbmcgd2hlbiBjb250ZW50IHNjcmlwdCBpcyBpbnZhbGlkYXRlZC4gVXNlcyBOYXZpZ2F0aW9uXG4qIEFQSSB3aGVuIGF2YWlsYWJsZSwgb3RoZXJ3aXNlIGZhbGxzIGJhY2sgdG8gcG9sbGluZy5cbiovXG5mdW5jdGlvbiBjcmVhdGVMb2NhdGlvbldhdGNoZXIoY3R4KSB7XG5cdGxldCBsYXN0VXJsO1xuXHRsZXQgd2F0Y2hpbmcgPSBmYWxzZTtcblx0cmV0dXJuIHsgcnVuKCkge1xuXHRcdGlmICh3YXRjaGluZykgcmV0dXJuO1xuXHRcdHdhdGNoaW5nID0gdHJ1ZTtcblx0XHRsYXN0VXJsID0gbmV3IFVSTChsb2NhdGlvbi5ocmVmKTtcblx0XHRpZiAoc3VwcG9ydHNOYXZpZ2F0aW9uQXBpKSBnbG9iYWxUaGlzLm5hdmlnYXRpb24uYWRkRXZlbnRMaXN0ZW5lcihcIm5hdmlnYXRlXCIsIChldmVudCkgPT4ge1xuXHRcdFx0Y29uc3QgbmV3VXJsID0gbmV3IFVSTChldmVudC5kZXN0aW5hdGlvbi51cmwpO1xuXHRcdFx0aWYgKG5ld1VybC5ocmVmID09PSBsYXN0VXJsLmhyZWYpIHJldHVybjtcblx0XHRcdHdpbmRvdy5kaXNwYXRjaEV2ZW50KG5ldyBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50KG5ld1VybCwgbGFzdFVybCkpO1xuXHRcdFx0bGFzdFVybCA9IG5ld1VybDtcblx0XHR9LCB7IHNpZ25hbDogY3R4LnNpZ25hbCB9KTtcblx0XHRlbHNlIGN0eC5zZXRJbnRlcnZhbCgoKSA9PiB7XG5cdFx0XHRjb25zdCBuZXdVcmwgPSBuZXcgVVJMKGxvY2F0aW9uLmhyZWYpO1xuXHRcdFx0aWYgKG5ld1VybC5ocmVmICE9PSBsYXN0VXJsLmhyZWYpIHtcblx0XHRcdFx0d2luZG93LmRpc3BhdGNoRXZlbnQobmV3IFd4dExvY2F0aW9uQ2hhbmdlRXZlbnQobmV3VXJsLCBsYXN0VXJsKSk7XG5cdFx0XHRcdGxhc3RVcmwgPSBuZXdVcmw7XG5cdFx0XHR9XG5cdFx0fSwgMWUzKTtcblx0fSB9O1xufVxuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBjcmVhdGVMb2NhdGlvbldhdGNoZXIgfTtcbiIsImltcG9ydCB7IGxvZ2dlciB9IGZyb20gXCIuL2ludGVybmFsL2xvZ2dlci5tanNcIjtcbmltcG9ydCB7IGdldFVuaXF1ZUV2ZW50TmFtZSB9IGZyb20gXCIuL2ludGVybmFsL2N1c3RvbS1ldmVudHMubWpzXCI7XG5pbXBvcnQgeyBjcmVhdGVMb2NhdGlvbldhdGNoZXIgfSBmcm9tIFwiLi9pbnRlcm5hbC9sb2NhdGlvbi13YXRjaGVyLm1qc1wiO1xuaW1wb3J0IHsgYnJvd3NlciB9IGZyb20gXCJ3eHQvYnJvd3NlclwiO1xuLy8jcmVnaW9uIHNyYy91dGlscy9jb250ZW50LXNjcmlwdC1jb250ZXh0LnRzXG4vKipcbiogSW1wbGVtZW50c1xuKiBbYEFib3J0Q29udHJvbGxlcmBdKGh0dHBzOi8vZGV2ZWxvcGVyLm1vemlsbGEub3JnL2VuLVVTL2RvY3MvV2ViL0FQSS9BYm9ydENvbnRyb2xsZXIpLlxuKiBVc2VkIHRvIGRldGVjdCBhbmQgc3RvcCBjb250ZW50IHNjcmlwdCBjb2RlIHdoZW4gdGhlIHNjcmlwdCBpcyBpbnZhbGlkYXRlZC5cbipcbiogSXQgYWxzbyBwcm92aWRlcyBzZXZlcmFsIHV0aWxpdGllcyBsaWtlIGBjdHguc2V0VGltZW91dGAgYW5kXG4qIGBjdHguc2V0SW50ZXJ2YWxgIHRoYXQgc2hvdWxkIGJlIHVzZWQgaW4gY29udGVudCBzY3JpcHRzIGluc3RlYWQgb2ZcbiogYHdpbmRvdy5zZXRUaW1lb3V0YCBvciBgd2luZG93LnNldEludGVydmFsYC5cbipcbiogVG8gY3JlYXRlIGNvbnRleHQgZm9yIHRlc3RpbmcsIHlvdSBjYW4gdXNlIHRoZSBjbGFzcydzIGNvbnN0cnVjdG9yOlxuKlxuKiBgYGB0c1xuKiBpbXBvcnQgeyBDb250ZW50U2NyaXB0Q29udGV4dCB9IGZyb20gJ3d4dC91dGlscy9jb250ZW50LXNjcmlwdHMtY29udGV4dCc7XG4qXG4qIHRlc3QoJ3N0b3JhZ2UgbGlzdGVuZXIgc2hvdWxkIGJlIHJlbW92ZWQgd2hlbiBjb250ZXh0IGlzIGludmFsaWRhdGVkJywgKCkgPT4ge1xuKiAgIGNvbnN0IGN0eCA9IG5ldyBDb250ZW50U2NyaXB0Q29udGV4dCgndGVzdCcpO1xuKiAgIGNvbnN0IGl0ZW0gPSBzdG9yYWdlLmRlZmluZUl0ZW0oJ2xvY2FsOmNvdW50JywgeyBkZWZhdWx0VmFsdWU6IDAgfSk7XG4qICAgY29uc3Qgd2F0Y2hlciA9IHZpLmZuKCk7XG4qXG4qICAgY29uc3QgdW53YXRjaCA9IGl0ZW0ud2F0Y2god2F0Y2hlcik7XG4qICAgY3R4Lm9uSW52YWxpZGF0ZWQodW53YXRjaCk7IC8vIExpc3RlbiBmb3IgaW52YWxpZGF0ZSBoZXJlXG4qXG4qICAgYXdhaXQgaXRlbS5zZXRWYWx1ZSgxKTtcbiogICBleHBlY3Qod2F0Y2hlcikudG9CZUNhbGxlZFRpbWVzKDEpO1xuKiAgIGV4cGVjdCh3YXRjaGVyKS50b0JlQ2FsbGVkV2l0aCgxLCAwKTtcbipcbiogICBjdHgubm90aWZ5SW52YWxpZGF0ZWQoKTsgLy8gVXNlIHRoaXMgZnVuY3Rpb24gdG8gaW52YWxpZGF0ZSB0aGUgY29udGV4dFxuKiAgIGF3YWl0IGl0ZW0uc2V0VmFsdWUoMik7XG4qICAgZXhwZWN0KHdhdGNoZXIpLnRvQmVDYWxsZWRUaW1lcygxKTtcbiogfSk7XG4qIGBgYFxuKi9cbnZhciBDb250ZW50U2NyaXB0Q29udGV4dCA9IGNsYXNzIENvbnRlbnRTY3JpcHRDb250ZXh0IHtcblx0c3RhdGljIFNDUklQVF9TVEFSVEVEX01FU1NBR0VfVFlQRSA9IGdldFVuaXF1ZUV2ZW50TmFtZShcInd4dDpjb250ZW50LXNjcmlwdC1zdGFydGVkXCIpO1xuXHRpZDtcblx0YWJvcnRDb250cm9sbGVyO1xuXHRsb2NhdGlvbldhdGNoZXIgPSBjcmVhdGVMb2NhdGlvbldhdGNoZXIodGhpcyk7XG5cdGNvbnN0cnVjdG9yKGNvbnRlbnRTY3JpcHROYW1lLCBvcHRpb25zKSB7XG5cdFx0dGhpcy5jb250ZW50U2NyaXB0TmFtZSA9IGNvbnRlbnRTY3JpcHROYW1lO1xuXHRcdHRoaXMub3B0aW9ucyA9IG9wdGlvbnM7XG5cdFx0dGhpcy5pZCA9IE1hdGgucmFuZG9tKCkudG9TdHJpbmcoMzYpLnNsaWNlKDIpO1xuXHRcdHRoaXMuYWJvcnRDb250cm9sbGVyID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuXHRcdHRoaXMuc3RvcE9sZFNjcmlwdHMoKTtcblx0XHR0aGlzLmxpc3RlbkZvck5ld2VyU2NyaXB0cygpO1xuXHR9XG5cdGdldCBzaWduYWwoKSB7XG5cdFx0cmV0dXJuIHRoaXMuYWJvcnRDb250cm9sbGVyLnNpZ25hbDtcblx0fVxuXHRhYm9ydChyZWFzb24pIHtcblx0XHRyZXR1cm4gdGhpcy5hYm9ydENvbnRyb2xsZXIuYWJvcnQocmVhc29uKTtcblx0fVxuXHRnZXQgaXNJbnZhbGlkKCkge1xuXHRcdGlmIChicm93c2VyLnJ1bnRpbWU/LmlkID09IG51bGwpIHRoaXMubm90aWZ5SW52YWxpZGF0ZWQoKTtcblx0XHRyZXR1cm4gdGhpcy5zaWduYWwuYWJvcnRlZDtcblx0fVxuXHRnZXQgaXNWYWxpZCgpIHtcblx0XHRyZXR1cm4gIXRoaXMuaXNJbnZhbGlkO1xuXHR9XG5cdC8qKlxuXHQqIEFkZCBhIGxpc3RlbmVyIHRoYXQgaXMgY2FsbGVkIHdoZW4gdGhlIGNvbnRlbnQgc2NyaXB0J3MgY29udGV4dCBpc1xuXHQqIGludmFsaWRhdGVkLlxuXHQqXG5cdCogQGV4YW1wbGVcblx0KiAgIGJyb3dzZXIucnVudGltZS5vbk1lc3NhZ2UuYWRkTGlzdGVuZXIoY2IpO1xuXHQqICAgY29uc3QgcmVtb3ZlSW52YWxpZGF0ZWRMaXN0ZW5lciA9IGN0eC5vbkludmFsaWRhdGVkKCgpID0+IHtcblx0KiAgICAgYnJvd3Nlci5ydW50aW1lLm9uTWVzc2FnZS5yZW1vdmVMaXN0ZW5lcihjYik7XG5cdCogICB9KTtcblx0KiAgIC8vIC4uLlxuXHQqICAgcmVtb3ZlSW52YWxpZGF0ZWRMaXN0ZW5lcigpO1xuXHQqXG5cdCogQHJldHVybnMgQSBmdW5jdGlvbiB0byByZW1vdmUgdGhlIGxpc3RlbmVyLlxuXHQqL1xuXHRvbkludmFsaWRhdGVkKGNiKSB7XG5cdFx0dGhpcy5zaWduYWwuYWRkRXZlbnRMaXN0ZW5lcihcImFib3J0XCIsIGNiKTtcblx0XHRyZXR1cm4gKCkgPT4gdGhpcy5zaWduYWwucmVtb3ZlRXZlbnRMaXN0ZW5lcihcImFib3J0XCIsIGNiKTtcblx0fVxuXHQvKipcblx0KiBSZXR1cm4gYSBwcm9taXNlIHRoYXQgbmV2ZXIgcmVzb2x2ZXMuIFVzZWZ1bCBpZiB5b3UgaGF2ZSBhbiBhc3luYyBmdW5jdGlvblxuXHQqIHRoYXQgc2hvdWxkbid0IHJ1biBhZnRlciB0aGUgY29udGV4dCBpcyBleHBpcmVkLlxuXHQqXG5cdCogQGV4YW1wbGVcblx0KiAgIGNvbnN0IGdldFZhbHVlRnJvbVN0b3JhZ2UgPSBhc3luYyAoKSA9PiB7XG5cdCogICAgIGlmIChjdHguaXNJbnZhbGlkKSByZXR1cm4gY3R4LmJsb2NrKCk7XG5cdCpcblx0KiAgICAgLy8gLi4uXG5cdCogICB9O1xuXHQqL1xuXHRibG9jaygpIHtcblx0XHRyZXR1cm4gbmV3IFByb21pc2UoKCkgPT4ge30pO1xuXHR9XG5cdC8qKlxuXHQqIFdyYXBwZXIgYXJvdW5kIGB3aW5kb3cuc2V0SW50ZXJ2YWxgIHRoYXQgYXV0b21hdGljYWxseSBjbGVhcnMgdGhlIGludGVydmFsXG5cdCogd2hlbiBpbnZhbGlkYXRlZC5cblx0KlxuXHQqIEludGVydmFscyBjYW4gYmUgY2xlYXJlZCBieSBjYWxsaW5nIHRoZSBub3JtYWwgYGNsZWFySW50ZXJ2YWxgIGZ1bmN0aW9uLlxuXHQqL1xuXHRzZXRJbnRlcnZhbChoYW5kbGVyLCB0aW1lb3V0KSB7XG5cdFx0Y29uc3QgaWQgPSBzZXRJbnRlcnZhbCgoKSA9PiB7XG5cdFx0XHRpZiAodGhpcy5pc1ZhbGlkKSBoYW5kbGVyKCk7XG5cdFx0fSwgdGltZW91dCk7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGNsZWFySW50ZXJ2YWwoaWQpKTtcblx0XHRyZXR1cm4gaWQ7XG5cdH1cblx0LyoqXG5cdCogV3JhcHBlciBhcm91bmQgYHdpbmRvdy5zZXRUaW1lb3V0YCB0aGF0IGF1dG9tYXRpY2FsbHkgY2xlYXJzIHRoZSBpbnRlcnZhbFxuXHQqIHdoZW4gaW52YWxpZGF0ZWQuXG5cdCpcblx0KiBUaW1lb3V0cyBjYW4gYmUgY2xlYXJlZCBieSBjYWxsaW5nIHRoZSBub3JtYWwgYHNldFRpbWVvdXRgIGZ1bmN0aW9uLlxuXHQqL1xuXHRzZXRUaW1lb3V0KGhhbmRsZXIsIHRpbWVvdXQpIHtcblx0XHRjb25zdCBpZCA9IHNldFRpbWVvdXQoKCkgPT4ge1xuXHRcdFx0aWYgKHRoaXMuaXNWYWxpZCkgaGFuZGxlcigpO1xuXHRcdH0sIHRpbWVvdXQpO1xuXHRcdHRoaXMub25JbnZhbGlkYXRlZCgoKSA9PiBjbGVhclRpbWVvdXQoaWQpKTtcblx0XHRyZXR1cm4gaWQ7XG5cdH1cblx0LyoqXG5cdCogV3JhcHBlciBhcm91bmQgYHdpbmRvdy5yZXF1ZXN0QW5pbWF0aW9uRnJhbWVgIHRoYXQgYXV0b21hdGljYWxseSBjYW5jZWxzXG5cdCogdGhlIHJlcXVlc3Qgd2hlbiBpbnZhbGlkYXRlZC5cblx0KlxuXHQqIENhbGxiYWNrcyBjYW4gYmUgY2FuY2VsZWQgYnkgY2FsbGluZyB0aGUgbm9ybWFsIGBjYW5jZWxBbmltYXRpb25GcmFtZWBcblx0KiBmdW5jdGlvbi5cblx0Ki9cblx0cmVxdWVzdEFuaW1hdGlvbkZyYW1lKGNhbGxiYWNrKSB7XG5cdFx0Y29uc3QgaWQgPSByZXF1ZXN0QW5pbWF0aW9uRnJhbWUoKC4uLmFyZ3MpID0+IHtcblx0XHRcdGlmICh0aGlzLmlzVmFsaWQpIGNhbGxiYWNrKC4uLmFyZ3MpO1xuXHRcdH0pO1xuXHRcdHRoaXMub25JbnZhbGlkYXRlZCgoKSA9PiBjYW5jZWxBbmltYXRpb25GcmFtZShpZCkpO1xuXHRcdHJldHVybiBpZDtcblx0fVxuXHQvKipcblx0KiBXcmFwcGVyIGFyb3VuZCBgd2luZG93LnJlcXVlc3RJZGxlQ2FsbGJhY2tgIHRoYXQgYXV0b21hdGljYWxseSBjYW5jZWxzIHRoZVxuXHQqIHJlcXVlc3Qgd2hlbiBpbnZhbGlkYXRlZC5cblx0KlxuXHQqIENhbGxiYWNrcyBjYW4gYmUgY2FuY2VsZWQgYnkgY2FsbGluZyB0aGUgbm9ybWFsIGBjYW5jZWxJZGxlQ2FsbGJhY2tgXG5cdCogZnVuY3Rpb24uXG5cdCovXG5cdHJlcXVlc3RJZGxlQ2FsbGJhY2soY2FsbGJhY2ssIG9wdGlvbnMpIHtcblx0XHRjb25zdCBpZCA9IHJlcXVlc3RJZGxlQ2FsbGJhY2soKC4uLmFyZ3MpID0+IHtcblx0XHRcdGlmICghdGhpcy5zaWduYWwuYWJvcnRlZCkgY2FsbGJhY2soLi4uYXJncyk7XG5cdFx0fSwgb3B0aW9ucyk7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGNhbmNlbElkbGVDYWxsYmFjayhpZCkpO1xuXHRcdHJldHVybiBpZDtcblx0fVxuXHRhZGRFdmVudExpc3RlbmVyKHRhcmdldCwgdHlwZSwgaGFuZGxlciwgb3B0aW9ucykge1xuXHRcdGlmICh0eXBlID09PSBcInd4dDpsb2NhdGlvbmNoYW5nZVwiKSB7XG5cdFx0XHRpZiAodGhpcy5pc1ZhbGlkKSB0aGlzLmxvY2F0aW9uV2F0Y2hlci5ydW4oKTtcblx0XHR9XG5cdFx0dGFyZ2V0LmFkZEV2ZW50TGlzdGVuZXI/Lih0eXBlLnN0YXJ0c1dpdGgoXCJ3eHQ6XCIpID8gZ2V0VW5pcXVlRXZlbnROYW1lKHR5cGUpIDogdHlwZSwgaGFuZGxlciwge1xuXHRcdFx0Li4ub3B0aW9ucyxcblx0XHRcdHNpZ25hbDogdGhpcy5zaWduYWxcblx0XHR9KTtcblx0fVxuXHQvKipcblx0KiBAaW50ZXJuYWxcblx0KiBBYm9ydCB0aGUgYWJvcnQgY29udHJvbGxlciBhbmQgZXhlY3V0ZSBhbGwgYG9uSW52YWxpZGF0ZWRgIGxpc3RlbmVycy5cblx0Ki9cblx0bm90aWZ5SW52YWxpZGF0ZWQoKSB7XG5cdFx0dGhpcy5hYm9ydChcIkNvbnRlbnQgc2NyaXB0IGNvbnRleHQgaW52YWxpZGF0ZWRcIik7XG5cdFx0bG9nZ2VyLmRlYnVnKGBDb250ZW50IHNjcmlwdCBcIiR7dGhpcy5jb250ZW50U2NyaXB0TmFtZX1cIiBjb250ZXh0IGludmFsaWRhdGVkYCk7XG5cdH1cblx0c3RvcE9sZFNjcmlwdHMoKSB7XG5cdFx0ZG9jdW1lbnQuZGlzcGF0Y2hFdmVudChuZXcgQ3VzdG9tRXZlbnQoQ29udGVudFNjcmlwdENvbnRleHQuU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFLCB7IGRldGFpbDoge1xuXHRcdFx0Y29udGVudFNjcmlwdE5hbWU6IHRoaXMuY29udGVudFNjcmlwdE5hbWUsXG5cdFx0XHRtZXNzYWdlSWQ6IHRoaXMuaWRcblx0XHR9IH0pKTtcblx0XHRpZiAoIXRoaXMub3B0aW9ucz8ubm9TY3JpcHRTdGFydGVkUG9zdE1lc3NhZ2UpIHdpbmRvdy5wb3N0TWVzc2FnZSh7XG5cdFx0XHR0eXBlOiBDb250ZW50U2NyaXB0Q29udGV4dC5TQ1JJUFRfU1RBUlRFRF9NRVNTQUdFX1RZUEUsXG5cdFx0XHRjb250ZW50U2NyaXB0TmFtZTogdGhpcy5jb250ZW50U2NyaXB0TmFtZSxcblx0XHRcdG1lc3NhZ2VJZDogdGhpcy5pZFxuXHRcdH0sIFwiKlwiKTtcblx0fVxuXHR2ZXJpZnlTY3JpcHRTdGFydGVkRXZlbnQoZXZlbnQpIHtcblx0XHRjb25zdCBpc1NhbWVDb250ZW50U2NyaXB0ID0gZXZlbnQuZGV0YWlsPy5jb250ZW50U2NyaXB0TmFtZSA9PT0gdGhpcy5jb250ZW50U2NyaXB0TmFtZTtcblx0XHRjb25zdCBpc0Zyb21TZWxmID0gZXZlbnQuZGV0YWlsPy5tZXNzYWdlSWQgPT09IHRoaXMuaWQ7XG5cdFx0cmV0dXJuIGlzU2FtZUNvbnRlbnRTY3JpcHQgJiYgIWlzRnJvbVNlbGY7XG5cdH1cblx0bGlzdGVuRm9yTmV3ZXJTY3JpcHRzKCkge1xuXHRcdGNvbnN0IGNiID0gKGV2ZW50KSA9PiB7XG5cdFx0XHRpZiAoIShldmVudCBpbnN0YW5jZW9mIEN1c3RvbUV2ZW50KSB8fCAhdGhpcy52ZXJpZnlTY3JpcHRTdGFydGVkRXZlbnQoZXZlbnQpKSByZXR1cm47XG5cdFx0XHR0aGlzLm5vdGlmeUludmFsaWRhdGVkKCk7XG5cdFx0fTtcblx0XHRkb2N1bWVudC5hZGRFdmVudExpc3RlbmVyKENvbnRlbnRTY3JpcHRDb250ZXh0LlNDUklQVF9TVEFSVEVEX01FU1NBR0VfVFlQRSwgY2IpO1xuXHRcdHRoaXMub25JbnZhbGlkYXRlZCgoKSA9PiBkb2N1bWVudC5yZW1vdmVFdmVudExpc3RlbmVyKENvbnRlbnRTY3JpcHRDb250ZXh0LlNDUklQVF9TVEFSVEVEX01FU1NBR0VfVFlQRSwgY2IpKTtcblx0fVxufTtcbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgQ29udGVudFNjcmlwdENvbnRleHQgfTtcbiJdLCJ4X2dvb2dsZV9pZ25vcmVMaXN0IjpbMCw1LDYsNyw4LDksMTBdLCJtYXBwaW5ncyI6Ijs7Q0FDQSxTQUFTLG9CQUFvQixZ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