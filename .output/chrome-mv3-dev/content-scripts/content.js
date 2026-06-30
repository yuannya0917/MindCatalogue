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
	//#region src/core/anchor.ts
	var ANCHOR_ATTRIBUTE = "data-ai-catalogue-anchor";
	/** 将节点 id 转成适合放进 DOM 属性和 CSS 选择器的安全字符串。 */
	function toSafeAnchorPart(value) {
		return value.replace(/[^a-zA-Z0-9_-]/g, "-");
	}
	/** 根据目录节点 id 派生运行时锚点 id；锚点不持久化，只在需要时重新计算。 */
	function getNodeAnchorId(nodeId) {
		return `ai-catalogue-${toSafeAnchorPart(nodeId)}`;
	}
	/** 给消息 DOM 注入运行时锚点，后续点击目录时可以优先快速定位。 */
	function attachNodeAnchor(element, nodeId) {
		element.setAttribute(ANCHOR_ATTRIBUTE, getNodeAnchorId(nodeId));
	}
	/** 在指定 DOM 范围内按节点 id 查找已经注入过的运行时锚点。 */
	function findElementByNodeAnchor(root, nodeId) {
		const anchorId = getNodeAnchorId(nodeId);
		return root.querySelector(`[${ANCHOR_ATTRIBUTE}="${anchorId}"]`);
	}
	//#endregion
	//#region src/core/text.ts
	/** 将消息文本标准化，避免换行、连续空白、零宽字符导致同一问题算出不同哈希。 */
	function normalizeMessageText(text) {
		return text.replace(/[\u200b-\u200d\ufeff]/g, "").replace(/\s+/g, " ").trim();
	}
	/** 根据标准化后的消息文本计算 SHA-256 哈希，用作刷新后恢复定位的文本指纹。 */
	async function hashText(text) {
		const normalizedText = normalizeMessageText(text);
		const bytes = new TextEncoder().encode(normalizedText);
		const digest = await crypto.subtle.digest("SHA-256", bytes);
		return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
	}
	//#endregion
	//#region src/core/dom-locator.ts
	/** 将一组消息 DOM 转成可比较的候选项，候选顺序按当前 DOM 中的用户问题顺序从 1 开始。 */
	async function collectMessageCandidates({ elements, extractText }) {
		const candidates = [];
		for (const [index, element] of elements.entries()) candidates.push({
			element,
			order: index + 1,
			textHash: await hashText(extractText(element))
		});
		return candidates;
	}
	/** 在当前已加载的消息 DOM 中查找目标节点；如果文本重复，则选择 order 最接近的候选。 */
	async function findBestMessageMatch(options) {
		const candidates = await collectMessageCandidates(options);
		return selectBestMessageCandidate(options.node, candidates)?.element ?? null;
	}
	/** 从已经计算好的候选项里选择最匹配的消息，便于测试和 adapter 复用。 */
	function selectBestMessageCandidate(node, candidates) {
		const matchingCandidates = candidates.filter((candidate) => candidate.textHash === node.textHash);
		if (matchingCandidates.length <= 1) return matchingCandidates[0] ?? null;
		return matchingCandidates.sort((left, right) => Math.abs(left.order - node.order) - Math.abs(right.order - node.order))[0] ?? null;
	}
	//#endregion
	//#region src/adapters/doubao.ts
	var MESSAGE_ID_SELECTOR = "[data-message-id]";
	var USER_BUBBLE_SELECTOR = ".bg-g-send-msg-bubble-bg";
	var MAX_SCROLL_ATTEMPTS = 24;
	var SCROLL_SETTLE_MS = 220;
	/** 判断当前页面是否是豆包对话页。 */
	function isDoubaoPage(location = window.location) {
		return location.hostname === "www.doubao.com" && location.pathname.startsWith("/chat/");
	}
	/** 按目录节点跳转到豆包页面中的用户问题消息。 */
	async function scrollDoubaoToNode(node, root = document) {
		const anchoredElement = findElementByNodeAnchor(root, node.id);
		if (anchoredElement) {
			scrollMessageIntoView(anchoredElement);
			return true;
		}
		const loadedElement = await findLoadedDoubaoUserMessage(node, root);
		if (loadedElement) {
			attachNodeAnchor(loadedElement, node.id);
			scrollMessageIntoView(loadedElement);
			return true;
		}
		return scrollAndFindDoubaoUserMessage(node, root);
	}
	/** 查找豆包页面当前可见/已加载的用户消息 DOM。 */
	function getDoubaoUserMessageElements(root = document) {
		return Array.from(root.querySelectorAll(MESSAGE_ID_SELECTOR)).filter(isDoubaoUserMessageElement);
	}
	/** 从豆包用户消息 DOM 中提取问题文本。 */
	function extractDoubaoUserMessageText(element) {
		return (element.querySelector(USER_BUBBLE_SELECTOR) ?? element).innerText;
	}
	/** 查找豆包虚拟列表的滚动容器。 */
	function getDoubaoMessageScroller(root = document) {
		return Array.from(root.querySelectorAll(".scroller")).find((element) => {
			return element.scrollHeight > element.clientHeight && element.querySelector(MESSAGE_ID_SELECTOR);
		}) ?? null;
	}
	/** 判断一个带 data-message-id 的消息 DOM 是否是用户发送的问题。 */
	function isDoubaoUserMessageElement(element) {
		return element.classList.contains("justify-end") || Boolean(element.querySelector(USER_BUBBLE_SELECTOR));
	}
	/** 在当前已加载的豆包用户消息里查找目标节点。 */
	async function findLoadedDoubaoUserMessage(node, root) {
		const sourceElement = findDoubaoMessageBySourceId(node, root);
		if (sourceElement && isDoubaoUserMessageElement(sourceElement)) return sourceElement;
		return findBestMessageMatch({
			node,
			elements: getDoubaoUserMessageElements(root),
			extractText: extractDoubaoUserMessageText
		});
	}
	/** 优先用豆包自己的 data-message-id 查找消息 DOM。 */
	function findDoubaoMessageBySourceId(node, root) {
		if (!node.sourceMessageId) return null;
		return root.querySelector(`[data-message-id="${node.sourceMessageId}"]`);
	}
	/** 对豆包虚拟列表向上滚动加载旧消息，并在每次加载后重试定位。 */
	async function scrollAndFindDoubaoUserMessage(node, root) {
		const scroller = getDoubaoMessageScroller(root);
		if (!scroller) return false;
		for (let attempt = 0; attempt < MAX_SCROLL_ATTEMPTS; attempt += 1) {
			const beforeScrollTop = scroller.scrollTop;
			scrollTowardOlderMessages(scroller);
			await wait(SCROLL_SETTLE_MS);
			const element = await findLoadedDoubaoUserMessage(node, root);
			if (element) {
				attachNodeAnchor(element, node.id);
				scrollMessageIntoView(element);
				return true;
			}
			if (scroller.scrollTop === beforeScrollTop && scroller.scrollTop <= 0) break;
		}
		return false;
	}
	/** 将豆包滚动容器向更早的消息方向移动一屏。 */
	function scrollTowardOlderMessages(scroller) {
		scroller.scrollBy({
			top: -Math.max(scroller.clientHeight * .85, 480),
			behavior: "auto"
		});
	}
	/** 将匹配到的消息滚动到视口中间，方便用户确认跳转结果。 */
	function scrollMessageIntoView(element) {
		element.scrollIntoView({
			block: "center",
			inline: "nearest",
			behavior: "smooth"
		});
	}
	/** 等待虚拟列表完成一轮 DOM 更新。 */
	function wait(ms) {
		return new Promise((resolve) => window.setTimeout(resolve, ms));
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
		renderTree(shadow, []);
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
	function renderTree(root, nodes) {
		const treeContainer = root.querySelector(".tree");
		if (!(treeContainer instanceof HTMLElement)) return;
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
			scrollToSourceMessage(node);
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
	async function scrollToSourceMessage(node) {
		if (!isDoubaoPage()) return;
		if (!await scrollDoubaoToNode(node)) console.warn("[AI Catalogue] 未能定位豆包消息", node);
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
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiY29udGVudC5qcyIsIm5hbWVzIjpbInByaW50IiwibG9nZ2VyIiwiYnJvd3NlciJdLCJzb3VyY2VzIjpbIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9kZWZpbmUtY29udGVudC1zY3JpcHQubWpzIiwiLi4vLi4vLi4vc3JjL2NvcmUvdHJlZS50cyIsIi4uLy4uLy4uL3NyYy9jb3JlL2FuY2hvci50cyIsIi4uLy4uLy4uL3NyYy9jb3JlL3RleHQudHMiLCIuLi8uLi8uLi9zcmMvY29yZS9kb20tbG9jYXRvci50cyIsIi4uLy4uLy4uL3NyYy9hZGFwdGVycy9kb3ViYW8udHMiLCIuLi8uLi8uLi9zcmMvdWkvc2lkZWJhci50cyIsIi4uLy4uLy4uL2VudHJ5cG9pbnRzL2NvbnRlbnQudHMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvaW50ZXJuYWwvbG9nZ2VyLm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy9Ad3h0LWRldi9icm93c2VyL3NyYy9pbmRleC5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvYnJvd3Nlci5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvaW50ZXJuYWwvY3VzdG9tLWV2ZW50cy5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvaW50ZXJuYWwvbG9jYXRpb24td2F0Y2hlci5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvd3h0L2Rpc3QvdXRpbHMvY29udGVudC1zY3JpcHQtY29udGV4dC5tanMiXSwic291cmNlc0NvbnRlbnQiOlsiLy8jcmVnaW9uIHNyYy91dGlscy9kZWZpbmUtY29udGVudC1zY3JpcHQudHNcbmZ1bmN0aW9uIGRlZmluZUNvbnRlbnRTY3JpcHQoZGVmaW5pdGlvbikge1xuXHRyZXR1cm4gZGVmaW5pdGlvbjtcbn1cbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgZGVmaW5lQ29udGVudFNjcmlwdCB9O1xuIiwiaW1wb3J0IHR5cGUgeyBUcmVlTm9kZSB9IGZyb20gXCIuL3R5cGVzXCI7XG5cbmV4cG9ydCBpbnRlcmZhY2UgRGlyZWN0b3J5VHJlZU5vZGUgZXh0ZW5kcyBUcmVlTm9kZSB7XG4gIGNoaWxkcmVuOiBEaXJlY3RvcnlUcmVlTm9kZVtdO1xuICBkZXB0aDogbnVtYmVyO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEJ1aWxkRGlyZWN0b3J5VHJlZVJlc3VsdCB7XG4gIHJvb3RzOiBEaXJlY3RvcnlUcmVlTm9kZVtdO1xuICBvcnBoYW5JZHM6IHN0cmluZ1tdO1xuICBjeWNsZUlkczogc3RyaW5nW107XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBidWlsZERpcmVjdG9yeVRyZWUobm9kZXM6IFRyZWVOb2RlW10pOiBCdWlsZERpcmVjdG9yeVRyZWVSZXN1bHQge1xuICBjb25zdCBzb3J0ZWROb2RlcyA9IFsuLi5ub2Rlc10uc29ydChjb21wYXJlVHJlZU5vZGVzKTtcbiAgY29uc3Qgbm9kZUJ5SWQgPSBuZXcgTWFwPHN0cmluZywgRGlyZWN0b3J5VHJlZU5vZGU+KCk7XG4gIGNvbnN0IGNoaWxkcmVuQnlQYXJlbnRJZCA9IG5ldyBNYXA8c3RyaW5nIHwgbnVsbCwgRGlyZWN0b3J5VHJlZU5vZGVbXT4oKTtcbiAgY29uc3Qgb3JwaGFuSWRzOiBzdHJpbmdbXSA9IFtdO1xuICBjb25zdCBjeWNsZUlkczogc3RyaW5nW10gPSBbXTtcblxuICBmb3IgKGNvbnN0IG5vZGUgb2Ygc29ydGVkTm9kZXMpIHtcbiAgICBub2RlQnlJZC5zZXQobm9kZS5pZCwge1xuICAgICAgLi4ubm9kZSxcbiAgICAgIGNoaWxkcmVuOiBbXSxcbiAgICAgIGRlcHRoOiAwXG4gICAgfSk7XG4gIH1cblxuICBmb3IgKGNvbnN0IG5vZGUgb2Ygbm9kZUJ5SWQudmFsdWVzKCkpIHtcbiAgICBsZXQgcGFyZW50SWQgPSBub2RlLnBhcmVudElkO1xuXG4gICAgaWYgKHBhcmVudElkICYmICFub2RlQnlJZC5oYXMocGFyZW50SWQpKSB7XG4gICAgICBvcnBoYW5JZHMucHVzaChub2RlLmlkKTtcbiAgICAgIHBhcmVudElkID0gbnVsbDtcbiAgICB9XG5cbiAgICBpZiAocGFyZW50SWQgJiYgY3JlYXRlc0N5Y2xlKG5vZGUuaWQsIHBhcmVudElkLCBub2RlQnlJZCkpIHtcbiAgICAgIGN5Y2xlSWRzLnB1c2gobm9kZS5pZCk7XG4gICAgICBwYXJlbnRJZCA9IG51bGw7XG4gICAgfVxuXG4gICAgY29uc3Qgc2libGluZ3MgPSBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KHBhcmVudElkKSA/PyBbXTtcbiAgICBzaWJsaW5ncy5wdXNoKG5vZGUpO1xuICAgIGNoaWxkcmVuQnlQYXJlbnRJZC5zZXQocGFyZW50SWQsIHNpYmxpbmdzKTtcbiAgfVxuXG4gIGF0dGFjaENoaWxkcmVuKG51bGwsIDAsIGNoaWxkcmVuQnlQYXJlbnRJZCk7XG5cbiAgcmV0dXJuIHtcbiAgICByb290czogY2hpbGRyZW5CeVBhcmVudElkLmdldChudWxsKSA/PyBbXSxcbiAgICBvcnBoYW5JZHMsXG4gICAgY3ljbGVJZHNcbiAgfTtcbn1cblxuZnVuY3Rpb24gYXR0YWNoQ2hpbGRyZW4oXG4gIHBhcmVudElkOiBzdHJpbmcgfCBudWxsLFxuICBkZXB0aDogbnVtYmVyLFxuICBjaGlsZHJlbkJ5UGFyZW50SWQ6IE1hcDxzdHJpbmcgfCBudWxsLCBEaXJlY3RvcnlUcmVlTm9kZVtdPlxuKSB7XG4gIGNvbnN0IGNoaWxkcmVuID0gY2hpbGRyZW5CeVBhcmVudElkLmdldChwYXJlbnRJZCkgPz8gW107XG5cbiAgZm9yIChjb25zdCBjaGlsZCBvZiBjaGlsZHJlbikge1xuICAgIGNoaWxkLmRlcHRoID0gZGVwdGg7XG4gICAgY2hpbGQuY2hpbGRyZW4gPSBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KGNoaWxkLmlkKSA/PyBbXTtcbiAgICBhdHRhY2hDaGlsZHJlbihjaGlsZC5pZCwgZGVwdGggKyAxLCBjaGlsZHJlbkJ5UGFyZW50SWQpO1xuICB9XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZXNDeWNsZShcbiAgbm9kZUlkOiBzdHJpbmcsXG4gIHBhcmVudElkOiBzdHJpbmcsXG4gIG5vZGVCeUlkOiBNYXA8c3RyaW5nLCBEaXJlY3RvcnlUcmVlTm9kZT5cbikge1xuICBsZXQgY3VycmVudFBhcmVudElkOiBzdHJpbmcgfCBudWxsID0gcGFyZW50SWQ7XG4gIGNvbnN0IHZpc2l0ZWQgPSBuZXcgU2V0PHN0cmluZz4oKTtcblxuICB3aGlsZSAoY3VycmVudFBhcmVudElkKSB7XG4gICAgaWYgKGN1cnJlbnRQYXJlbnRJZCA9PT0gbm9kZUlkKSB7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9XG5cbiAgICBpZiAodmlzaXRlZC5oYXMoY3VycmVudFBhcmVudElkKSkge1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfVxuXG4gICAgdmlzaXRlZC5hZGQoY3VycmVudFBhcmVudElkKTtcbiAgICBjdXJyZW50UGFyZW50SWQgPSBub2RlQnlJZC5nZXQoY3VycmVudFBhcmVudElkKT8ucGFyZW50SWQgPz8gbnVsbDtcbiAgfVxuXG4gIHJldHVybiBmYWxzZTtcbn1cblxuZnVuY3Rpb24gY29tcGFyZVRyZWVOb2RlcyhsZWZ0OiBUcmVlTm9kZSwgcmlnaHQ6IFRyZWVOb2RlKSB7XG4gIGlmIChsZWZ0Lm9yZGVyICE9PSByaWdodC5vcmRlcikge1xuICAgIHJldHVybiBsZWZ0Lm9yZGVyIC0gcmlnaHQub3JkZXI7XG4gIH1cblxuICByZXR1cm4gbGVmdC5jcmVhdGVkQXQgLSByaWdodC5jcmVhdGVkQXQ7XG59XG4iLCJjb25zdCBBTkNIT1JfQVRUUklCVVRFID0gXCJkYXRhLWFpLWNhdGFsb2d1ZS1hbmNob3JcIjtcblxuLyoqIOWwhuiKgueCuSBpZCDovazmiJDpgILlkIjmlL7ov5sgRE9NIOWxnuaAp+WSjCBDU1Mg6YCJ5oup5Zmo55qE5a6J5YWo5a2X56ym5Liy44CCICovXG5leHBvcnQgZnVuY3Rpb24gdG9TYWZlQW5jaG9yUGFydCh2YWx1ZTogc3RyaW5nKSB7XG4gIHJldHVybiB2YWx1ZS5yZXBsYWNlKC9bXmEtekEtWjAtOV8tXS9nLCBcIi1cIik7XG59XG5cbi8qKiDmoLnmja7nm67lvZXoioLngrkgaWQg5rS+55Sf6L+Q6KGM5pe26ZSa54K5IGlk77yb6ZSa54K55LiN5oyB5LmF5YyW77yM5Y+q5Zyo6ZyA6KaB5pe26YeN5paw6K6h566X44CCICovXG5leHBvcnQgZnVuY3Rpb24gZ2V0Tm9kZUFuY2hvcklkKG5vZGVJZDogc3RyaW5nKSB7XG4gIHJldHVybiBgYWktY2F0YWxvZ3VlLSR7dG9TYWZlQW5jaG9yUGFydChub2RlSWQpfWA7XG59XG5cbi8qKiDnu5nmtojmga8gRE9NIOazqOWFpei/kOihjOaXtumUmueCue+8jOWQjue7reeCueWHu+ebruW9leaXtuWPr+S7peS8mOWFiOW/q+mAn+WumuS9jeOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGF0dGFjaE5vZGVBbmNob3IoZWxlbWVudDogSFRNTEVsZW1lbnQsIG5vZGVJZDogc3RyaW5nKSB7XG4gIGVsZW1lbnQuc2V0QXR0cmlidXRlKEFOQ0hPUl9BVFRSSUJVVEUsIGdldE5vZGVBbmNob3JJZChub2RlSWQpKTtcbn1cblxuLyoqIOWcqOaMh+WumiBET00g6IyD5Zu05YaF5oyJ6IqC54K5IGlkIOafpeaJvuW3sue7j+azqOWFpei/h+eahOi/kOihjOaXtumUmueCueOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGZpbmRFbGVtZW50QnlOb2RlQW5jaG9yKHJvb3Q6IFBhcmVudE5vZGUsIG5vZGVJZDogc3RyaW5nKSB7XG4gIGNvbnN0IGFuY2hvcklkID0gZ2V0Tm9kZUFuY2hvcklkKG5vZGVJZCk7XG4gIHJldHVybiByb290LnF1ZXJ5U2VsZWN0b3I8SFRNTEVsZW1lbnQ+KFxuICAgIGBbJHtBTkNIT1JfQVRUUklCVVRFfT1cIiR7YW5jaG9ySWR9XCJdYFxuICApO1xufVxuIiwiLyoqIOWwhua2iOaBr+aWh+acrOagh+WHhuWMlu+8jOmBv+WFjeaNouihjOOAgei/nue7reepuueZveOAgembtuWuveWtl+espuWvvOiHtOWQjOS4gOmXrumimOeul+WHuuS4jeWQjOWTiOW4jOOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG5vcm1hbGl6ZU1lc3NhZ2VUZXh0KHRleHQ6IHN0cmluZykge1xuICByZXR1cm4gdGV4dFxuICAgIC5yZXBsYWNlKC9bXFx1MjAwYi1cXHUyMDBkXFx1ZmVmZl0vZywgXCJcIilcbiAgICAucmVwbGFjZSgvXFxzKy9nLCBcIiBcIilcbiAgICAudHJpbSgpO1xufVxuXG4vKiog5qC55o2u5qCH5YeG5YyW5ZCO55qE5raI5oGv5paH5pys6K6h566XIFNIQS0yNTYg5ZOI5biM77yM55So5L2c5Yi35paw5ZCO5oGi5aSN5a6a5L2N55qE5paH5pys5oyH57q544CCICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gaGFzaFRleHQodGV4dDogc3RyaW5nKSB7XG4gIGNvbnN0IG5vcm1hbGl6ZWRUZXh0ID0gbm9ybWFsaXplTWVzc2FnZVRleHQodGV4dCk7XG4gIGNvbnN0IGJ5dGVzID0gbmV3IFRleHRFbmNvZGVyKCkuZW5jb2RlKG5vcm1hbGl6ZWRUZXh0KTtcbiAgY29uc3QgZGlnZXN0ID0gYXdhaXQgY3J5cHRvLnN1YnRsZS5kaWdlc3QoXCJTSEEtMjU2XCIsIGJ5dGVzKTtcblxuICByZXR1cm4gWy4uLm5ldyBVaW50OEFycmF5KGRpZ2VzdCldXG4gICAgLm1hcCgoYnl0ZSkgPT4gYnl0ZS50b1N0cmluZygxNikucGFkU3RhcnQoMiwgXCIwXCIpKVxuICAgIC5qb2luKFwiXCIpO1xufVxuIiwiaW1wb3J0IHsgaGFzaFRleHQgfSBmcm9tIFwiLi90ZXh0XCI7XG5pbXBvcnQgdHlwZSB7IFRyZWVOb2RlIH0gZnJvbSBcIi4vdHlwZXNcIjtcblxuZXhwb3J0IGludGVyZmFjZSBNZXNzYWdlRWxlbWVudENhbmRpZGF0ZSB7XG4gIGVsZW1lbnQ6IEhUTUxFbGVtZW50O1xuICBvcmRlcjogbnVtYmVyO1xuICB0ZXh0SGFzaDogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEZpbmRCZXN0TWVzc2FnZU1hdGNoT3B0aW9ucyB7XG4gIG5vZGU6IFRyZWVOb2RlO1xuICBlbGVtZW50czogSFRNTEVsZW1lbnRbXTtcbiAgZXh0cmFjdFRleHQoZWxlbWVudDogSFRNTEVsZW1lbnQpOiBzdHJpbmc7XG59XG5cbi8qKiDlsIbkuIDnu4Tmtojmga8gRE9NIOi9rOaIkOWPr+avlOi+g+eahOWAmemAiemhue+8jOWAmemAiemhuuW6j+aMieW9k+WJjSBET00g5Lit55qE55So5oi36Zeu6aKY6aG65bqP5LuOIDEg5byA5aeL44CCICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gY29sbGVjdE1lc3NhZ2VDYW5kaWRhdGVzKHtcbiAgZWxlbWVudHMsXG4gIGV4dHJhY3RUZXh0XG59OiBPbWl0PEZpbmRCZXN0TWVzc2FnZU1hdGNoT3B0aW9ucywgXCJub2RlXCI+KSB7XG4gIGNvbnN0IGNhbmRpZGF0ZXM6IE1lc3NhZ2VFbGVtZW50Q2FuZGlkYXRlW10gPSBbXTtcblxuICBmb3IgKGNvbnN0IFtpbmRleCwgZWxlbWVudF0gb2YgZWxlbWVudHMuZW50cmllcygpKSB7XG4gICAgY2FuZGlkYXRlcy5wdXNoKHtcbiAgICAgIGVsZW1lbnQsXG4gICAgICBvcmRlcjogaW5kZXggKyAxLFxuICAgICAgdGV4dEhhc2g6IGF3YWl0IGhhc2hUZXh0KGV4dHJhY3RUZXh0KGVsZW1lbnQpKVxuICAgIH0pO1xuICB9XG5cbiAgcmV0dXJuIGNhbmRpZGF0ZXM7XG59XG5cbi8qKiDlnKjlvZPliY3lt7LliqDovb3nmoTmtojmga8gRE9NIOS4reafpeaJvuebruagh+iKgueCue+8m+WmguaenOaWh+acrOmHjeWkje+8jOWImemAieaLqSBvcmRlciDmnIDmjqXov5HnmoTlgJnpgInjgIIgKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBmaW5kQmVzdE1lc3NhZ2VNYXRjaChvcHRpb25zOiBGaW5kQmVzdE1lc3NhZ2VNYXRjaE9wdGlvbnMpIHtcbiAgY29uc3QgY2FuZGlkYXRlcyA9IGF3YWl0IGNvbGxlY3RNZXNzYWdlQ2FuZGlkYXRlcyhvcHRpb25zKTtcbiAgcmV0dXJuIHNlbGVjdEJlc3RNZXNzYWdlQ2FuZGlkYXRlKG9wdGlvbnMubm9kZSwgY2FuZGlkYXRlcyk/LmVsZW1lbnQgPz8gbnVsbDtcbn1cblxuLyoqIOS7juW3sue7j+iuoeeul+WlveeahOWAmemAiemhuemHjOmAieaLqeacgOWMuemFjeeahOa2iOaBr++8jOS+v+S6jua1i+ivleWSjCBhZGFwdGVyIOWkjeeUqOOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHNlbGVjdEJlc3RNZXNzYWdlQ2FuZGlkYXRlKFxuICBub2RlOiBQaWNrPFRyZWVOb2RlLCBcInRleHRIYXNoXCIgfCBcIm9yZGVyXCI+LFxuICBjYW5kaWRhdGVzOiBNZXNzYWdlRWxlbWVudENhbmRpZGF0ZVtdXG4pIHtcbiAgY29uc3QgbWF0Y2hpbmdDYW5kaWRhdGVzID0gY2FuZGlkYXRlcy5maWx0ZXIoXG4gICAgKGNhbmRpZGF0ZSkgPT4gY2FuZGlkYXRlLnRleHRIYXNoID09PSBub2RlLnRleHRIYXNoXG4gICk7XG5cbiAgaWYgKG1hdGNoaW5nQ2FuZGlkYXRlcy5sZW5ndGggPD0gMSkge1xuICAgIHJldHVybiBtYXRjaGluZ0NhbmRpZGF0ZXNbMF0gPz8gbnVsbDtcbiAgfVxuXG4gIHJldHVybiBtYXRjaGluZ0NhbmRpZGF0ZXMuc29ydChcbiAgICAobGVmdCwgcmlnaHQpID0+XG4gICAgICBNYXRoLmFicyhsZWZ0Lm9yZGVyIC0gbm9kZS5vcmRlcikgLSBNYXRoLmFicyhyaWdodC5vcmRlciAtIG5vZGUub3JkZXIpXG4gIClbMF0gPz8gbnVsbDtcbn1cbiIsImltcG9ydCB7XG4gIGF0dGFjaE5vZGVBbmNob3IsXG4gIGZpbmRFbGVtZW50QnlOb2RlQW5jaG9yXG59IGZyb20gXCIuLi9jb3JlL2FuY2hvclwiO1xuaW1wb3J0IHsgZmluZEJlc3RNZXNzYWdlTWF0Y2ggfSBmcm9tIFwiLi4vY29yZS9kb20tbG9jYXRvclwiO1xuaW1wb3J0IHR5cGUgeyBUcmVlTm9kZSB9IGZyb20gXCIuLi9jb3JlL3R5cGVzXCI7XG5cbmNvbnN0IE1FU1NBR0VfSURfU0VMRUNUT1IgPSBcIltkYXRhLW1lc3NhZ2UtaWRdXCI7XG5jb25zdCBVU0VSX0JVQkJMRV9TRUxFQ1RPUiA9IFwiLmJnLWctc2VuZC1tc2ctYnViYmxlLWJnXCI7XG5jb25zdCBNQVhfU0NST0xMX0FUVEVNUFRTID0gMjQ7XG5jb25zdCBTQ1JPTExfU0VUVExFX01TID0gMjIwO1xuXG4vKiog5Yik5pat5b2T5YmN6aG16Z2i5piv5ZCm5piv6LGG5YyF5a+56K+d6aG144CCICovXG5leHBvcnQgZnVuY3Rpb24gaXNEb3ViYW9QYWdlKGxvY2F0aW9uOiBMb2NhdGlvbiA9IHdpbmRvdy5sb2NhdGlvbikge1xuICByZXR1cm4gbG9jYXRpb24uaG9zdG5hbWUgPT09IFwid3d3LmRvdWJhby5jb21cIiAmJiBsb2NhdGlvbi5wYXRobmFtZS5zdGFydHNXaXRoKFwiL2NoYXQvXCIpO1xufVxuXG4vKiog5LuO6LGG5YyF5a+56K+d6aG1IFVSTCDkuK3mj5Dlj5YgY29udmVyc2F0aW9uSWTjgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiBnZXREb3ViYW9Db252ZXJzYXRpb25JZChsb2NhdGlvbjogTG9jYXRpb24gPSB3aW5kb3cubG9jYXRpb24pIHtcbiAgY29uc3QgbWF0Y2ggPSBsb2NhdGlvbi5wYXRobmFtZS5tYXRjaCgvXlxcL2NoYXRcXC8oW14vPyNdKykvKTtcbiAgcmV0dXJuIG1hdGNoPy5bMV0gPz8gbnVsbDtcbn1cblxuLyoqIOaMieebruW9leiKgueCuei3s+i9rOWIsOixhuWMhemhtemdouS4reeahOeUqOaIt+mXrumimOa2iOaBr+OAgiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNjcm9sbERvdWJhb1RvTm9kZShcbiAgbm9kZTogVHJlZU5vZGUsXG4gIHJvb3Q6IFBhcmVudE5vZGUgPSBkb2N1bWVudFxuKSB7XG4gIGNvbnN0IGFuY2hvcmVkRWxlbWVudCA9IGZpbmRFbGVtZW50QnlOb2RlQW5jaG9yKHJvb3QsIG5vZGUuaWQpO1xuXG4gIGlmIChhbmNob3JlZEVsZW1lbnQpIHtcbiAgICBzY3JvbGxNZXNzYWdlSW50b1ZpZXcoYW5jaG9yZWRFbGVtZW50KTtcbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIGNvbnN0IGxvYWRlZEVsZW1lbnQgPSBhd2FpdCBmaW5kTG9hZGVkRG91YmFvVXNlck1lc3NhZ2Uobm9kZSwgcm9vdCk7XG5cbiAgaWYgKGxvYWRlZEVsZW1lbnQpIHtcbiAgICBhdHRhY2hOb2RlQW5jaG9yKGxvYWRlZEVsZW1lbnQsIG5vZGUuaWQpO1xuICAgIHNjcm9sbE1lc3NhZ2VJbnRvVmlldyhsb2FkZWRFbGVtZW50KTtcbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIHJldHVybiBzY3JvbGxBbmRGaW5kRG91YmFvVXNlck1lc3NhZ2Uobm9kZSwgcm9vdCk7XG59XG5cbi8qKiDmn6Xmib7osYbljIXpobXpnaLlvZPliY3lj6/op4Ev5bey5Yqg6L2955qE55So5oi35raI5oGvIERPTeOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGdldERvdWJhb1VzZXJNZXNzYWdlRWxlbWVudHMocm9vdDogUGFyZW50Tm9kZSA9IGRvY3VtZW50KSB7XG4gIHJldHVybiBBcnJheS5mcm9tKHJvb3QucXVlcnlTZWxlY3RvckFsbDxIVE1MRWxlbWVudD4oTUVTU0FHRV9JRF9TRUxFQ1RPUikpXG4gICAgLmZpbHRlcihpc0RvdWJhb1VzZXJNZXNzYWdlRWxlbWVudCk7XG59XG5cbi8qKiDku47osYbljIXnlKjmiLfmtojmga8gRE9NIOS4reaPkOWPlumXrumimOaWh+acrOOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGV4dHJhY3REb3ViYW9Vc2VyTWVzc2FnZVRleHQoZWxlbWVudDogSFRNTEVsZW1lbnQpIHtcbiAgY29uc3QgYnViYmxlID0gZWxlbWVudC5xdWVyeVNlbGVjdG9yPEhUTUxFbGVtZW50PihVU0VSX0JVQkJMRV9TRUxFQ1RPUik7XG4gIHJldHVybiAoYnViYmxlID8/IGVsZW1lbnQpLmlubmVyVGV4dDtcbn1cblxuLyoqIOafpeaJvuixhuWMheiZmuaLn+WIl+ihqOeahOa7muWKqOWuueWZqOOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGdldERvdWJhb01lc3NhZ2VTY3JvbGxlcihyb290OiBQYXJlbnROb2RlID0gZG9jdW1lbnQpIHtcbiAgY29uc3Qgc2Nyb2xsZXJzID0gQXJyYXkuZnJvbShyb290LnF1ZXJ5U2VsZWN0b3JBbGw8SFRNTEVsZW1lbnQ+KFwiLnNjcm9sbGVyXCIpKTtcblxuICByZXR1cm4gc2Nyb2xsZXJzLmZpbmQoKGVsZW1lbnQpID0+IHtcbiAgICByZXR1cm4gKFxuICAgICAgZWxlbWVudC5zY3JvbGxIZWlnaHQgPiBlbGVtZW50LmNsaWVudEhlaWdodCAmJlxuICAgICAgZWxlbWVudC5xdWVyeVNlbGVjdG9yKE1FU1NBR0VfSURfU0VMRUNUT1IpXG4gICAgKTtcbiAgfSkgPz8gbnVsbDtcbn1cblxuLyoqIOWIpOaWreS4gOS4quW4piBkYXRhLW1lc3NhZ2UtaWQg55qE5raI5oGvIERPTSDmmK/lkKbmmK/nlKjmiLflj5HpgIHnmoTpl67popjjgIIgKi9cbmZ1bmN0aW9uIGlzRG91YmFvVXNlck1lc3NhZ2VFbGVtZW50KGVsZW1lbnQ6IEhUTUxFbGVtZW50KSB7XG4gIHJldHVybiAoXG4gICAgZWxlbWVudC5jbGFzc0xpc3QuY29udGFpbnMoXCJqdXN0aWZ5LWVuZFwiKSB8fFxuICAgIEJvb2xlYW4oZWxlbWVudC5xdWVyeVNlbGVjdG9yKFVTRVJfQlVCQkxFX1NFTEVDVE9SKSlcbiAgKTtcbn1cblxuLyoqIOWcqOW9k+WJjeW3suWKoOi9veeahOixhuWMheeUqOaIt+a2iOaBr+mHjOafpeaJvuebruagh+iKgueCueOAgiAqL1xuYXN5bmMgZnVuY3Rpb24gZmluZExvYWRlZERvdWJhb1VzZXJNZXNzYWdlKFxuICBub2RlOiBUcmVlTm9kZSxcbiAgcm9vdDogUGFyZW50Tm9kZVxuKSB7XG4gIGNvbnN0IHNvdXJjZUVsZW1lbnQgPSBmaW5kRG91YmFvTWVzc2FnZUJ5U291cmNlSWQobm9kZSwgcm9vdCk7XG5cbiAgaWYgKHNvdXJjZUVsZW1lbnQgJiYgaXNEb3ViYW9Vc2VyTWVzc2FnZUVsZW1lbnQoc291cmNlRWxlbWVudCkpIHtcbiAgICByZXR1cm4gc291cmNlRWxlbWVudDtcbiAgfVxuXG4gIHJldHVybiBmaW5kQmVzdE1lc3NhZ2VNYXRjaCh7XG4gICAgbm9kZSxcbiAgICBlbGVtZW50czogZ2V0RG91YmFvVXNlck1lc3NhZ2VFbGVtZW50cyhyb290KSxcbiAgICBleHRyYWN0VGV4dDogZXh0cmFjdERvdWJhb1VzZXJNZXNzYWdlVGV4dFxuICB9KTtcbn1cblxuLyoqIOS8mOWFiOeUqOixhuWMheiHquW3seeahCBkYXRhLW1lc3NhZ2UtaWQg5p+l5om+5raI5oGvIERPTeOAgiAqL1xuZnVuY3Rpb24gZmluZERvdWJhb01lc3NhZ2VCeVNvdXJjZUlkKG5vZGU6IFRyZWVOb2RlLCByb290OiBQYXJlbnROb2RlKSB7XG4gIGlmICghbm9kZS5zb3VyY2VNZXNzYWdlSWQpIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuXG4gIHJldHVybiByb290LnF1ZXJ5U2VsZWN0b3I8SFRNTEVsZW1lbnQ+KFxuICAgIGBbZGF0YS1tZXNzYWdlLWlkPVwiJHtub2RlLnNvdXJjZU1lc3NhZ2VJZH1cIl1gXG4gICk7XG59XG5cbi8qKiDlr7nosYbljIXomZrmi5/liJfooajlkJHkuIrmu5rliqjliqDovb3ml6fmtojmga/vvIzlubblnKjmr4/mrKHliqDovb3lkI7ph43or5XlrprkvY3jgIIgKi9cbmFzeW5jIGZ1bmN0aW9uIHNjcm9sbEFuZEZpbmREb3ViYW9Vc2VyTWVzc2FnZShcbiAgbm9kZTogVHJlZU5vZGUsXG4gIHJvb3Q6IFBhcmVudE5vZGVcbikge1xuICBjb25zdCBzY3JvbGxlciA9IGdldERvdWJhb01lc3NhZ2VTY3JvbGxlcihyb290KTtcblxuICBpZiAoIXNjcm9sbGVyKSB7XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgZm9yIChsZXQgYXR0ZW1wdCA9IDA7IGF0dGVtcHQgPCBNQVhfU0NST0xMX0FUVEVNUFRTOyBhdHRlbXB0ICs9IDEpIHtcbiAgICBjb25zdCBiZWZvcmVTY3JvbGxUb3AgPSBzY3JvbGxlci5zY3JvbGxUb3A7XG4gICAgc2Nyb2xsVG93YXJkT2xkZXJNZXNzYWdlcyhzY3JvbGxlcik7XG4gICAgYXdhaXQgd2FpdChTQ1JPTExfU0VUVExFX01TKTtcblxuICAgIGNvbnN0IGVsZW1lbnQgPSBhd2FpdCBmaW5kTG9hZGVkRG91YmFvVXNlck1lc3NhZ2Uobm9kZSwgcm9vdCk7XG5cbiAgICBpZiAoZWxlbWVudCkge1xuICAgICAgYXR0YWNoTm9kZUFuY2hvcihlbGVtZW50LCBub2RlLmlkKTtcbiAgICAgIHNjcm9sbE1lc3NhZ2VJbnRvVmlldyhlbGVtZW50KTtcbiAgICAgIHJldHVybiB0cnVlO1xuICAgIH1cblxuICAgIGlmIChzY3JvbGxlci5zY3JvbGxUb3AgPT09IGJlZm9yZVNjcm9sbFRvcCAmJiBzY3JvbGxlci5zY3JvbGxUb3AgPD0gMCkge1xuICAgICAgYnJlYWs7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIGZhbHNlO1xufVxuXG4vKiog5bCG6LGG5YyF5rua5Yqo5a655Zmo5ZCR5pu05pep55qE5raI5oGv5pa55ZCR56e75Yqo5LiA5bGP44CCICovXG5mdW5jdGlvbiBzY3JvbGxUb3dhcmRPbGRlck1lc3NhZ2VzKHNjcm9sbGVyOiBIVE1MRWxlbWVudCkge1xuICBzY3JvbGxlci5zY3JvbGxCeSh7XG4gICAgdG9wOiAtTWF0aC5tYXgoc2Nyb2xsZXIuY2xpZW50SGVpZ2h0ICogMC44NSwgNDgwKSxcbiAgICBiZWhhdmlvcjogXCJhdXRvXCJcbiAgfSk7XG59XG5cbi8qKiDlsIbljLnphY3liLDnmoTmtojmga/mu5rliqjliLDop4blj6PkuK3pl7TvvIzmlrnkvr/nlKjmiLfnoa7orqTot7Povaznu5PmnpzjgIIgKi9cbmZ1bmN0aW9uIHNjcm9sbE1lc3NhZ2VJbnRvVmlldyhlbGVtZW50OiBIVE1MRWxlbWVudCkge1xuICBlbGVtZW50LnNjcm9sbEludG9WaWV3KHtcbiAgICBibG9jazogXCJjZW50ZXJcIixcbiAgICBpbmxpbmU6IFwibmVhcmVzdFwiLFxuICAgIGJlaGF2aW9yOiBcInNtb290aFwiXG4gIH0pO1xufVxuXG4vKiog562J5b6F6Jma5ouf5YiX6KGo5a6M5oiQ5LiA6L2uIERPTSDmm7TmlrDjgIIgKi9cbmZ1bmN0aW9uIHdhaXQobXM6IG51bWJlcikge1xuICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHdpbmRvdy5zZXRUaW1lb3V0KHJlc29sdmUsIG1zKSk7XG59XG4iLCJpbXBvcnQgeyBidWlsZERpcmVjdG9yeVRyZWUsIHR5cGUgRGlyZWN0b3J5VHJlZU5vZGUgfSBmcm9tIFwiLi4vY29yZS90cmVlXCI7XG5pbXBvcnQgdHlwZSB7IFRyZWVOb2RlIH0gZnJvbSBcIi4uL2NvcmUvdHlwZXNcIjtcbmltcG9ydCB7IGlzRG91YmFvUGFnZSwgc2Nyb2xsRG91YmFvVG9Ob2RlIH0gZnJvbSBcIi4uL2FkYXB0ZXJzL2RvdWJhb1wiO1xuaW1wb3J0IHNpZGViYXJTdHlsZXMgZnJvbSBcIi4vc2lkZWJhci5jc3M/cmF3XCI7XG5pbXBvcnQgc2lkZWJhclRlbXBsYXRlIGZyb20gXCIuL3NpZGViYXIuaHRtbD9yYXdcIjtcblxuY29uc3QgU0lERUJBUl9IT1NUX0lEID0gXCJhaS1jYXRhbG9ndWUtc2lkZWJhci1ob3N0XCI7XG5cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVTaWRlYmFyKCkge1xuICBpZiAoZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoU0lERUJBUl9IT1NUX0lEKSkge1xuICAgIHJldHVybjtcbiAgfVxuXG4gIGNvbnN0IGhvc3QgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiZGl2XCIpO1xuICBob3N0LmlkID0gU0lERUJBUl9IT1NUX0lEO1xuICBkb2N1bWVudC5kb2N1bWVudEVsZW1lbnQuYXBwZW5kKGhvc3QpO1xuXG4gIGNvbnN0IHNoYWRvdyA9IGhvc3QuYXR0YWNoU2hhZG93KHsgbW9kZTogXCJvcGVuXCIgfSk7XG4gIHNoYWRvdy5hcHBlbmQoY3JlYXRlU3R5bGUoKSwgY3JlYXRlU2hlbGwoKSk7XG4gIHJlbmRlclRyZWUoc2hhZG93LCBbXSk7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZVNoZWxsKCkge1xuICBjb25zdCB0ZW1wbGF0ZSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJ0ZW1wbGF0ZVwiKTtcbiAgdGVtcGxhdGUuaW5uZXJIVE1MID0gc2lkZWJhclRlbXBsYXRlLnRyaW0oKTtcbiAgcmV0dXJuIHRlbXBsYXRlLmNvbnRlbnQuY2xvbmVOb2RlKHRydWUpO1xufVxuXG5mdW5jdGlvbiBjcmVhdGVTdHlsZSgpIHtcbiAgY29uc3Qgc3R5bGUgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3R5bGVcIik7XG4gIHN0eWxlLnRleHRDb250ZW50ID0gc2lkZWJhclN0eWxlcztcbiAgcmV0dXJuIHN0eWxlO1xufVxuXG5mdW5jdGlvbiByZW5kZXJUcmVlKHJvb3Q6IFNoYWRvd1Jvb3QsIG5vZGVzOiBUcmVlTm9kZVtdKSB7XG4gIGNvbnN0IHRyZWVDb250YWluZXIgPSByb290LnF1ZXJ5U2VsZWN0b3IoXCIudHJlZVwiKTtcblxuICBpZiAoISh0cmVlQ29udGFpbmVyIGluc3RhbmNlb2YgSFRNTEVsZW1lbnQpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgaWYgKG5vZGVzLmxlbmd0aCA9PT0gMCkge1xuICAgIGNvbnN0IGVtcHR5ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInBcIik7XG4gICAgZW1wdHkuY2xhc3NOYW1lID0gXCJlbXB0eVwiO1xuICAgIGVtcHR5LnRleHRDb250ZW50ID0gXCLmmoLml6Dov73pl65cIjtcbiAgICB0cmVlQ29udGFpbmVyLnJlcGxhY2VDaGlsZHJlbihlbXB0eSk7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgeyByb290cyB9ID0gYnVpbGREaXJlY3RvcnlUcmVlKG5vZGVzKTtcbiAgdHJlZUNvbnRhaW5lci5yZXBsYWNlQ2hpbGRyZW4oLi4ucm9vdHMubWFwKChub2RlKSA9PiByZW5kZXJUcmVlTm9kZShub2RlKSkpO1xufVxuXG5mdW5jdGlvbiByZW5kZXJUcmVlTm9kZShub2RlOiBEaXJlY3RvcnlUcmVlTm9kZSkge1xuICBjb25zdCBpdGVtID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInNlY3Rpb25cIik7XG4gIGl0ZW0uY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGVcIjtcbiAgaXRlbS5zdHlsZS5zZXRQcm9wZXJ0eShcIi0tZGVwdGhcIiwgU3RyaW5nKG5vZGUuZGVwdGgpKTtcblxuICBjb25zdCBidXR0b24gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiYnV0dG9uXCIpO1xuICBidXR0b24uY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGUtYnV0dG9uXCI7XG4gIGJ1dHRvbi50eXBlID0gXCJidXR0b25cIjtcbiAgYnV0dG9uLmRhdGFzZXQubm9kZUlkID0gbm9kZS5pZDtcbiAgYnV0dG9uLnRpdGxlID0gbm9kZS50ZXh0O1xuXG4gIGNvbnN0IG1hcmtlciA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJzcGFuXCIpO1xuICBtYXJrZXIuY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGUtbWFya2VyXCI7XG4gIG1hcmtlci50ZXh0Q29udGVudCA9IG5vZGUuY2hpbGRyZW4ubGVuZ3RoID4gMCA/IFwi4pa+XCIgOiBcIlwiO1xuXG4gIGNvbnN0IHRleHQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3BhblwiKTtcbiAgdGV4dC5jbGFzc05hbWUgPSBcInRyZWUtbm9kZS10ZXh0XCI7XG4gIHRleHQudGV4dENvbnRlbnQgPSBub2RlLnRleHQ7XG5cbiAgYnV0dG9uLmFwcGVuZChtYXJrZXIsIHRleHQpO1xuICBidXR0b24uYWRkRXZlbnRMaXN0ZW5lcihcImNsaWNrXCIsICgpID0+IHtcbiAgICBtYXJrQWN0aXZlTm9kZShidXR0b24pO1xuICAgIHZvaWQgc2Nyb2xsVG9Tb3VyY2VNZXNzYWdlKG5vZGUpO1xuICB9KTtcblxuICBpdGVtLmFwcGVuZChidXR0b24pO1xuXG4gIGlmICghbm9kZS5jb2xsYXBzZWQgJiYgbm9kZS5jaGlsZHJlbi5sZW5ndGggPiAwKSB7XG4gICAgY29uc3QgY2hpbGRyZW4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiZGl2XCIpO1xuICAgIGNoaWxkcmVuLmNsYXNzTmFtZSA9IFwidHJlZS1ub2RlLWNoaWxkcmVuXCI7XG4gICAgY2hpbGRyZW4uYXBwZW5kKC4uLm5vZGUuY2hpbGRyZW4ubWFwKChjaGlsZCkgPT4gcmVuZGVyVHJlZU5vZGUoY2hpbGQpKSk7XG4gICAgaXRlbS5hcHBlbmQoY2hpbGRyZW4pO1xuICB9XG5cbiAgcmV0dXJuIGl0ZW07XG59XG5cbmFzeW5jIGZ1bmN0aW9uIHNjcm9sbFRvU291cmNlTWVzc2FnZShub2RlOiBEaXJlY3RvcnlUcmVlTm9kZSkge1xuICBpZiAoIWlzRG91YmFvUGFnZSgpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgZGlkU2Nyb2xsID0gYXdhaXQgc2Nyb2xsRG91YmFvVG9Ob2RlKG5vZGUpO1xuXG4gIGlmICghZGlkU2Nyb2xsKSB7XG4gICAgY29uc29sZS53YXJuKFwiW0FJIENhdGFsb2d1ZV0g5pyq6IO95a6a5L2N6LGG5YyF5raI5oGvXCIsIG5vZGUpO1xuICB9XG59XG5cbmZ1bmN0aW9uIG1hcmtBY3RpdmVOb2RlKGJ1dHRvbjogSFRNTEJ1dHRvbkVsZW1lbnQpIHtcbiAgY29uc3Qgcm9vdCA9IGJ1dHRvbi5nZXRSb290Tm9kZSgpO1xuXG4gIGlmICghKHJvb3QgaW5zdGFuY2VvZiBTaGFkb3dSb290KSkge1xuICAgIHJldHVybjtcbiAgfVxuXG4gIHJvb3QucXVlcnlTZWxlY3RvckFsbChcIi50cmVlLW5vZGUtYnV0dG9uLmlzLWFjdGl2ZVwiKS5mb3JFYWNoKChhY3RpdmVCdXR0b24pID0+IHtcbiAgICBhY3RpdmVCdXR0b24uY2xhc3NMaXN0LnJlbW92ZShcImlzLWFjdGl2ZVwiKTtcbiAgfSk7XG4gIGJ1dHRvbi5jbGFzc0xpc3QuYWRkKFwiaXMtYWN0aXZlXCIpO1xufVxuIiwiaW1wb3J0IHsgY3JlYXRlU2lkZWJhciB9IGZyb20gXCIuLi9zcmMvdWkvc2lkZWJhclwiO1xuXG5leHBvcnQgZGVmYXVsdCBkZWZpbmVDb250ZW50U2NyaXB0KHtcbiAgbWF0Y2hlczogW1xuICAgIFwiaHR0cHM6Ly93d3cuZG91YmFvLmNvbS8qXCIsXG4gICAgXCJodHRwczovL2NoYXRncHQuY29tLypcIixcbiAgICBcImh0dHBzOi8vY2hhdC5vcGVuYWkuY29tLypcIlxuICBdLFxuICBtYWluKCkge1xuICAgIGNyZWF0ZVNpZGViYXIoKTtcbiAgfVxufSk7XG4iLCIvLyNyZWdpb24gc3JjL3V0aWxzL2ludGVybmFsL2xvZ2dlci50c1xuZnVuY3Rpb24gcHJpbnQobWV0aG9kLCAuLi5hcmdzKSB7XG5cdGlmIChpbXBvcnQubWV0YS5lbnYuTU9ERSA9PT0gXCJwcm9kdWN0aW9uXCIpIHJldHVybjtcblx0aWYgKHR5cGVvZiBhcmdzWzBdID09PSBcInN0cmluZ1wiKSBtZXRob2QoYFt3eHRdICR7YXJncy5zaGlmdCgpfWAsIC4uLmFyZ3MpO1xuXHRlbHNlIG1ldGhvZChcIlt3eHRdXCIsIC4uLmFyZ3MpO1xufVxuLyoqIFdyYXBwZXIgYXJvdW5kIGBjb25zb2xlYCB3aXRoIGEgXCJbd3h0XVwiIHByZWZpeCAqL1xuY29uc3QgbG9nZ2VyID0ge1xuXHRkZWJ1ZzogKC4uLmFyZ3MpID0+IHByaW50KGNvbnNvbGUuZGVidWcsIC4uLmFyZ3MpLFxuXHRsb2c6ICguLi5hcmdzKSA9PiBwcmludChjb25zb2xlLmxvZywgLi4uYXJncyksXG5cdHdhcm46ICguLi5hcmdzKSA9PiBwcmludChjb25zb2xlLndhcm4sIC4uLmFyZ3MpLFxuXHRlcnJvcjogKC4uLmFyZ3MpID0+IHByaW50KGNvbnNvbGUuZXJyb3IsIC4uLmFyZ3MpXG59O1xuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBsb2dnZXIgfTtcbiIsIi8vICNyZWdpb24gc25pcHBldFxuZXhwb3J0IGNvbnN0IGJyb3dzZXIgPSBnbG9iYWxUaGlzLmJyb3dzZXI/LnJ1bnRpbWU/LmlkXG4gID8gZ2xvYmFsVGhpcy5icm93c2VyXG4gIDogZ2xvYmFsVGhpcy5jaHJvbWU7XG4vLyAjZW5kcmVnaW9uIHNuaXBwZXRcbiIsImltcG9ydCB7IGJyb3dzZXIgYXMgYnJvd3NlciQxIH0gZnJvbSBcIkB3eHQtZGV2L2Jyb3dzZXJcIjtcbi8vI3JlZ2lvbiBzcmMvYnJvd3Nlci50c1xuLyoqXG4qIENvbnRhaW5zIHRoZSBgYnJvd3NlcmAgZXhwb3J0IHdoaWNoIHlvdSBzaG91bGQgdXNlIHRvIGFjY2VzcyB0aGUgZXh0ZW5zaW9uXG4qIEFQSXMgaW4geW91ciBwcm9qZWN0OlxuKlxuKiBgYGB0c1xuKiBpbXBvcnQgeyBicm93c2VyIH0gZnJvbSAnd3h0L2Jyb3dzZXInO1xuKlxuKiBicm93c2VyLnJ1bnRpbWUub25JbnN0YWxsZWQuYWRkTGlzdGVuZXIoKCkgPT4ge1xuKiAgIC8vIC4uLlxuKiB9KTtcbiogYGBgXG4qXG4qIEBtb2R1bGUgd3h0L2Jyb3dzZXJcbiovXG5jb25zdCBicm93c2VyID0gYnJvd3NlciQxO1xuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBicm93c2VyIH07XG4iLCJpbXBvcnQgeyBicm93c2VyIH0gZnJvbSBcInd4dC9icm93c2VyXCI7XG4vLyNyZWdpb24gc3JjL3V0aWxzL2ludGVybmFsL2N1c3RvbS1ldmVudHMudHNcbnZhciBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50ID0gY2xhc3MgV3h0TG9jYXRpb25DaGFuZ2VFdmVudCBleHRlbmRzIEV2ZW50IHtcblx0c3RhdGljIEVWRU5UX05BTUUgPSBnZXRVbmlxdWVFdmVudE5hbWUoXCJ3eHQ6bG9jYXRpb25jaGFuZ2VcIik7XG5cdGNvbnN0cnVjdG9yKG5ld1VybCwgb2xkVXJsKSB7XG5cdFx0c3VwZXIoV3h0TG9jYXRpb25DaGFuZ2VFdmVudC5FVkVOVF9OQU1FLCB7fSk7XG5cdFx0dGhpcy5uZXdVcmwgPSBuZXdVcmw7XG5cdFx0dGhpcy5vbGRVcmwgPSBvbGRVcmw7XG5cdH1cbn07XG4vKipcbiogUmV0dXJucyBhbiBldmVudCBuYW1lIHVuaXF1ZSB0byB0aGUgZXh0ZW5zaW9uIGFuZCBjb250ZW50IHNjcmlwdCB0aGF0J3NcbiogcnVubmluZy5cbiovXG5mdW5jdGlvbiBnZXRVbmlxdWVFdmVudE5hbWUoZXZlbnROYW1lKSB7XG5cdHJldHVybiBgJHticm93c2VyPy5ydW50aW1lPy5pZH06JHtpbXBvcnQubWV0YS5lbnYuRU5UUllQT0lOVH06JHtldmVudE5hbWV9YDtcbn1cbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgV3h0TG9jYXRpb25DaGFuZ2VFdmVudCwgZ2V0VW5pcXVlRXZlbnROYW1lIH07XG4iLCJpbXBvcnQgeyBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50IH0gZnJvbSBcIi4vY3VzdG9tLWV2ZW50cy5tanNcIjtcbi8vI3JlZ2lvbiBzcmMvdXRpbHMvaW50ZXJuYWwvbG9jYXRpb24td2F0Y2hlci50c1xuY29uc3Qgc3VwcG9ydHNOYXZpZ2F0aW9uQXBpID0gdHlwZW9mIGdsb2JhbFRoaXMubmF2aWdhdGlvbj8uYWRkRXZlbnRMaXN0ZW5lciA9PT0gXCJmdW5jdGlvblwiO1xuLyoqXG4qIENyZWF0ZSBhIHV0aWwgdGhhdCB3YXRjaGVzIGZvciBVUkwgY2hhbmdlcywgZGlzcGF0Y2hpbmcgdGhlIGN1c3RvbSBldmVudCB3aGVuXG4qIGRldGVjdGVkLiBTdG9wcyB3YXRjaGluZyB3aGVuIGNvbnRlbnQgc2NyaXB0IGlzIGludmFsaWRhdGVkLiBVc2VzIE5hdmlnYXRpb25cbiogQVBJIHdoZW4gYXZhaWxhYmxlLCBvdGhlcndpc2UgZmFsbHMgYmFjayB0byBwb2xsaW5nLlxuKi9cbmZ1bmN0aW9uIGNyZWF0ZUxvY2F0aW9uV2F0Y2hlcihjdHgpIHtcblx0bGV0IGxhc3RVcmw7XG5cdGxldCB3YXRjaGluZyA9IGZhbHNlO1xuXHRyZXR1cm4geyBydW4oKSB7XG5cdFx0aWYgKHdhdGNoaW5nKSByZXR1cm47XG5cdFx0d2F0Y2hpbmcgPSB0cnVlO1xuXHRcdGxhc3RVcmwgPSBuZXcgVVJMKGxvY2F0aW9uLmhyZWYpO1xuXHRcdGlmIChzdXBwb3J0c05hdmlnYXRpb25BcGkpIGdsb2JhbFRoaXMubmF2aWdhdGlvbi5hZGRFdmVudExpc3RlbmVyKFwibmF2aWdhdGVcIiwgKGV2ZW50KSA9PiB7XG5cdFx0XHRjb25zdCBuZXdVcmwgPSBuZXcgVVJMKGV2ZW50LmRlc3RpbmF0aW9uLnVybCk7XG5cdFx0XHRpZiAobmV3VXJsLmhyZWYgPT09IGxhc3RVcmwuaHJlZikgcmV0dXJuO1xuXHRcdFx0d2luZG93LmRpc3BhdGNoRXZlbnQobmV3IFd4dExvY2F0aW9uQ2hhbmdlRXZlbnQobmV3VXJsLCBsYXN0VXJsKSk7XG5cdFx0XHRsYXN0VXJsID0gbmV3VXJsO1xuXHRcdH0sIHsgc2lnbmFsOiBjdHguc2lnbmFsIH0pO1xuXHRcdGVsc2UgY3R4LnNldEludGVydmFsKCgpID0+IHtcblx0XHRcdGNvbnN0IG5ld1VybCA9IG5ldyBVUkwobG9jYXRpb24uaHJlZik7XG5cdFx0XHRpZiAobmV3VXJsLmhyZWYgIT09IGxhc3RVcmwuaHJlZikge1xuXHRcdFx0XHR3aW5kb3cuZGlzcGF0Y2hFdmVudChuZXcgV3h0TG9jYXRpb25DaGFuZ2VFdmVudChuZXdVcmwsIGxhc3RVcmwpKTtcblx0XHRcdFx0bGFzdFVybCA9IG5ld1VybDtcblx0XHRcdH1cblx0XHR9LCAxZTMpO1xuXHR9IH07XG59XG4vLyNlbmRyZWdpb25cbmV4cG9ydCB7IGNyZWF0ZUxvY2F0aW9uV2F0Y2hlciB9O1xuIiwiaW1wb3J0IHsgbG9nZ2VyIH0gZnJvbSBcIi4vaW50ZXJuYWwvbG9nZ2VyLm1qc1wiO1xuaW1wb3J0IHsgZ2V0VW5pcXVlRXZlbnROYW1lIH0gZnJvbSBcIi4vaW50ZXJuYWwvY3VzdG9tLWV2ZW50cy5tanNcIjtcbmltcG9ydCB7IGNyZWF0ZUxvY2F0aW9uV2F0Y2hlciB9IGZyb20gXCIuL2ludGVybmFsL2xvY2F0aW9uLXdhdGNoZXIubWpzXCI7XG5pbXBvcnQgeyBicm93c2VyIH0gZnJvbSBcInd4dC9icm93c2VyXCI7XG4vLyNyZWdpb24gc3JjL3V0aWxzL2NvbnRlbnQtc2NyaXB0LWNvbnRleHQudHNcbi8qKlxuKiBJbXBsZW1lbnRzXG4qIFtgQWJvcnRDb250cm9sbGVyYF0oaHR0cHM6Ly9kZXZlbG9wZXIubW96aWxsYS5vcmcvZW4tVVMvZG9jcy9XZWIvQVBJL0Fib3J0Q29udHJvbGxlcikuXG4qIFVzZWQgdG8gZGV0ZWN0IGFuZCBzdG9wIGNvbnRlbnQgc2NyaXB0IGNvZGUgd2hlbiB0aGUgc2NyaXB0IGlzIGludmFsaWRhdGVkLlxuKlxuKiBJdCBhbHNvIHByb3ZpZGVzIHNldmVyYWwgdXRpbGl0aWVzIGxpa2UgYGN0eC5zZXRUaW1lb3V0YCBhbmRcbiogYGN0eC5zZXRJbnRlcnZhbGAgdGhhdCBzaG91bGQgYmUgdXNlZCBpbiBjb250ZW50IHNjcmlwdHMgaW5zdGVhZCBvZlxuKiBgd2luZG93LnNldFRpbWVvdXRgIG9yIGB3aW5kb3cuc2V0SW50ZXJ2YWxgLlxuKlxuKiBUbyBjcmVhdGUgY29udGV4dCBmb3IgdGVzdGluZywgeW91IGNhbiB1c2UgdGhlIGNsYXNzJ3MgY29uc3RydWN0b3I6XG4qXG4qIGBgYHRzXG4qIGltcG9ydCB7IENvbnRlbnRTY3JpcHRDb250ZXh0IH0gZnJvbSAnd3h0L3V0aWxzL2NvbnRlbnQtc2NyaXB0cy1jb250ZXh0JztcbipcbiogdGVzdCgnc3RvcmFnZSBsaXN0ZW5lciBzaG91bGQgYmUgcmVtb3ZlZCB3aGVuIGNvbnRleHQgaXMgaW52YWxpZGF0ZWQnLCAoKSA9PiB7XG4qICAgY29uc3QgY3R4ID0gbmV3IENvbnRlbnRTY3JpcHRDb250ZXh0KCd0ZXN0Jyk7XG4qICAgY29uc3QgaXRlbSA9IHN0b3JhZ2UuZGVmaW5lSXRlbSgnbG9jYWw6Y291bnQnLCB7IGRlZmF1bHRWYWx1ZTogMCB9KTtcbiogICBjb25zdCB3YXRjaGVyID0gdmkuZm4oKTtcbipcbiogICBjb25zdCB1bndhdGNoID0gaXRlbS53YXRjaCh3YXRjaGVyKTtcbiogICBjdHgub25JbnZhbGlkYXRlZCh1bndhdGNoKTsgLy8gTGlzdGVuIGZvciBpbnZhbGlkYXRlIGhlcmVcbipcbiogICBhd2FpdCBpdGVtLnNldFZhbHVlKDEpO1xuKiAgIGV4cGVjdCh3YXRjaGVyKS50b0JlQ2FsbGVkVGltZXMoMSk7XG4qICAgZXhwZWN0KHdhdGNoZXIpLnRvQmVDYWxsZWRXaXRoKDEsIDApO1xuKlxuKiAgIGN0eC5ub3RpZnlJbnZhbGlkYXRlZCgpOyAvLyBVc2UgdGhpcyBmdW5jdGlvbiB0byBpbnZhbGlkYXRlIHRoZSBjb250ZXh0XG4qICAgYXdhaXQgaXRlbS5zZXRWYWx1ZSgyKTtcbiogICBleHBlY3Qod2F0Y2hlcikudG9CZUNhbGxlZFRpbWVzKDEpO1xuKiB9KTtcbiogYGBgXG4qL1xudmFyIENvbnRlbnRTY3JpcHRDb250ZXh0ID0gY2xhc3MgQ29udGVudFNjcmlwdENvbnRleHQge1xuXHRzdGF0aWMgU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFID0gZ2V0VW5pcXVlRXZlbnROYW1lKFwid3h0OmNvbnRlbnQtc2NyaXB0LXN0YXJ0ZWRcIik7XG5cdGlkO1xuXHRhYm9ydENvbnRyb2xsZXI7XG5cdGxvY2F0aW9uV2F0Y2hlciA9IGNyZWF0ZUxvY2F0aW9uV2F0Y2hlcih0aGlzKTtcblx0Y29uc3RydWN0b3IoY29udGVudFNjcmlwdE5hbWUsIG9wdGlvbnMpIHtcblx0XHR0aGlzLmNvbnRlbnRTY3JpcHROYW1lID0gY29udGVudFNjcmlwdE5hbWU7XG5cdFx0dGhpcy5vcHRpb25zID0gb3B0aW9ucztcblx0XHR0aGlzLmlkID0gTWF0aC5yYW5kb20oKS50b1N0cmluZygzNikuc2xpY2UoMik7XG5cdFx0dGhpcy5hYm9ydENvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG5cdFx0dGhpcy5zdG9wT2xkU2NyaXB0cygpO1xuXHRcdHRoaXMubGlzdGVuRm9yTmV3ZXJTY3JpcHRzKCk7XG5cdH1cblx0Z2V0IHNpZ25hbCgpIHtcblx0XHRyZXR1cm4gdGhpcy5hYm9ydENvbnRyb2xsZXIuc2lnbmFsO1xuXHR9XG5cdGFib3J0KHJlYXNvbikge1xuXHRcdHJldHVybiB0aGlzLmFib3J0Q29udHJvbGxlci5hYm9ydChyZWFzb24pO1xuXHR9XG5cdGdldCBpc0ludmFsaWQoKSB7XG5cdFx0aWYgKGJyb3dzZXIucnVudGltZT8uaWQgPT0gbnVsbCkgdGhpcy5ub3RpZnlJbnZhbGlkYXRlZCgpO1xuXHRcdHJldHVybiB0aGlzLnNpZ25hbC5hYm9ydGVkO1xuXHR9XG5cdGdldCBpc1ZhbGlkKCkge1xuXHRcdHJldHVybiAhdGhpcy5pc0ludmFsaWQ7XG5cdH1cblx0LyoqXG5cdCogQWRkIGEgbGlzdGVuZXIgdGhhdCBpcyBjYWxsZWQgd2hlbiB0aGUgY29udGVudCBzY3JpcHQncyBjb250ZXh0IGlzXG5cdCogaW52YWxpZGF0ZWQuXG5cdCpcblx0KiBAZXhhbXBsZVxuXHQqICAgYnJvd3Nlci5ydW50aW1lLm9uTWVzc2FnZS5hZGRMaXN0ZW5lcihjYik7XG5cdCogICBjb25zdCByZW1vdmVJbnZhbGlkYXRlZExpc3RlbmVyID0gY3R4Lm9uSW52YWxpZGF0ZWQoKCkgPT4ge1xuXHQqICAgICBicm93c2VyLnJ1bnRpbWUub25NZXNzYWdlLnJlbW92ZUxpc3RlbmVyKGNiKTtcblx0KiAgIH0pO1xuXHQqICAgLy8gLi4uXG5cdCogICByZW1vdmVJbnZhbGlkYXRlZExpc3RlbmVyKCk7XG5cdCpcblx0KiBAcmV0dXJucyBBIGZ1bmN0aW9uIHRvIHJlbW92ZSB0aGUgbGlzdGVuZXIuXG5cdCovXG5cdG9uSW52YWxpZGF0ZWQoY2IpIHtcblx0XHR0aGlzLnNpZ25hbC5hZGRFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgY2IpO1xuXHRcdHJldHVybiAoKSA9PiB0aGlzLnNpZ25hbC5yZW1vdmVFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgY2IpO1xuXHR9XG5cdC8qKlxuXHQqIFJldHVybiBhIHByb21pc2UgdGhhdCBuZXZlciByZXNvbHZlcy4gVXNlZnVsIGlmIHlvdSBoYXZlIGFuIGFzeW5jIGZ1bmN0aW9uXG5cdCogdGhhdCBzaG91bGRuJ3QgcnVuIGFmdGVyIHRoZSBjb250ZXh0IGlzIGV4cGlyZWQuXG5cdCpcblx0KiBAZXhhbXBsZVxuXHQqICAgY29uc3QgZ2V0VmFsdWVGcm9tU3RvcmFnZSA9IGFzeW5jICgpID0+IHtcblx0KiAgICAgaWYgKGN0eC5pc0ludmFsaWQpIHJldHVybiBjdHguYmxvY2soKTtcblx0KlxuXHQqICAgICAvLyAuLi5cblx0KiAgIH07XG5cdCovXG5cdGJsb2NrKCkge1xuXHRcdHJldHVybiBuZXcgUHJvbWlzZSgoKSA9PiB7fSk7XG5cdH1cblx0LyoqXG5cdCogV3JhcHBlciBhcm91bmQgYHdpbmRvdy5zZXRJbnRlcnZhbGAgdGhhdCBhdXRvbWF0aWNhbGx5IGNsZWFycyB0aGUgaW50ZXJ2YWxcblx0KiB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogSW50ZXJ2YWxzIGNhbiBiZSBjbGVhcmVkIGJ5IGNhbGxpbmcgdGhlIG5vcm1hbCBgY2xlYXJJbnRlcnZhbGAgZnVuY3Rpb24uXG5cdCovXG5cdHNldEludGVydmFsKGhhbmRsZXIsIHRpbWVvdXQpIHtcblx0XHRjb25zdCBpZCA9IHNldEludGVydmFsKCgpID0+IHtcblx0XHRcdGlmICh0aGlzLmlzVmFsaWQpIGhhbmRsZXIoKTtcblx0XHR9LCB0aW1lb3V0KTtcblx0XHR0aGlzLm9uSW52YWxpZGF0ZWQoKCkgPT4gY2xlYXJJbnRlcnZhbChpZCkpO1xuXHRcdHJldHVybiBpZDtcblx0fVxuXHQvKipcblx0KiBXcmFwcGVyIGFyb3VuZCBgd2luZG93LnNldFRpbWVvdXRgIHRoYXQgYXV0b21hdGljYWxseSBjbGVhcnMgdGhlIGludGVydmFsXG5cdCogd2hlbiBpbnZhbGlkYXRlZC5cblx0KlxuXHQqIFRpbWVvdXRzIGNhbiBiZSBjbGVhcmVkIGJ5IGNhbGxpbmcgdGhlIG5vcm1hbCBgc2V0VGltZW91dGAgZnVuY3Rpb24uXG5cdCovXG5cdHNldFRpbWVvdXQoaGFuZGxlciwgdGltZW91dCkge1xuXHRcdGNvbnN0IGlkID0gc2V0VGltZW91dCgoKSA9PiB7XG5cdFx0XHRpZiAodGhpcy5pc1ZhbGlkKSBoYW5kbGVyKCk7XG5cdFx0fSwgdGltZW91dCk7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGNsZWFyVGltZW91dChpZCkpO1xuXHRcdHJldHVybiBpZDtcblx0fVxuXHQvKipcblx0KiBXcmFwcGVyIGFyb3VuZCBgd2luZG93LnJlcXVlc3RBbmltYXRpb25GcmFtZWAgdGhhdCBhdXRvbWF0aWNhbGx5IGNhbmNlbHNcblx0KiB0aGUgcmVxdWVzdCB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogQ2FsbGJhY2tzIGNhbiBiZSBjYW5jZWxlZCBieSBjYWxsaW5nIHRoZSBub3JtYWwgYGNhbmNlbEFuaW1hdGlvbkZyYW1lYFxuXHQqIGZ1bmN0aW9uLlxuXHQqL1xuXHRyZXF1ZXN0QW5pbWF0aW9uRnJhbWUoY2FsbGJhY2spIHtcblx0XHRjb25zdCBpZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSgoLi4uYXJncykgPT4ge1xuXHRcdFx0aWYgKHRoaXMuaXNWYWxpZCkgY2FsbGJhY2soLi4uYXJncyk7XG5cdFx0fSk7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGNhbmNlbEFuaW1hdGlvbkZyYW1lKGlkKSk7XG5cdFx0cmV0dXJuIGlkO1xuXHR9XG5cdC8qKlxuXHQqIFdyYXBwZXIgYXJvdW5kIGB3aW5kb3cucmVxdWVzdElkbGVDYWxsYmFja2AgdGhhdCBhdXRvbWF0aWNhbGx5IGNhbmNlbHMgdGhlXG5cdCogcmVxdWVzdCB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogQ2FsbGJhY2tzIGNhbiBiZSBjYW5jZWxlZCBieSBjYWxsaW5nIHRoZSBub3JtYWwgYGNhbmNlbElkbGVDYWxsYmFja2Bcblx0KiBmdW5jdGlvbi5cblx0Ki9cblx0cmVxdWVzdElkbGVDYWxsYmFjayhjYWxsYmFjaywgb3B0aW9ucykge1xuXHRcdGNvbnN0IGlkID0gcmVxdWVzdElkbGVDYWxsYmFjaygoLi4uYXJncykgPT4ge1xuXHRcdFx0aWYgKCF0aGlzLnNpZ25hbC5hYm9ydGVkKSBjYWxsYmFjayguLi5hcmdzKTtcblx0XHR9LCBvcHRpb25zKTtcblx0XHR0aGlzLm9uSW52YWxpZGF0ZWQoKCkgPT4gY2FuY2VsSWRsZUNhbGxiYWNrKGlkKSk7XG5cdFx0cmV0dXJuIGlkO1xuXHR9XG5cdGFkZEV2ZW50TGlzdGVuZXIodGFyZ2V0LCB0eXBlLCBoYW5kbGVyLCBvcHRpb25zKSB7XG5cdFx0aWYgKHR5cGUgPT09IFwid3h0OmxvY2F0aW9uY2hhbmdlXCIpIHtcblx0XHRcdGlmICh0aGlzLmlzVmFsaWQpIHRoaXMubG9jYXRpb25XYXRjaGVyLnJ1bigpO1xuXHRcdH1cblx0XHR0YXJnZXQuYWRkRXZlbnRMaXN0ZW5lcj8uKHR5cGUuc3RhcnRzV2l0aChcInd4dDpcIikgPyBnZXRVbmlxdWVFdmVudE5hbWUodHlwZSkgOiB0eXBlLCBoYW5kbGVyLCB7XG5cdFx0XHQuLi5vcHRpb25zLFxuXHRcdFx0c2lnbmFsOiB0aGlzLnNpZ25hbFxuXHRcdH0pO1xuXHR9XG5cdC8qKlxuXHQqIEBpbnRlcm5hbFxuXHQqIEFib3J0IHRoZSBhYm9ydCBjb250cm9sbGVyIGFuZCBleGVjdXRlIGFsbCBgb25JbnZhbGlkYXRlZGAgbGlzdGVuZXJzLlxuXHQqL1xuXHRub3RpZnlJbnZhbGlkYXRlZCgpIHtcblx0XHR0aGlzLmFib3J0KFwiQ29udGVudCBzY3JpcHQgY29udGV4dCBpbnZhbGlkYXRlZFwiKTtcblx0XHRsb2dnZXIuZGVidWcoYENvbnRlbnQgc2NyaXB0IFwiJHt0aGlzLmNvbnRlbnRTY3JpcHROYW1lfVwiIGNvbnRleHQgaW52YWxpZGF0ZWRgKTtcblx0fVxuXHRzdG9wT2xkU2NyaXB0cygpIHtcblx0XHRkb2N1bWVudC5kaXNwYXRjaEV2ZW50KG5ldyBDdXN0b21FdmVudChDb250ZW50U2NyaXB0Q29udGV4dC5TQ1JJUFRfU1RBUlRFRF9NRVNTQUdFX1RZUEUsIHsgZGV0YWlsOiB7XG5cdFx0XHRjb250ZW50U2NyaXB0TmFtZTogdGhpcy5jb250ZW50U2NyaXB0TmFtZSxcblx0XHRcdG1lc3NhZ2VJZDogdGhpcy5pZFxuXHRcdH0gfSkpO1xuXHRcdGlmICghdGhpcy5vcHRpb25zPy5ub1NjcmlwdFN0YXJ0ZWRQb3N0TWVzc2FnZSkgd2luZG93LnBvc3RNZXNzYWdlKHtcblx0XHRcdHR5cGU6IENvbnRlbnRTY3JpcHRDb250ZXh0LlNDUklQVF9TVEFSVEVEX01FU1NBR0VfVFlQRSxcblx0XHRcdGNvbnRlbnRTY3JpcHROYW1lOiB0aGlzLmNvbnRlbnRTY3JpcHROYW1lLFxuXHRcdFx0bWVzc2FnZUlkOiB0aGlzLmlkXG5cdFx0fSwgXCIqXCIpO1xuXHR9XG5cdHZlcmlmeVNjcmlwdFN0YXJ0ZWRFdmVudChldmVudCkge1xuXHRcdGNvbnN0IGlzU2FtZUNvbnRlbnRTY3JpcHQgPSBldmVudC5kZXRhaWw/LmNvbnRlbnRTY3JpcHROYW1lID09PSB0aGlzLmNvbnRlbnRTY3JpcHROYW1lO1xuXHRcdGNvbnN0IGlzRnJvbVNlbGYgPSBldmVudC5kZXRhaWw/Lm1lc3NhZ2VJZCA9PT0gdGhpcy5pZDtcblx0XHRyZXR1cm4gaXNTYW1lQ29udGVudFNjcmlwdCAmJiAhaXNGcm9tU2VsZjtcblx0fVxuXHRsaXN0ZW5Gb3JOZXdlclNjcmlwdHMoKSB7XG5cdFx0Y29uc3QgY2IgPSAoZXZlbnQpID0+IHtcblx0XHRcdGlmICghKGV2ZW50IGluc3RhbmNlb2YgQ3VzdG9tRXZlbnQpIHx8ICF0aGlzLnZlcmlmeVNjcmlwdFN0YXJ0ZWRFdmVudChldmVudCkpIHJldHVybjtcblx0XHRcdHRoaXMubm90aWZ5SW52YWxpZGF0ZWQoKTtcblx0XHR9O1xuXHRcdGRvY3VtZW50LmFkZEV2ZW50TGlzdGVuZXIoQ29udGVudFNjcmlwdENvbnRleHQuU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFLCBjYik7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGRvY3VtZW50LnJlbW92ZUV2ZW50TGlzdGVuZXIoQ29udGVudFNjcmlwdENvbnRleHQuU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFLCBjYikpO1xuXHR9XG59O1xuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBDb250ZW50U2NyaXB0Q29udGV4dCB9O1xuIl0sInhfZ29vZ2xlX2lnbm9yZUxpc3QiOlswLDgsOSwxMCwxMSwxMiwxM10sIm1hcHBpbmdzIjoiOztDQUNBLFNBQVMsb0JBQW9CLFlBQVk7RUFDeEMsT0FBTztDQUNSOzs7Q0NVQSxTQUFnQixtQkFBbUIsT0FBNkM7RUFDOUUsTUFBTSxjQUFjLENBQUMsR0FBRyxLQUFLLENBQUMsQ0FBQyxLQUFLLGdCQUFnQjtFQUNwRCxNQUFNLDJCQUFXLElBQUksSUFBK0I7RUFDcEQsTUFBTSxxQ0FBcUIsSUFBSSxJQUF3QztFQUN2RSxNQUFNLFlBQXNCLENBQUM7RUFDN0IsTUFBTSxXQUFxQixDQUFDO0VBRTVCLEtBQUssTUFBTSxRQUFRLGFBQ2pCLFNBQVMsSUFBSSxLQUFLLElBQUk7R0FDcEIsR0FBRztHQUNILFVBQVUsQ0FBQztHQUNYLE9BQU87RUFDVCxDQUFDO0VBR0gsS0FBSyxNQUFNLFFBQVEsU0FBUyxPQUFPLEdBQUc7R0FDcEMsSUFBSSxXQUFXLEtBQUs7R0FFcEIsSUFBSSxZQUFZLENBQUMsU0FBUyxJQUFJLFFBQVEsR0FBRztJQUN2QyxVQUFVLEtBQUssS0FBSyxFQUFFO0lBQ3RCLFdBQVc7R0FDYjtHQUVBLElBQUksWUFBWSxhQUFhLEtBQUssSUFBSSxVQUFVLFFBQVEsR0FBRztJQUN6RCxTQUFTLEtBQUssS0FBSyxFQUFFO0lBQ3JCLFdBQVc7R0FDYjtHQUVBLE1BQU0sV0FBVyxtQkFBbUIsSUFBSSxRQUFRLEtBQUssQ0FBQztHQUN0RCxTQUFTLEtBQUssSUFBSTtHQUNsQixtQkFBbUIsSUFBSSxVQUFVLFFBQVE7RUFDM0M7RUFFQSxlQUFlLE1BQU0sR0FBRyxrQkFBa0I7RUFFMUMsT0FBTztHQUNMLE9BQU8sbUJBQW1CLElBQUksSUFBSSxLQUFLLENBQUM7R0FDeEM7R0FDQTtFQUNGO0NBQ0Y7Q0FFQSxTQUFTLGVBQ1AsVUFDQSxPQUNBLG9CQUNBO0VBQ0EsTUFBTSxXQUFXLG1CQUFtQixJQUFJLFFBQVEsS0FBSyxDQUFDO0VBRXRELEtBQUssTUFBTSxTQUFTLFVBQVU7R0FDNUIsTUFBTSxRQUFRO0dBQ2QsTUFBTSxXQUFXLG1CQUFtQixJQUFJLE1BQU0sRUFBRSxLQUFLLENBQUM7R0FDdEQsZUFBZSxNQUFNLElBQUksUUFBUSxHQUFHLGtCQUFrQjtFQUN4RDtDQUNGO0NBRUEsU0FBUyxhQUNQLFFBQ0EsVUFDQSxVQUNBO0VBQ0EsSUFBSSxrQkFBaUM7RUFDckMsTUFBTSwwQkFBVSxJQUFJLElBQVk7RUFFaEMsT0FBTyxpQkFBaUI7R0FDdEIsSUFBSSxvQkFBb0IsUUFDdEIsT0FBTztHQUdULElBQUksUUFBUSxJQUFJLGVBQWUsR0FDN0IsT0FBTztHQUdULFFBQVEsSUFBSSxlQUFlO0dBQzNCLGtCQUFrQixTQUFTLElBQUksZUFBZSxDQUFDLEVBQUUsWUFBWTtFQUMvRDtFQUVBLE9BQU87Q0FDVDtDQUVBLFNBQVMsaUJBQWlCLE1BQWdCLE9BQWlCO0VBQ3pELElBQUksS0FBSyxVQUFVLE1BQU0sT0FDdkIsT0FBTyxLQUFLLFFBQVEsTUFBTTtFQUc1QixPQUFPLEtBQUssWUFBWSxNQUFNO0NBQ2hDOzs7Q0NuR0EsSUFBTSxtQkFBbUI7O0NBR3pCLFNBQWdCLGlCQUFpQixPQUFlO0VBQzlDLE9BQU8sTUFBTSxRQUFRLG1CQUFtQixHQUFHO0NBQzdDOztDQUdBLFNBQWdCLGdCQUFnQixRQUFnQjtFQUM5QyxPQUFPLGdCQUFnQixpQkFBaUIsTUFBTTtDQUNoRDs7Q0FHQSxTQUFnQixpQkFBaUIsU0FBc0IsUUFBZ0I7RUFDckUsUUFBUSxhQUFhLGtCQUFrQixnQkFBZ0IsTUFBTSxDQUFDO0NBQ2hFOztDQUdBLFNBQWdCLHdCQUF3QixNQUFrQixRQUFnQjtFQUN4RSxNQUFNLFdBQVcsZ0JBQWdCLE1BQU07RUFDdkMsT0FBTyxLQUFLLGNBQ1YsSUFBSSxpQkFBaUIsSUFBSSxTQUFTLEdBQ3BDO0NBQ0Y7Ozs7Q0N0QkEsU0FBZ0IscUJBQXFCLE1BQWM7RUFDakQsT0FBTyxLQUNKLFFBQVEsMEJBQTBCLEVBQUUsQ0FBQyxDQUNyQyxRQUFRLFFBQVEsR0FBRyxDQUFDLENBQ3BCLEtBQUs7Q0FDVjs7Q0FHQSxlQUFzQixTQUFTLE1BQWM7RUFDM0MsTUFBTSxpQkFBaUIscUJBQXFCLElBQUk7RUFDaEQsTUFBTSxRQUFRLElBQUksWUFBWSxDQUFDLENBQUMsT0FBTyxjQUFjO0VBQ3JELE1BQU0sU0FBUyxNQUFNLE9BQU8sT0FBTyxPQUFPLFdBQVcsS0FBSztFQUUxRCxPQUFPLENBQUMsR0FBRyxJQUFJLFdBQVcsTUFBTSxDQUFDLENBQUMsQ0FDL0IsS0FBSyxTQUFTLEtBQUssU0FBUyxFQUFFLENBQUMsQ0FBQyxTQUFTLEdBQUcsR0FBRyxDQUFDLENBQUMsQ0FDakQsS0FBSyxFQUFFO0NBQ1o7Ozs7Q0NEQSxlQUFzQix5QkFBeUIsRUFDN0MsVUFDQSxlQUM0QztFQUM1QyxNQUFNLGFBQXdDLENBQUM7RUFFL0MsS0FBSyxNQUFNLENBQUMsT0FBTyxZQUFZLFNBQVMsUUFBUSxHQUM5QyxXQUFXLEtBQUs7R0FDZDtHQUNBLE9BQU8sUUFBUTtHQUNmLFVBQVUsTUFBTSxTQUFTLFlBQVksT0FBTyxDQUFDO0VBQy9DLENBQUM7RUFHSCxPQUFPO0NBQ1Q7O0NBR0EsZUFBc0IscUJBQXFCLFNBQXNDO0VBQy9FLE1BQU0sYUFBYSxNQUFNLHlCQUF5QixPQUFPO0VBQ3pELE9BQU8sMkJBQTJCLFFBQVEsTUFBTSxVQUFVLENBQUMsRUFBRSxXQUFXO0NBQzFFOztDQUdBLFNBQWdCLDJCQUNkLE1BQ0EsWUFDQTtFQUNBLE1BQU0scUJBQXFCLFdBQVcsUUFDbkMsY0FBYyxVQUFVLGFBQWEsS0FBSyxRQUM3QztFQUVBLElBQUksbUJBQW1CLFVBQVUsR0FDL0IsT0FBTyxtQkFBbUIsTUFBTTtFQUdsQyxPQUFPLG1CQUFtQixNQUN2QixNQUFNLFVBQ0wsS0FBSyxJQUFJLEtBQUssUUFBUSxLQUFLLEtBQUssSUFBSSxLQUFLLElBQUksTUFBTSxRQUFRLEtBQUssS0FBSyxDQUN6RSxDQUFDLENBQUMsTUFBTTtDQUNWOzs7Q0NqREEsSUFBTSxzQkFBc0I7Q0FDNUIsSUFBTSx1QkFBdUI7Q0FDN0IsSUFBTSxzQkFBc0I7Q0FDNUIsSUFBTSxtQkFBbUI7O0NBR3pCLFNBQWdCLGFBQWEsV0FBcUIsT0FBTyxVQUFVO0VBQ2pFLE9BQU8sU0FBUyxhQUFhLG9CQUFvQixTQUFTLFNBQVMsV0FBVyxRQUFRO0NBQ3hGOztDQVNBLGVBQXNCLG1CQUNwQixNQUNBLE9BQW1CLFVBQ25CO0VBQ0EsTUFBTSxrQkFBa0Isd0JBQXdCLE1BQU0sS0FBSyxFQUFFO0VBRTdELElBQUksaUJBQWlCO0dBQ25CLHNCQUFzQixlQUFlO0dBQ3JDLE9BQU87RUFDVDtFQUVBLE1BQU0sZ0JBQWdCLE1BQU0sNEJBQTRCLE1BQU0sSUFBSTtFQUVsRSxJQUFJLGVBQWU7R0FDakIsaUJBQWlCLGVBQWUsS0FBSyxFQUFFO0dBQ3ZDLHNCQUFzQixhQUFhO0dBQ25DLE9BQU87RUFDVDtFQUVBLE9BQU8sK0JBQStCLE1BQU0sSUFBSTtDQUNsRDs7Q0FHQSxTQUFnQiw2QkFBNkIsT0FBbUIsVUFBVTtFQUN4RSxPQUFPLE1BQU0sS0FBSyxLQUFLLGlCQUE4QixtQkFBbUIsQ0FBQyxDQUFDLENBQ3ZFLE9BQU8sMEJBQTBCO0NBQ3RDOztDQUdBLFNBQWdCLDZCQUE2QixTQUFzQjtFQUVqRSxRQURlLFFBQVEsY0FBMkIsb0JBQzFDLEtBQVUsUUFBQSxDQUFTO0NBQzdCOztDQUdBLFNBQWdCLHlCQUF5QixPQUFtQixVQUFVO0VBR3BFLE9BRmtCLE1BQU0sS0FBSyxLQUFLLGlCQUE4QixXQUFXLENBRXBFLENBQUEsQ0FBVSxNQUFNLFlBQVk7R0FDakMsT0FDRSxRQUFRLGVBQWUsUUFBUSxnQkFDL0IsUUFBUSxjQUFjLG1CQUFtQjtFQUU3QyxDQUFDLEtBQUs7Q0FDUjs7Q0FHQSxTQUFTLDJCQUEyQixTQUFzQjtFQUN4RCxPQUNFLFFBQVEsVUFBVSxTQUFTLGFBQWEsS0FDeEMsUUFBUSxRQUFRLGNBQWMsb0JBQW9CLENBQUM7Q0FFdkQ7O0NBR0EsZUFBZSw0QkFDYixNQUNBLE1BQ0E7RUFDQSxNQUFNLGdCQUFnQiw0QkFBNEIsTUFBTSxJQUFJO0VBRTVELElBQUksaUJBQWlCLDJCQUEyQixhQUFhLEdBQzNELE9BQU87RUFHVCxPQUFPLHFCQUFxQjtHQUMxQjtHQUNBLFVBQVUsNkJBQTZCLElBQUk7R0FDM0MsYUFBYTtFQUNmLENBQUM7Q0FDSDs7Q0FHQSxTQUFTLDRCQUE0QixNQUFnQixNQUFrQjtFQUNyRSxJQUFJLENBQUMsS0FBSyxpQkFDUixPQUFPO0VBR1QsT0FBTyxLQUFLLGNBQ1YscUJBQXFCLEtBQUssZ0JBQWdCLEdBQzVDO0NBQ0Y7O0NBR0EsZUFBZSwrQkFDYixNQUNBLE1BQ0E7RUFDQSxNQUFNLFdBQVcseUJBQXlCLElBQUk7RUFFOUMsSUFBSSxDQUFDLFVBQ0gsT0FBTztFQUdULEtBQUssSUFBSSxVQUFVLEdBQUcsVUFBVSxxQkFBcUIsV0FBVyxHQUFHO0dBQ2pFLE1BQU0sa0JBQWtCLFNBQVM7R0FDakMsMEJBQTBCLFFBQVE7R0FDbEMsTUFBTSxLQUFLLGdCQUFnQjtHQUUzQixNQUFNLFVBQVUsTUFBTSw0QkFBNEIsTUFBTSxJQUFJO0dBRTVELElBQUksU0FBUztJQUNYLGlCQUFpQixTQUFTLEtBQUssRUFBRTtJQUNqQyxzQkFBc0IsT0FBTztJQUM3QixPQUFPO0dBQ1Q7R0FFQSxJQUFJLFNBQVMsY0FBYyxtQkFBbUIsU0FBUyxhQUFhLEdBQ2xFO0VBRUo7RUFFQSxPQUFPO0NBQ1Q7O0NBR0EsU0FBUywwQkFBMEIsVUFBdUI7RUFDeEQsU0FBUyxTQUFTO0dBQ2hCLEtBQUssQ0FBQyxLQUFLLElBQUksU0FBUyxlQUFlLEtBQU0sR0FBRztHQUNoRCxVQUFVO0VBQ1osQ0FBQztDQUNIOztDQUdBLFNBQVMsc0JBQXNCLFNBQXNCO0VBQ25ELFFBQVEsZUFBZTtHQUNyQixPQUFPO0dBQ1AsUUFBUTtHQUNSLFVBQVU7RUFDWixDQUFDO0NBQ0g7O0NBR0EsU0FBUyxLQUFLLElBQVk7RUFDeEIsT0FBTyxJQUFJLFNBQVMsWUFBWSxPQUFPLFdBQVcsU0FBUyxFQUFFLENBQUM7Q0FDaEU7Ozs7Ozs7OztDQ3pKQSxJQUFNLGtCQUFrQjtDQUV4QixTQUFnQixnQkFBZ0I7RUFDOUIsSUFBSSxTQUFTLGVBQWUsZUFBZSxHQUN6QztFQUdGLE1BQU0sT0FBTyxTQUFTLGNBQWMsS0FBSztFQUN6QyxLQUFLLEtBQUs7RUFDVixTQUFTLGdCQUFnQixPQUFPLElBQUk7RUFFcEMsTUFBTSxTQUFTLEtBQUssYUFBYSxFQUFFLE1BQU0sT0FBTyxDQUFDO0VBQ2pELE9BQU8sT0FBTyxZQUFZLEdBQUcsWUFBWSxDQUFDO0VBQzFDLFdBQVcsUUFBUSxDQUFDLENBQUM7Q0FDdkI7Q0FFQSxTQUFTLGNBQWM7RUFDckIsTUFBTSxXQUFXLFNBQVMsY0FBYyxVQUFVO0VBQ2xELFNBQVMsWUFBWSxnQkFBZ0IsS0FBSztFQUMxQyxPQUFPLFNBQVMsUUFBUSxVQUFVLElBQUk7Q0FDeEM7Q0FFQSxTQUFTLGNBQWM7RUFDckIsTUFBTSxRQUFRLFNBQVMsY0FBYyxPQUFPO0VBQzVDLE1BQU0sY0FBYztFQUNwQixPQUFPO0NBQ1Q7Q0FFQSxTQUFTLFdBQVcsTUFBa0IsT0FBbUI7RUFDdkQsTUFBTSxnQkFBZ0IsS0FBSyxjQUFjLE9BQU87RUFFaEQsSUFBSSxFQUFFLHlCQUF5QixjQUM3QjtFQUdGLElBQUksTUFBTSxXQUFXLEdBQUc7R0FDdEIsTUFBTSxRQUFRLFNBQVMsY0FBYyxHQUFHO0dBQ3hDLE1BQU0sWUFBWTtHQUNsQixNQUFNLGNBQWM7R0FDcEIsY0FBYyxnQkFBZ0IsS0FBSztHQUNuQztFQUNGO0VBRUEsTUFBTSxFQUFFLFVBQVUsbUJBQW1CLEtBQUs7RUFDMUMsY0FBYyxnQkFBZ0IsR0FBRyxNQUFNLEtBQUssU0FBUyxlQUFlLElBQUksQ0FBQyxDQUFDO0NBQzVFO0NBRUEsU0FBUyxlQUFlLE1BQXlCO0VBQy9DLE1BQU0sT0FBTyxTQUFTLGNBQWMsU0FBUztFQUM3QyxLQUFLLFlBQVk7RUFDakIsS0FBSyxNQUFNLFlBQVksV0FBVyxPQUFPLEtBQUssS0FBSyxDQUFDO0VBRXBELE1BQU0sU0FBUyxTQUFTLGNBQWMsUUFBUTtFQUM5QyxPQUFPLFlBQVk7RUFDbkIsT0FBTyxPQUFPO0VBQ2QsT0FBTyxRQUFRLFNBQVMsS0FBSztFQUM3QixPQUFPLFFBQVEsS0FBSztFQUVwQixNQUFNLFNBQVMsU0FBUyxjQUFjLE1BQU07RUFDNUMsT0FBTyxZQUFZO0VBQ25CLE9BQU8sY0FBYyxLQUFLLFNBQVMsU0FBUyxJQUFJLE1BQU07RUFFdEQsTUFBTSxPQUFPLFNBQVMsY0FBYyxNQUFNO0VBQzFDLEtBQUssWUFBWTtFQUNqQixLQUFLLGNBQWMsS0FBSztFQUV4QixPQUFPLE9BQU8sUUFBUSxJQUFJO0VBQzFCLE9BQU8saUJBQWlCLGVBQWU7R0FDckMsZUFBZSxNQUFNO0dBQ3JCLHNCQUEyQixJQUFJO0VBQ2pDLENBQUM7RUFFRCxLQUFLLE9BQU8sTUFBTTtFQUVsQixJQUFJLENBQUMsS0FBSyxhQUFhLEtBQUssU0FBUyxTQUFTLEdBQUc7R0FDL0MsTUFBTSxXQUFXLFNBQVMsY0FBYyxLQUFLO0dBQzdDLFNBQVMsWUFBWTtHQUNyQixTQUFTLE9BQU8sR0FBRyxLQUFLLFNBQVMsS0FBSyxVQUFVLGVBQWUsS0FBSyxDQUFDLENBQUM7R0FDdEUsS0FBSyxPQUFPLFFBQVE7RUFDdEI7RUFFQSxPQUFPO0NBQ1Q7Q0FFQSxlQUFlLHNCQUFzQixNQUF5QjtFQUM1RCxJQUFJLENBQUMsYUFBYSxHQUNoQjtFQUtGLElBQUksQ0FBQyxNQUZtQixtQkFBbUIsSUFBSSxHQUc3QyxRQUFRLEtBQUssMkJBQTJCLElBQUk7Q0FFaEQ7Q0FFQSxTQUFTLGVBQWUsUUFBMkI7RUFDakQsTUFBTSxPQUFPLE9BQU8sWUFBWTtFQUVoQyxJQUFJLEVBQUUsZ0JBQWdCLGFBQ3BCO0VBR0YsS0FBSyxpQkFBaUIsNkJBQTZCLENBQUMsQ0FBQyxTQUFTLGlCQUFpQjtHQUM3RSxhQUFhLFVBQVUsT0FBTyxXQUFXO0VBQzNDLENBQUM7RUFDRCxPQUFPLFVBQVUsSUFBSSxXQUFXO0NBQ2xDOzs7Q0MvR0EsSUFBQSxrQkFBQSxvQkFBQTs7Ozs7Ozs7O0NBU0EsQ0FBQTs7O0NDVkEsU0FBU0EsUUFBTSxRQUFRLEdBQUcsTUFBTTtFQUUvQixJQUFJLE9BQU8sS0FBSyxPQUFPLFVBQVUsT0FBTyxTQUFTLEtBQUssTUFBTSxLQUFLLEdBQUcsSUFBSTtPQUNuRSxPQUFPLFNBQVMsR0FBRyxJQUFJO0NBQzdCOztDQUVBLElBQU1DLFdBQVM7RUFDZCxRQUFRLEdBQUcsU0FBU0QsUUFBTSxRQUFRLE9BQU8sR0FBRyxJQUFJO0VBQ2hELE1BQU0sR0FBRyxTQUFTQSxRQUFNLFFBQVEsS0FBSyxHQUFHLElBQUk7RUFDNUMsT0FBTyxHQUFHLFNBQVNBLFFBQU0sUUFBUSxNQUFNLEdBQUcsSUFBSTtFQUM5QyxRQUFRLEdBQUcsU0FBU0EsUUFBTSxRQUFRLE9BQU8sR0FBRyxJQUFJO0NBQ2pEOzs7Ozs7Ozs7Ozs7Ozs7OztDRUlBLElBQU0sVURmaUIsV0FBVyxTQUFTLFNBQVMsS0FDaEQsV0FBVyxVQUNYLFdBQVc7OztDRURmLElBQUkseUJBQXlCLE1BQU0sK0JBQStCLE1BQU07RUFDdkUsT0FBTyxhQUFhLG1CQUFtQixvQkFBb0I7RUFDM0QsWUFBWSxRQUFRLFFBQVE7R0FDM0IsTUFBTSx1QkFBdUIsWUFBWSxDQUFDLENBQUM7R0FDM0MsS0FBSyxTQUFTO0dBQ2QsS0FBSyxTQUFTO0VBQ2Y7Q0FDRDs7Ozs7Q0FLQSxTQUFTLG1CQUFtQixXQUFXO0VBQ3RDLE9BQU8sR0FBRyxTQUFTLFNBQVMsR0FBRyxXQUFpQztDQUNqRTs7O0NDZEEsSUFBTSx3QkFBd0IsT0FBTyxXQUFXLFlBQVkscUJBQXFCOzs7Ozs7Q0FNakYsU0FBUyxzQkFBc0IsS0FBSztFQUNuQyxJQUFJO0VBQ0osSUFBSSxXQUFXO0VBQ2YsT0FBTyxFQUFFLE1BQU07R0FDZCxJQUFJLFVBQVU7R0FDZCxXQUFXO0dBQ1gsVUFBVSxJQUFJLElBQUksU0FBUyxJQUFJO0dBQy9CLElBQUksdUJBQXVCLFdBQVcsV0FBVyxpQkFBaUIsYUFBYSxVQUFVO0lBQ3hGLE1BQU0sU0FBUyxJQUFJLElBQUksTUFBTSxZQUFZLEdBQUc7SUFDNUMsSUFBSSxPQUFPLFNBQVMsUUFBUSxNQUFNO0lBQ2xDLE9BQU8sY0FBYyxJQUFJLHVCQUF1QixRQUFRLE9BQU8sQ0FBQztJQUNoRSxVQUFVO0dBQ1gsR0FBRyxFQUFFLFFBQVEsSUFBSSxPQUFPLENBQUM7UUFDcEIsSUFBSSxrQkFBa0I7SUFDMUIsTUFBTSxTQUFTLElBQUksSUFBSSxTQUFTLElBQUk7SUFDcEMsSUFBSSxPQUFPLFNBQVMsUUFBUSxNQUFNO0tBQ2pDLE9BQU8sY0FBYyxJQUFJLHVCQUF1QixRQUFRLE9BQU8sQ0FBQztLQUNoRSxVQUFVO0lBQ1g7R0FDRCxHQUFHLEdBQUc7RUFDUCxFQUFFO0NBQ0g7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7O0NDUUEsSUFBSSx1QkFBdUIsTUFBTSxxQkFBcUI7RUFDckQsT0FBTyw4QkFBOEIsbUJBQW1CLDRCQUE0QjtFQUNwRjtFQUNBO0VBQ0Esa0JBQWtCLHNCQUFzQixJQUFJO0VBQzVDLFlBQVksbUJBQW1CLFNBQVM7R0FDdkMsS0FBSyxvQkFBb0I7R0FDekIsS0FBSyxVQUFVO0dBQ2YsS0FBSyxLQUFLLEtBQUssT0FBTyxDQUFDLENBQUMsU0FBUyxFQUFFLENBQUMsQ0FBQyxNQUFNLENBQUM7R0FDNUMsS0FBSyxrQkFBa0IsSUFBSSxnQkFBZ0I7R0FDM0MsS0FBSyxlQUFlO0dBQ3BCLEtBQUssc0JBQXNCO0VBQzVCO0VBQ0EsSUFBSSxTQUFTO0dBQ1osT0FBTyxLQUFLLGdCQUFnQjtFQUM3QjtFQUNBLE1BQU0sUUFBUTtHQUNiLE9BQU8sS0FBSyxnQkFBZ0IsTUFBTSxNQUFNO0VBQ3pDO0VBQ0EsSUFBSSxZQUFZO0dBQ2YsSUFBSSxRQUFRLFNBQVMsTUFBTSxNQUFNLEtBQUssa0JBQWtCO0dBQ3hELE9BQU8sS0FBSyxPQUFPO0VBQ3BCO0VBQ0EsSUFBSSxVQUFVO0dBQ2IsT0FBTyxDQUFDLEtBQUs7RUFDZDs7Ozs7Ozs7Ozs7Ozs7O0VBZUEsY0FBYyxJQUFJO0dBQ2pCLEtBQUssT0FBTyxpQkFBaUIsU0FBUyxFQUFFO0dBQ3hDLGFBQWEsS0FBSyxPQUFPLG9CQUFvQixTQUFTLEVBQUU7RUFDekQ7Ozs7Ozs7Ozs7OztFQVlBLFFBQVE7R0FDUCxPQUFPLElBQUksY0FBYyxDQUFDLENBQUM7RUFDNUI7Ozs7Ozs7RUFPQSxZQUFZLFNBQVMsU0FBUztHQUM3QixNQUFNLEtBQUssa0JBQWtCO0lBQzVCLElBQUksS0FBSyxTQUFTLFFBQVE7R0FDM0IsR0FBRyxPQUFPO0dBQ1YsS0FBSyxvQkFBb0IsY0FBYyxFQUFFLENBQUM7R0FDMUMsT0FBTztFQUNSOzs7Ozs7O0VBT0EsV0FBVyxTQUFTLFNBQVM7R0FDNUIsTUFBTSxLQUFLLGlCQUFpQjtJQUMzQixJQUFJLEtBQUssU0FBUyxRQUFRO0dBQzNCLEdBQUcsT0FBTztHQUNWLEtBQUssb0JBQW9CLGFBQWEsRUFBRSxDQUFDO0dBQ3pDLE9BQU87RUFDUjs7Ozs7Ozs7RUFRQSxzQkFBc0IsVUFBVTtHQUMvQixNQUFNLEtBQUssdUJBQXVCLEdBQUcsU0FBUztJQUM3QyxJQUFJLEtBQUssU0FBUyxTQUFTLEdBQUcsSUFBSTtHQUNuQyxDQUFDO0dBQ0QsS0FBSyxvQkFBb0IscUJBQXFCLEVBQUUsQ0FBQztHQUNqRCxPQUFPO0VBQ1I7Ozs7Ozs7O0VBUUEsb0JBQW9CLFVBQVUsU0FBUztHQUN0QyxNQUFNLEtBQUsscUJBQXFCLEdBQUcsU0FBUztJQUMzQyxJQUFJLENBQUMsS0FBSyxPQUFPLFNBQVMsU0FBUyxHQUFHLElBQUk7R0FDM0MsR0FBRyxPQUFPO0dBQ1YsS0FBSyxvQkFBb0IsbUJBQW1CLEVBQUUsQ0FBQztHQUMvQyxPQUFPO0VBQ1I7RUFDQSxpQkFBaUIsUUFBUSxNQUFNLFNBQVMsU0FBUztHQUNoRCxJQUFJLFNBQVM7UUFDUixLQUFLLFNBQVMsS0FBSyxnQkFBZ0IsSUFBSTtHQUFBO0dBRTVDLE9BQU8sbUJBQW1CLEtBQUssV0FBVyxNQUFNLElBQUksbUJBQW1CLElBQUksSUFBSSxNQUFNLFNBQVM7SUFDN0YsR0FBRztJQUNILFFBQVEsS0FBSztHQUNkLENBQUM7RUFDRjs7Ozs7RUFLQSxvQkFBb0I7R0FDbkIsS0FBSyxNQUFNLG9DQUFvQztHQUMvQyxTQUFPLE1BQU0sbUJBQW1CLEtBQUssa0JBQWtCLHNCQUFzQjtFQUM5RTtFQUNBLGlCQUFpQjtHQUNoQixTQUFTLGNBQWMsSUFBSSxZQUFZLHFCQUFxQiw2QkFBNkIsRUFBRSxRQUFRO0lBQ2xHLG1CQUFtQixLQUFLO0lBQ3hCLFdBQVcsS0FBSztHQUNqQixFQUFFLENBQUMsQ0FBQztHQUNKLElBQUksQ0FBQyxLQUFLLFNBQVMsNEJBQTRCLE9BQU8sWUFBWTtJQUNqRSxNQUFNLHFCQUFxQjtJQUMzQixtQkFBbUIsS0FBSztJQUN4QixXQUFXLEtBQUs7R0FDakIsR0FBRyxHQUFHO0VBQ1A7RUFDQSx5QkFBeUIsT0FBTztHQUMvQixNQUFNLHNCQUFzQixNQUFNLFFBQVEsc0JBQXNCLEtBQUs7R0FDckUsTUFBTSxhQUFhLE1BQU0sUUFBUSxjQUFjLEtBQUs7R0FDcEQsT0FBTyx1QkFBdUIsQ0FBQztFQUNoQztFQUNBLHdCQUF3QjtHQUN2QixNQUFNLE1BQU0sVUFBVTtJQUNyQixJQUFJLEVBQUUsaUJBQWlCLGdCQUFnQixDQUFDLEtBQUsseUJBQXlCLEtBQUssR0FBRztJQUM5RSxLQUFLLGtCQUFrQjtHQUN4QjtHQUNBLFNBQVMsaUJBQWlCLHFCQUFxQiw2QkFBNkIsRUFBRTtHQUM5RSxLQUFLLG9CQUFvQixTQUFTLG9CQUFvQixxQkFBcUIsNkJBQTZCLEVBQUUsQ0FBQztFQUM1RztDQUNEIn0=