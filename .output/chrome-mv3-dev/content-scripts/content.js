var content = (function() {
	//#region node_modules/wxt/dist/utils/define-content-script.mjs
	function defineContentScript(definition) {
		return definition;
	}
	//#endregion
	//#region src/core/tree.ts
	/** 根据节点的 parentId 关系构建可渲染的目录树，并记录孤儿节点和环形引用。 */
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
	/** 递归把子节点挂到父节点下，同时写入每个节点在树中的深度。 */
	function attachChildren(parentId, depth, childrenByParentId) {
		const children = childrenByParentId.get(parentId) ?? [];
		for (const child of children) {
			child.depth = depth;
			child.children = childrenByParentId.get(child.id) ?? [];
			attachChildren(child.id, depth + 1, childrenByParentId);
		}
	}
	/** 检查把 parentId 作为 nodeId 的父级是否会形成循环引用。 */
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
	/** 按会话顺序和创建时间稳定排序目录节点。 */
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
		return location.hostname === "www.doubao.com" && (location.pathname === "/chat" || location.pathname.startsWith("/chat/"));
	}
	/** 从豆包对话页 URL 中提取 conversationId。 */
	function getDoubaoConversationId(location = window.location) {
		return location.pathname.match(/^\/chat\/([^/?#]+)/)?.[1] ?? null;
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
		return getDoubaoMessageElements(root).filter(isDoubaoUserMessageElement);
	}
	/** 查找豆包页面当前可见或已加载的全部消息 DOM。 */
	function getDoubaoMessageElements(root = document) {
		return Array.from(root.querySelectorAll(MESSAGE_ID_SELECTOR));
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
	/** 从指定消息向前查找最近一条用户消息。 */
	function findPreviousDoubaoUserMessage(message, root = document) {
		const messages = getDoubaoMessageElements(root);
		const messageIndex = messages.indexOf(message);
		if (messageIndex <= 0) return null;
		for (let index = messageIndex - 1; index >= 0; index -= 1) {
			const candidate = messages[index];
			if (candidate && isDoubaoUserMessageElement(candidate)) return candidate;
		}
		return null;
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
			await wait$1(SCROLL_SETTLE_MS);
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
	function wait$1(ms) {
		return new Promise((resolve) => window.setTimeout(resolve, ms));
	}
	//#endregion
	//#region node_modules/@wxt-dev/storage/node_modules/@wxt-dev/browser/src/index.mjs
	var browser$2 = globalThis.browser?.runtime?.id ? globalThis.browser : globalThis.chrome;
	//#endregion
	//#region node_modules/async-mutex/index.mjs
	var E_CANCELED = /* @__PURE__ */ new Error("request for lock canceled");
	var __awaiter$2 = function(thisArg, _arguments, P, generator) {
		function adopt(value) {
			return value instanceof P ? value : new P(function(resolve) {
				resolve(value);
			});
		}
		return new (P || (P = Promise))(function(resolve, reject) {
			function fulfilled(value) {
				try {
					step(generator.next(value));
				} catch (e) {
					reject(e);
				}
			}
			function rejected(value) {
				try {
					step(generator["throw"](value));
				} catch (e) {
					reject(e);
				}
			}
			function step(result) {
				result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected);
			}
			step((generator = generator.apply(thisArg, _arguments || [])).next());
		});
	};
	var Semaphore = class {
		constructor(_value, _cancelError = E_CANCELED) {
			this._value = _value;
			this._cancelError = _cancelError;
			this._queue = [];
			this._weightedWaiters = [];
		}
		acquire(weight = 1, priority = 0) {
			if (weight <= 0) throw new Error(`invalid weight ${weight}: must be positive`);
			return new Promise((resolve, reject) => {
				const task = {
					resolve,
					reject,
					weight,
					priority
				};
				const i = findIndexFromEnd(this._queue, (other) => priority <= other.priority);
				if (i === -1 && weight <= this._value) this._dispatchItem(task);
				else this._queue.splice(i + 1, 0, task);
			});
		}
		runExclusive(callback_1) {
			return __awaiter$2(this, arguments, void 0, function* (callback, weight = 1, priority = 0) {
				const [value, release] = yield this.acquire(weight, priority);
				try {
					return yield callback(value);
				} finally {
					release();
				}
			});
		}
		waitForUnlock(weight = 1, priority = 0) {
			if (weight <= 0) throw new Error(`invalid weight ${weight}: must be positive`);
			if (this._couldLockImmediately(weight, priority)) return Promise.resolve();
			else return new Promise((resolve) => {
				if (!this._weightedWaiters[weight - 1]) this._weightedWaiters[weight - 1] = [];
				insertSorted(this._weightedWaiters[weight - 1], {
					resolve,
					priority
				});
			});
		}
		isLocked() {
			return this._value <= 0;
		}
		getValue() {
			return this._value;
		}
		setValue(value) {
			this._value = value;
			this._dispatchQueue();
		}
		release(weight = 1) {
			if (weight <= 0) throw new Error(`invalid weight ${weight}: must be positive`);
			this._value += weight;
			this._dispatchQueue();
		}
		cancel() {
			this._queue.forEach((entry) => entry.reject(this._cancelError));
			this._queue = [];
		}
		_dispatchQueue() {
			this._drainUnlockWaiters();
			while (this._queue.length > 0 && this._queue[0].weight <= this._value) {
				this._dispatchItem(this._queue.shift());
				this._drainUnlockWaiters();
			}
		}
		_dispatchItem(item) {
			const previousValue = this._value;
			this._value -= item.weight;
			item.resolve([previousValue, this._newReleaser(item.weight)]);
		}
		_newReleaser(weight) {
			let called = false;
			return () => {
				if (called) return;
				called = true;
				this.release(weight);
			};
		}
		_drainUnlockWaiters() {
			if (this._queue.length === 0) for (let weight = this._value; weight > 0; weight--) {
				const waiters = this._weightedWaiters[weight - 1];
				if (!waiters) continue;
				waiters.forEach((waiter) => waiter.resolve());
				this._weightedWaiters[weight - 1] = [];
			}
			else {
				const queuedPriority = this._queue[0].priority;
				for (let weight = this._value; weight > 0; weight--) {
					const waiters = this._weightedWaiters[weight - 1];
					if (!waiters) continue;
					const i = waiters.findIndex((waiter) => waiter.priority <= queuedPriority);
					(i === -1 ? waiters : waiters.splice(0, i)).forEach(((waiter) => waiter.resolve()));
				}
			}
		}
		_couldLockImmediately(weight, priority) {
			return (this._queue.length === 0 || this._queue[0].priority < priority) && weight <= this._value;
		}
	};
	function insertSorted(a, v) {
		const i = findIndexFromEnd(a, (other) => v.priority <= other.priority);
		a.splice(i + 1, 0, v);
	}
	function findIndexFromEnd(a, predicate) {
		for (let i = a.length - 1; i >= 0; i--) if (predicate(a[i])) return i;
		return -1;
	}
	var __awaiter$1 = function(thisArg, _arguments, P, generator) {
		function adopt(value) {
			return value instanceof P ? value : new P(function(resolve) {
				resolve(value);
			});
		}
		return new (P || (P = Promise))(function(resolve, reject) {
			function fulfilled(value) {
				try {
					step(generator.next(value));
				} catch (e) {
					reject(e);
				}
			}
			function rejected(value) {
				try {
					step(generator["throw"](value));
				} catch (e) {
					reject(e);
				}
			}
			function step(result) {
				result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected);
			}
			step((generator = generator.apply(thisArg, _arguments || [])).next());
		});
	};
	var Mutex = class {
		constructor(cancelError) {
			this._semaphore = new Semaphore(1, cancelError);
		}
		acquire() {
			return __awaiter$1(this, arguments, void 0, function* (priority = 0) {
				const [, releaser] = yield this._semaphore.acquire(1, priority);
				return releaser;
			});
		}
		runExclusive(callback, priority = 0) {
			return this._semaphore.runExclusive(() => callback(), 1, priority);
		}
		isLocked() {
			return this._semaphore.isLocked();
		}
		waitForUnlock(priority = 0) {
			return this._semaphore.waitForUnlock(1, priority);
		}
		release() {
			if (this._semaphore.isLocked()) this._semaphore.release();
		}
		cancel() {
			return this._semaphore.cancel();
		}
	};
	//#endregion
	//#region node_modules/dequal/lite/index.mjs
	var has = Object.prototype.hasOwnProperty;
	function dequal(foo, bar) {
		var ctor, len;
		if (foo === bar) return true;
		if (foo && bar && (ctor = foo.constructor) === bar.constructor) {
			if (ctor === Date) return foo.getTime() === bar.getTime();
			if (ctor === RegExp) return foo.toString() === bar.toString();
			if (ctor === Array) {
				if ((len = foo.length) === bar.length) while (len-- && dequal(foo[len], bar[len]));
				return len === -1;
			}
			if (!ctor || typeof foo === "object") {
				len = 0;
				for (ctor in foo) {
					if (has.call(foo, ctor) && ++len && !has.call(bar, ctor)) return false;
					if (!(ctor in bar) || !dequal(foo[ctor], bar[ctor])) return false;
				}
				return Object.keys(bar).length === len;
			}
		}
		return foo !== foo && bar !== bar;
	}
	//#endregion
	//#region node_modules/@wxt-dev/storage/dist/index.mjs
	/**
	* Simplified storage APIs with support for versioned fields, snapshots, metadata, and item definitions.
	*
	* See [the guide](https://wxt.dev/storage.html) for more information.
	* @module @wxt-dev/storage
	*/
	var storage = createStorage();
	function createStorage() {
		const drivers = {
			local: createDriver("local"),
			session: createDriver("session"),
			sync: createDriver("sync"),
			managed: createDriver("managed")
		};
		const getDriver = (area) => {
			const driver = drivers[area];
			if (driver == null) {
				const areaNames = Object.keys(drivers).join(", ");
				throw Error(`Invalid area "${area}". Options: ${areaNames}`);
			}
			return driver;
		};
		const resolveKey = (key) => {
			const deliminatorIndex = key.indexOf(":");
			const driverArea = key.substring(0, deliminatorIndex);
			const driverKey = key.substring(deliminatorIndex + 1);
			if (driverKey == null) throw Error(`Storage key should be in the form of "area:key", but received "${key}"`);
			return {
				driverArea,
				driverKey,
				driver: getDriver(driverArea)
			};
		};
		const getMetaKey = (key) => key + "$";
		const mergeMeta = (oldMeta, newMeta) => {
			const newFields = { ...oldMeta };
			Object.entries(newMeta).forEach(([key, value]) => {
				if (value == null) delete newFields[key];
				else newFields[key] = value;
			});
			return newFields;
		};
		const getValueOrFallback = (value, fallback) => value ?? fallback ?? null;
		const getMetaValue = (properties) => typeof properties === "object" && !Array.isArray(properties) ? properties : {};
		const getItem = async (driver, driverKey, opts) => {
			return getValueOrFallback(await driver.getItem(driverKey), opts?.fallback ?? opts?.defaultValue);
		};
		const getMeta = async (driver, driverKey) => {
			const metaKey = getMetaKey(driverKey);
			return getMetaValue(await driver.getItem(metaKey));
		};
		const setItem = async (driver, driverKey, value) => {
			await driver.setItem(driverKey, value ?? null);
		};
		const setMeta = async (driver, driverKey, properties) => {
			const metaKey = getMetaKey(driverKey);
			const existingFields = getMetaValue(await driver.getItem(metaKey));
			await driver.setItem(metaKey, mergeMeta(existingFields, properties));
		};
		const removeItem = async (driver, driverKey, opts) => {
			await driver.removeItem(driverKey);
			if (opts?.removeMeta) {
				const metaKey = getMetaKey(driverKey);
				await driver.removeItem(metaKey);
			}
		};
		const removeMeta = async (driver, driverKey, properties) => {
			const metaKey = getMetaKey(driverKey);
			if (properties == null) await driver.removeItem(metaKey);
			else {
				const newFields = getMetaValue(await driver.getItem(metaKey));
				[properties].flat().forEach((field) => delete newFields[field]);
				await driver.setItem(metaKey, newFields);
			}
		};
		const watch = (driver, driverKey, cb) => driver.watch(driverKey, cb);
		return {
			getItem: async (key, opts) => {
				const { driver, driverKey } = resolveKey(key);
				return await getItem(driver, driverKey, opts);
			},
			getItems: async (keys) => {
				const areaToKeyMap = /* @__PURE__ */ new Map();
				const keyToOptsMap = /* @__PURE__ */ new Map();
				const orderedKeys = [];
				keys.forEach((key) => {
					let keyStr;
					let opts;
					if (typeof key === "string") keyStr = key;
					else if ("getValue" in key) {
						keyStr = key.key;
						opts = { fallback: key.fallback };
					} else {
						keyStr = key.key;
						opts = key.options;
					}
					orderedKeys.push(keyStr);
					const { driverArea, driverKey } = resolveKey(keyStr);
					const areaKeys = areaToKeyMap.get(driverArea) ?? [];
					areaToKeyMap.set(driverArea, areaKeys.concat(driverKey));
					keyToOptsMap.set(keyStr, opts);
				});
				const resultsMap = /* @__PURE__ */ new Map();
				await Promise.all(Array.from(areaToKeyMap.entries()).map(async ([driverArea, keys]) => {
					(await drivers[driverArea].getItems(keys)).forEach((driverResult) => {
						const key = `${driverArea}:${driverResult.key}`;
						const opts = keyToOptsMap.get(key);
						const value = getValueOrFallback(driverResult.value, opts?.fallback ?? opts?.defaultValue);
						resultsMap.set(key, value);
					});
				}));
				return orderedKeys.map((key) => ({
					key,
					value: resultsMap.get(key)
				}));
			},
			getMeta: async (key) => {
				const { driver, driverKey } = resolveKey(key);
				return await getMeta(driver, driverKey);
			},
			getMetas: async (args) => {
				const keys = args.map((arg) => {
					const key = typeof arg === "string" ? arg : arg.key;
					const { driverArea, driverKey } = resolveKey(key);
					return {
						key,
						driverArea,
						driverKey,
						driverMetaKey: getMetaKey(driverKey)
					};
				});
				const areaToDriverMetaKeysMap = keys.reduce((map, key) => {
					map[key.driverArea] ??= [];
					map[key.driverArea].push(key);
					return map;
				}, {});
				const resultsMap = {};
				await Promise.all(Object.entries(areaToDriverMetaKeysMap).map(async ([area, keys]) => {
					const areaRes = await browser$2.storage[area].get(keys.map((key) => key.driverMetaKey));
					keys.forEach((key) => {
						resultsMap[key.key] = areaRes[key.driverMetaKey] ?? {};
					});
				}));
				return keys.map((key) => ({
					key: key.key,
					meta: resultsMap[key.key]
				}));
			},
			setItem: async (key, value) => {
				const { driver, driverKey } = resolveKey(key);
				await setItem(driver, driverKey, value);
			},
			setItems: async (items) => {
				const areaToKeyValueMap = {};
				items.forEach((item) => {
					const { driverArea, driverKey } = resolveKey("key" in item ? item.key : item.item.key);
					areaToKeyValueMap[driverArea] ??= [];
					areaToKeyValueMap[driverArea].push({
						key: driverKey,
						value: item.value
					});
				});
				await Promise.all(Object.entries(areaToKeyValueMap).map(async ([driverArea, values]) => {
					await getDriver(driverArea).setItems(values);
				}));
			},
			setMeta: async (key, properties) => {
				const { driver, driverKey } = resolveKey(key);
				await setMeta(driver, driverKey, properties);
			},
			setMetas: async (items) => {
				const areaToMetaUpdatesMap = {};
				items.forEach((item) => {
					const { driverArea, driverKey } = resolveKey("key" in item ? item.key : item.item.key);
					areaToMetaUpdatesMap[driverArea] ??= [];
					areaToMetaUpdatesMap[driverArea].push({
						key: driverKey,
						properties: item.meta
					});
				});
				await Promise.all(Object.entries(areaToMetaUpdatesMap).map(async ([storageArea, updates]) => {
					const driver = getDriver(storageArea);
					const metaKeys = updates.map(({ key }) => getMetaKey(key));
					const existingMetas = await driver.getItems(metaKeys);
					const existingMetaMap = Object.fromEntries(existingMetas.map(({ key, value }) => [key, getMetaValue(value)]));
					const metaUpdates = updates.map(({ key, properties }) => {
						const metaKey = getMetaKey(key);
						return {
							key: metaKey,
							value: mergeMeta(existingMetaMap[metaKey] ?? {}, properties)
						};
					});
					await driver.setItems(metaUpdates);
				}));
			},
			removeItem: async (key, opts) => {
				const { driver, driverKey } = resolveKey(key);
				await removeItem(driver, driverKey, opts);
			},
			removeItems: async (keys) => {
				const areaToKeysMap = {};
				keys.forEach((key) => {
					let keyStr;
					let opts;
					if (typeof key === "string") keyStr = key;
					else if ("getValue" in key) keyStr = key.key;
					else if ("item" in key) {
						keyStr = key.item.key;
						opts = key.options;
					} else {
						keyStr = key.key;
						opts = key.options;
					}
					const { driverArea, driverKey } = resolveKey(keyStr);
					areaToKeysMap[driverArea] ??= [];
					areaToKeysMap[driverArea].push(driverKey);
					if (opts?.removeMeta) areaToKeysMap[driverArea].push(getMetaKey(driverKey));
				});
				await Promise.all(Object.entries(areaToKeysMap).map(async ([driverArea, keys]) => {
					await getDriver(driverArea).removeItems(keys);
				}));
			},
			clear: async (base) => {
				await getDriver(base).clear();
			},
			removeMeta: async (key, properties) => {
				const { driver, driverKey } = resolveKey(key);
				await removeMeta(driver, driverKey, properties);
			},
			snapshot: async (base, opts) => {
				const data = await getDriver(base).snapshot();
				opts?.excludeKeys?.forEach((key) => {
					delete data[key];
					delete data[getMetaKey(key)];
				});
				return data;
			},
			restoreSnapshot: async (base, data) => {
				await getDriver(base).restoreSnapshot(data);
			},
			watch: (key, cb) => {
				const { driver, driverKey } = resolveKey(key);
				return watch(driver, driverKey, cb);
			},
			unwatch() {
				Object.values(drivers).forEach((driver) => {
					driver.unwatch();
				});
			},
			defineItem: (key, opts) => {
				const { driver, driverKey } = resolveKey(key);
				const { version: targetVersion = 1, migrations = {}, onMigrationComplete, debug = false } = opts ?? {};
				if (targetVersion < 1) throw Error("Storage item version cannot be less than 1. Initial versions should be set to 1, not 0.");
				let needsVersionSet = false;
				const migrate = async () => {
					const driverMetaKey = getMetaKey(driverKey);
					const [{ value }, { value: meta }] = await driver.getItems([driverKey, driverMetaKey]);
					needsVersionSet = value == null && meta?.v == null && !!targetVersion;
					if (value == null) return;
					const currentVersion = meta?.v ?? 1;
					if (currentVersion > targetVersion) throw Error(`Version downgrade detected (v${currentVersion} -> v${targetVersion}) for "${key}"`);
					if (currentVersion === targetVersion) return;
					if (debug) console.debug(`[@wxt-dev/storage] Running storage migration for ${key}: v${currentVersion} -> v${targetVersion}`);
					const migrationsToRun = Array.from({ length: targetVersion - currentVersion }, (_, i) => currentVersion + i + 1);
					let migratedValue = value;
					for (const migrateToVersion of migrationsToRun) try {
						migratedValue = await migrations?.[migrateToVersion]?.(migratedValue) ?? migratedValue;
						if (debug) console.debug(`[@wxt-dev/storage] Storage migration processed for version: v${migrateToVersion}`);
					} catch (err) {
						throw new MigrationError(key, migrateToVersion, { cause: err });
					}
					await driver.setItems([{
						key: driverKey,
						value: migratedValue
					}, {
						key: driverMetaKey,
						value: {
							...meta,
							v: targetVersion
						}
					}]);
					if (debug) console.debug(`[@wxt-dev/storage] Storage migration completed for ${key} v${targetVersion}`, { migratedValue });
					onMigrationComplete?.(migratedValue, targetVersion);
				};
				const migrationsDone = opts?.migrations == null ? Promise.resolve() : migrate().catch((err) => {
					console.error(`[@wxt-dev/storage] Migration failed for ${key}`, err);
				});
				const initMutex = new Mutex();
				const getFallback = () => opts?.fallback ?? opts?.defaultValue ?? null;
				const getOrInitValue = () => initMutex.runExclusive(async () => {
					const value = await driver.getItem(driverKey);
					if (value != null || opts?.init == null) return value;
					const newValue = await opts.init();
					await driver.setItem(driverKey, newValue);
					if (value == null && targetVersion > 1) await setMeta(driver, driverKey, { v: targetVersion });
					return newValue;
				});
				migrationsDone.then(getOrInitValue);
				return {
					key,
					get defaultValue() {
						return getFallback();
					},
					get fallback() {
						return getFallback();
					},
					getValue: async () => {
						await migrationsDone;
						if (opts?.init) return await getOrInitValue();
						else return await getItem(driver, driverKey, opts);
					},
					getMeta: async () => {
						await migrationsDone;
						return await getMeta(driver, driverKey);
					},
					setValue: async (value) => {
						await migrationsDone;
						if (needsVersionSet) {
							needsVersionSet = false;
							await Promise.all([setItem(driver, driverKey, value), setMeta(driver, driverKey, { v: targetVersion })]);
						} else await setItem(driver, driverKey, value);
					},
					setMeta: async (properties) => {
						await migrationsDone;
						return await setMeta(driver, driverKey, properties);
					},
					removeValue: async (opts) => {
						await migrationsDone;
						return await removeItem(driver, driverKey, opts);
					},
					removeMeta: async (properties) => {
						await migrationsDone;
						return await removeMeta(driver, driverKey, properties);
					},
					watch: (cb) => watch(driver, driverKey, (newValue, oldValue) => cb(newValue ?? getFallback(), oldValue ?? getFallback())),
					migrate
				};
			}
		};
	}
	function createDriver(storageArea) {
		const getStorageArea = () => {
			if (browser$2.runtime == null) throw Error(`'wxt/storage' must be loaded in a web extension environment

 - If thrown during a build, see https://github.com/wxt-dev/wxt/issues/371
 - If thrown during tests, mock 'wxt/browser' correctly. See https://wxt.dev/guide/go-further/testing.html
`);
			if (browser$2.storage == null) throw Error("You must add the 'storage' permission to your manifest to use 'wxt/storage'");
			const area = browser$2.storage[storageArea];
			if (area == null) throw Error(`"browser.storage.${storageArea}" is undefined`);
			return area;
		};
		const watchListeners = /* @__PURE__ */ new Set();
		return {
			getItem: async (key) => {
				return (await getStorageArea().get(key))[key];
			},
			getItems: async (keys) => {
				const result = await getStorageArea().get(keys);
				return keys.map((key) => ({
					key,
					value: result[key] ?? null
				}));
			},
			setItem: async (key, value) => {
				if (value == null) await getStorageArea().remove(key);
				else await getStorageArea().set({ [key]: value });
			},
			setItems: async (values) => {
				const map = values.reduce((map, { key, value }) => {
					map[key] = value;
					return map;
				}, {});
				await getStorageArea().set(map);
			},
			removeItem: async (key) => {
				await getStorageArea().remove(key);
			},
			removeItems: async (keys) => {
				await getStorageArea().remove(keys);
			},
			clear: async () => {
				await getStorageArea().clear();
			},
			snapshot: async () => {
				return await getStorageArea().get();
			},
			restoreSnapshot: async (data) => {
				await getStorageArea().set(data);
			},
			watch(key, cb) {
				const listener = (changes) => {
					const change = changes[key];
					if (change == null || dequal(change.newValue, change.oldValue)) return;
					cb(change.newValue ?? null, change.oldValue ?? null);
				};
				getStorageArea().onChanged.addListener(listener);
				watchListeners.add(listener);
				return () => {
					getStorageArea().onChanged.removeListener(listener);
					watchListeners.delete(listener);
				};
			},
			unwatch() {
				watchListeners.forEach((listener) => {
					getStorageArea().onChanged.removeListener(listener);
				});
				watchListeners.clear();
			}
		};
	}
	var MigrationError = class extends Error {
		constructor(key, version, options) {
			super(`v${version} migration failed for "${key}"`, options);
			this.key = key;
			this.version = version;
		}
	};
	//#endregion
	//#region src/core/catalogue-storage.ts
	/** 新增或更新会话元数据，保留首次创建时间并刷新更新时间。 */
	async function upsertConversation(record) {
		const existing = await getConversation(record.platform, record.conversationId);
		await storage.setItem(getConversationKey(record.platform, record.conversationId), {
			...record,
			createdAt: existing?.createdAt ?? record.createdAt,
			updatedAt: record.updatedAt
		});
	}
	/** 从本地扩展存储读取指定平台会话的元数据。 */
	async function getConversation(platform, conversationId) {
		return storage.getItem(getConversationKey(platform, conversationId));
	}
	/** 读取指定会话下已经捕获到的目录节点列表。 */
	async function getConversationNodes(platform, conversationId) {
		return await storage.getItem(getNodesKey(platform, conversationId)) ?? [];
	}
	/** 按节点 id 或平台消息 id 合并写入目录节点，并保持节点顺序稳定。 */
	async function upsertConversationNode(node) {
		const nodes = await getConversationNodes(node.platform, node.conversationId);
		const existingIndex = nodes.findIndex((candidate) => {
			if (candidate.id === node.id) return true;
			return Boolean(node.sourceMessageId && candidate.sourceMessageId && node.sourceMessageId === candidate.sourceMessageId);
		});
		const nextNodes = existingIndex >= 0 ? nodes.map((candidate, index) => index === existingIndex ? {
			...candidate,
			...node,
			createdAt: candidate.createdAt
		} : candidate) : [...nodes, node];
		nextNodes.sort((left, right) => {
			if (left.order !== right.order) return left.order - right.order;
			return left.createdAt - right.createdAt;
		});
		await storage.setItem(getNodesKey(node.platform, node.conversationId), nextNodes);
		return nextNodes;
	}
	/** 生成会话元数据在本地存储中的键名。 */
	function getConversationKey(platform, conversationId) {
		return `local:conversation:${platform}:${conversationId}`;
	}
	/** 生成会话目录节点列表在本地存储中的键名。 */
	function getNodesKey(platform, conversationId) {
		return `local:nodes:${platform}:${conversationId}`;
	}
	//#endregion
	//#region src/adapters/doubao-catalogue.ts
	var PLATFORM = "doubao";
	var FOLLOW_UP_TTL_MS = 300 * 1e3;
	var PENDING_MESSAGE_TTL_MS = 120 * 1e3;
	var MESSAGE_SETTLE_MS = 500;
	var DEBUG_PREFIX = "[AI Catalogue][Doubao]";
	/** 启动豆包目录捕获控制器，并返回可断开的生命周期句柄。 */
	function startDoubaoCatalogue({ onNodesChange }) {
		const state = createDoubaoCatalogueState(onNodesChange);
		state.start();
		return { 
		/** 暴露给调用方的停止入口，用于卸载目录捕获控制器。 */
disconnect() {
			state.stop();
		} };
	}
	/** 创建豆包目录捕获的内部状态机，负责扫描页面、捕获追问关系和提交节点。 */
	function createDoubaoCatalogueState(onNodesChange) {
		let currentConversationId = null;
		let pendingFollowUp = null;
		let pendingUserMessage = null;
		let isScanning = false;
		const observer = new MutationObserver(() => {
			scan();
		});
		/** 绑定页面事件和 DOM 观察器，并立即执行一次扫描。 */
		function start() {
			debug("start controller", {
				href: window.location.href,
				isDoubaoPage: isDoubaoPage()
			});
			document.addEventListener("click", handleClick, true);
			observer.observe(document.documentElement, {
				childList: true,
				subtree: true,
				attributes: true,
				attributeFilter: [
					"aria-label",
					"title",
					"data-loading",
					"data-state"
				]
			});
			scan();
		}
		/** 解绑页面事件和 DOM 观察器，停止目录捕获。 */
		function stop() {
			debug("stop controller");
			document.removeEventListener("click", handleClick, true);
			observer.disconnect();
		}
		/** 扫描当前豆包会话，捕获稳定的新增用户消息并同步目录节点。 */
		async function scan() {
			if (isScanning || !isDoubaoPage()) return;
			isScanning = true;
			try {
				const conversationId = getDoubaoConversationId();
				if (!conversationId || isProvisionalConversationId(conversationId)) {
					debug("skip scan without final conversation id", {
						href: window.location.href,
						conversationId
					});
					resetPendingState();
					onNodesChange([]);
					return;
				}
				if (conversationId !== currentConversationId) {
					debug("conversation changed", {
						previousConversationId: currentConversationId,
						conversationId
					});
					currentConversationId = conversationId;
					resetPendingState();
					onNodesChange(await getConversationNodes(PLATFORM, conversationId));
				}
				await upsertConversation({
					platform: PLATFORM,
					conversationId,
					url: window.location.href,
					createdAt: Date.now(),
					updatedAt: Date.now()
				});
				let didCommit = false;
				do {
					expirePendingState();
					await captureNextUserMessage(conversationId);
					didCommit = await commitPendingMessageIfStable(conversationId);
				} while (didCommit);
			} finally {
				isScanning = false;
			}
		}
		/** 捕获追问按钮点击，用于把下一条用户消息挂到上一轮问题下面。 */
		function handleClick(event) {
			const target = event.target;
			if (!(target instanceof HTMLElement)) return;
			const button = target.closest("button");
			if (!button || button.textContent?.trim() !== "追问") return;
			debug("follow-up button clicked", { text: button.textContent?.trim() });
			captureFollowUpFromButton(button);
		}
		/** 从追问按钮所在的助手消息反推出父级用户问题节点。 */
		async function captureFollowUpFromButton(button) {
			const conversationId = getDoubaoConversationId();
			if (!conversationId) {
				debug("ignore follow-up click without conversation id");
				return;
			}
			const assistantMessage = findAssistantMessageForFollowUpButton(button);
			if (!assistantMessage) {
				debug("follow-up click has no assistant message container");
				pendingFollowUp = null;
				return;
			}
			const userSourceMessageId = findPreviousDoubaoUserMessage(assistantMessage)?.dataset.messageId;
			if (!userSourceMessageId) {
				debug("follow-up click has no previous user message", { assistantSourceMessageId: assistantMessage.dataset.messageId ?? null });
				pendingFollowUp = null;
				return;
			}
			const parentNode = (await getConversationNodes(PLATFORM, conversationId)).find((node) => node.sourceMessageId === userSourceMessageId);
			const parentNodeId = parentNode?.id ?? createNodeId(conversationId, userSourceMessageId, 0, "");
			pendingFollowUp = {
				parentNodeId,
				conversationId,
				createdAt: Date.now()
			};
			debug("capture follow-up context", {
				conversationId,
				parentNodeId,
				parentNodeFound: Boolean(parentNode),
				userSourceMessageId,
				assistantSourceMessageId: assistantMessage.dataset.messageId ?? null
			});
		}
		/** 查找下一条尚未入库且文本稳定的用户消息，并暂存等待助手回答稳定。 */
		async function captureNextUserMessage(conversationId) {
			if (pendingUserMessage) {
				debug("pending user message already exists", {
					sourceMessageId: pendingUserMessage.sourceMessageId,
					text: pendingUserMessage.text
				});
				return;
			}
			const nodes = await getConversationNodes(PLATFORM, conversationId);
			const knownSourceMessageIds = new Set(nodes.map((node) => node.sourceMessageId).filter((sourceMessageId) => Boolean(sourceMessageId)));
			const userElements = getDoubaoUserMessageElements();
			debug("scan user messages", {
				conversationId,
				totalUserMessages: userElements.length,
				knownUserMessages: knownSourceMessageIds.size
			});
			for (const [index, element] of userElements.entries()) {
				const sourceMessageId = element.dataset.messageId;
				if (!sourceMessageId || knownSourceMessageIds.has(sourceMessageId)) continue;
				const stableMessage = await collectStableUserMessage(element);
				if (!stableMessage) {
					debug("skip unstable user message", { sourceMessageId });
					continue;
				}
				const followUp = consumeValidPendingFollowUp(conversationId);
				pendingUserMessage = {
					conversationId,
					element,
					sourceMessageId: stableMessage.sourceMessageId,
					text: stableMessage.text,
					textHash: await hashText(stableMessage.text),
					parentId: followUp?.parentNodeId ?? null,
					relationSource: followUp ? "adapter" : "unknown",
					order: index + 1,
					createdAt: Date.now()
				};
				debug("capture pending user message", {
					conversationId,
					sourceMessageId: pendingUserMessage.sourceMessageId,
					text: pendingUserMessage.text,
					parentId: pendingUserMessage.parentId,
					relationSource: pendingUserMessage.relationSource,
					order: pendingUserMessage.order
				});
				return;
			}
		}
		/** 当助手回答已稳定时，把暂存的用户消息提交为目录节点。 */
		async function commitPendingMessageIfStable(conversationId) {
			if (!pendingUserMessage || pendingUserMessage.conversationId !== conversationId) return false;
			if (!pendingUserMessage.element.isConnected) {
				debug("discard pending user message because element disconnected", { sourceMessageId: pendingUserMessage.sourceMessageId });
				pendingUserMessage = null;
				return false;
			}
			if (!isAssistantAfterUserStable(pendingUserMessage.element)) {
				debug("pending user message waits for stable assistant", {
					sourceMessageId: pendingUserMessage.sourceMessageId,
					text: pendingUserMessage.text
				});
				return false;
			}
			const node = {
				id: createNodeId(conversationId, pendingUserMessage.sourceMessageId, pendingUserMessage.order, pendingUserMessage.textHash),
				platform: PLATFORM,
				conversationId,
				text: pendingUserMessage.text,
				textHash: pendingUserMessage.textHash,
				parentId: pendingUserMessage.parentId,
				order: pendingUserMessage.order,
				relationSource: pendingUserMessage.relationSource,
				collapsed: false,
				createdAt: pendingUserMessage.createdAt,
				updatedAt: Date.now(),
				sourceMessageId: pendingUserMessage.sourceMessageId,
				sourceIdType: "data-message-id"
			};
			const nodes = await upsertConversationNode(node);
			pendingFollowUp = null;
			pendingUserMessage = null;
			debug("commit tree node", {
				id: node.id,
				text: node.text,
				parentId: node.parentId,
				nodeCount: nodes.length
			});
			onNodesChange(nodes);
			return true;
		}
		/** 取出仍在有效期内的追问上下文，并清空这次待消费状态。 */
		function consumeValidPendingFollowUp(conversationId) {
			if (!pendingFollowUp) return null;
			const followUp = pendingFollowUp.conversationId === conversationId && Date.now() - pendingFollowUp.createdAt <= FOLLOW_UP_TTL_MS ? pendingFollowUp : null;
			pendingFollowUp = null;
			return followUp;
		}
		/** 清理超时的追问上下文和待提交用户消息，避免旧状态污染新扫描。 */
		function expirePendingState() {
			const now = Date.now();
			if (pendingFollowUp && now - pendingFollowUp.createdAt > FOLLOW_UP_TTL_MS) {
				debug("expire pending follow-up", { parentNodeId: pendingFollowUp.parentNodeId });
				pendingFollowUp = null;
			}
			if (pendingUserMessage && now - pendingUserMessage.createdAt > PENDING_MESSAGE_TTL_MS) {
				debug("expire pending user message", {
					sourceMessageId: pendingUserMessage.sourceMessageId,
					text: pendingUserMessage.text
				});
				pendingUserMessage = null;
			}
		}
		/** 清空所有跨扫描暂存状态，通常用于切换或离开会话。 */
		function resetPendingState() {
			pendingFollowUp = null;
			pendingUserMessage = null;
		}
		return {
			start,
			stop
		};
	}
	/** 等待一小段时间后再次读取消息，确认消息 id 和文本没有继续变化。 */
	async function collectStableUserMessage(element) {
		const firstText = extractDoubaoUserMessageText(element);
		const firstId = element.dataset.messageId;
		await wait(MESSAGE_SETTLE_MS);
		if (!element.isConnected) return null;
		const secondText = extractDoubaoUserMessageText(element);
		const secondId = element.dataset.messageId;
		if (!secondId || !secondText.trim()) return null;
		if (firstId !== secondId || firstText !== secondText) return null;
		return {
			sourceMessageId: secondId,
			text: secondText
		};
	}
	/** 判断用户消息之后的助手消息是否已经出现可操作按钮，表示回答基本完成。 */
	function isAssistantAfterUserStable(userMessage) {
		const assistantMessage = findNextMessageElement(userMessage);
		if (!assistantMessage) {
			debug("no assistant message after pending user message");
			return false;
		}
		return hasRegenerateButton(assistantMessage) || hasFollowUpButton(assistantMessage) || hasActionButtonCluster(assistantMessage) || hasStableActionNearMessage(assistantMessage);
	}
	/** 获取指定消息之后的下一条消息 DOM。 */
	function findNextMessageElement(message) {
		const messages = getDoubaoMessageElements();
		const messageIndex = messages.indexOf(message);
		if (messageIndex < 0) return null;
		return messages[messageIndex + 1] ?? null;
	}
	/** 从追问按钮向上或按位置查找对应的助手消息容器。 */
	function findAssistantMessageForFollowUpButton(button) {
		const closestMessage = button.closest("[data-message-id]");
		if (closestMessage && !isDoubaoUserMessageElement(closestMessage)) return closestMessage;
		return findNearestAssistantMessageByPosition(button);
	}
	/** 在按钮附近按视觉位置查找最近的助手消息。 */
	function findNearestAssistantMessageByPosition(button) {
		const buttonRect = button.getBoundingClientRect();
		const buttonCenterY = buttonRect.top + buttonRect.height / 2;
		const buttonCenterX = buttonRect.left + buttonRect.width / 2;
		const candidates = getDoubaoMessageElements().filter((message) => !isDoubaoUserMessageElement(message)).map((message) => {
			const rect = message.getBoundingClientRect();
			return {
				message,
				verticalDistance: buttonCenterY >= rect.top && buttonCenterY <= rect.bottom ? 0 : Math.min(Math.abs(buttonCenterY - rect.top), Math.abs(buttonCenterY - rect.bottom)),
				horizontalOverlap: buttonCenterX >= rect.left - 240 && buttonCenterX <= rect.right + 240
			};
		}).filter((candidate) => candidate.horizontalOverlap).sort((left, right) => left.verticalDistance - right.verticalDistance);
		const nearest = candidates[0];
		if (!nearest || nearest.verticalDistance > 240) {
			debug("no assistant message near follow-up button", {
				candidateCount: candidates.length,
				nearestDistance: nearest?.verticalDistance ?? null
			});
			return null;
		}
		debug("matched assistant message by follow-up button position", {
			assistantSourceMessageId: nearest.message.dataset.messageId ?? null,
			verticalDistance: nearest.verticalDistance
		});
		return nearest.message;
	}
	/** 判断助手消息内是否出现重新生成按钮。 */
	function hasRegenerateButton(element) {
		const didMatch = getButtonAccessibleTexts(element).some((text) => text.includes("重新生成"));
		if (didMatch) debug("stable assistant matched regenerate button");
		return didMatch;
	}
	/** 判断助手消息内是否出现追问按钮。 */
	function hasFollowUpButton(element) {
		const didMatch = getButtonAccessibleTexts(element).some((text) => text === "追问");
		if (didMatch) debug("stable assistant matched follow-up button");
		return didMatch;
	}
	/** 判断助手消息内是否出现一组稳定的操作按钮。 */
	function hasActionButtonCluster(element) {
		const buttons = getActionLikeButtons(element);
		const didMatch = buttons.length >= 3;
		if (didMatch) debug("stable assistant matched action button cluster", {
			buttonCount: buttons.length,
			texts: buttons.map(getButtonAccessibleText)
		});
		return didMatch;
	}
	/** 判断助手消息附近是否出现稳定操作按钮，用于兼容按钮不在消息容器内的布局。 */
	function hasStableActionNearMessage(message) {
		const messageRect = message.getBoundingClientRect();
		const nearbyButtons = getActionLikeButtons(document).filter((button) => {
			const buttonRect = button.getBoundingClientRect();
			return Math.max(0, buttonRect.top - messageRect.bottom) <= 180 && buttonRect.bottom >= messageRect.top && buttonRect.left <= messageRect.right && buttonRect.right >= messageRect.left;
		});
		if (nearbyButtons.length >= 3) {
			debug("stable assistant matched nearby action button cluster", {
				buttonCount: nearbyButtons.length,
				texts: nearbyButtons.map(getButtonAccessibleText)
			});
			return true;
		}
		return nearbyButtons.some((button) => {
			const text = getButtonAccessibleText(button);
			if (text !== "追问" && !text.includes("重新生成")) return false;
			const buttonRect = button.getBoundingClientRect();
			const verticalDistance = Math.max(0, buttonRect.top - messageRect.bottom);
			const isNearBelowMessage = verticalDistance <= 160 && buttonRect.bottom >= messageRect.top && buttonRect.left <= messageRect.right && buttonRect.right >= messageRect.left;
			if (isNearBelowMessage) debug("stable assistant matched nearby action button", {
				text,
				verticalDistance
			});
			return isNearBelowMessage;
		});
	}
	/** 收集看起来像消息操作区按钮的按钮元素，并排除插件自己的侧边栏按钮。 */
	function getActionLikeButtons(root) {
		return Array.from(root.querySelectorAll("button")).filter((button) => {
			if (button.closest(`#ai-catalogue-sidebar-host`)) return false;
			return button.dataset.dbxName === "button" || button.dataset.triggerType === "hover" || button.hasAttribute("data-disabled") || Boolean(getButtonAccessibleText(button));
		});
	}
	/** 获取指定元素内所有按钮的可访问文本。 */
	function getButtonAccessibleTexts(element) {
		return Array.from(element.querySelectorAll("button")).map(getButtonAccessibleText);
	}
	/** 合并按钮的 aria-label、title 和文本内容，得到稳定的可访问文本。 */
	function getButtonAccessibleText(button) {
		return [
			button.getAttribute("aria-label"),
			button.getAttribute("title"),
			button.textContent
		].filter((value) => Boolean(value)).join(" ").trim();
	}
	/** 根据平台会话、平台消息 id 或文本指纹生成目录节点 id。 */
	function createNodeId(conversationId, sourceMessageId, order, textHash) {
		if (sourceMessageId) return `${PLATFORM}:${conversationId}:${sourceMessageId}`;
		return `${PLATFORM}:${conversationId}:${order}:${textHash.slice(0, 8)}`;
	}
	/** 判断当前会话 id 是否仍是豆包生成正式 id 前的本地临时 id。 */
	function isProvisionalConversationId(conversationId) {
		return conversationId === "local_id" || conversationId.startsWith("local_");
	}
	/** 等待指定毫秒数，用于给页面异步渲染和虚拟列表留出稳定时间。 */
	function wait(ms) {
		return new Promise((resolve) => window.setTimeout(resolve, ms));
	}
	/** 输出豆包目录捕获调试日志，并统一添加模块前缀。 */
	function debug(message, data) {
		if (data === void 0) {
			console.log(DEBUG_PREFIX, message);
			return;
		}
		console.log(DEBUG_PREFIX, message, data);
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
	/** 创建目录侧边栏的 Shadow DOM，并订阅平台目录数据变化。 */
	function createSidebar() {
		if (document.getElementById(SIDEBAR_HOST_ID)) return;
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
		} });
	}
	/** 从 HTML 模板创建侧边栏的 DOM 结构。 */
	function createShell() {
		const template = document.createElement("template");
		template.innerHTML = sidebar_default.trim();
		return template.content.cloneNode(true);
	}
	/** 创建隔离在 Shadow DOM 内的样式标签。 */
	function createStyle() {
		const style = document.createElement("style");
		style.textContent = sidebar_default$1;
		return style;
	}
	/** 根据目录节点数据重新渲染整棵侧边栏树。 */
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
	/** 渲染单个目录节点及其未折叠的子节点。 */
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
	/** 根据节点信息跳回原始对话消息，目前只在豆包页面生效。 */
	async function scrollToSourceMessage(node) {
		if (!isDoubaoPage()) return;
		if (!await scrollDoubaoToNode(node)) console.warn("[AI Catalogue] 未能定位豆包消息", node);
	}
	/** 更新侧边栏中当前被点击的目录节点高亮状态。 */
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
		/** 启动内容脚本，并把目录侧边栏挂载到当前页面。 */
		main() {
			console.log("[AI Catalogue] content script boot", { href: window.location.href });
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
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiY29udGVudC5qcyIsIm5hbWVzIjpbImJyb3dzZXIiLCJicm93c2VyIiwicHJpbnQiLCJsb2dnZXIiLCJicm93c2VyIl0sInNvdXJjZXMiOlsiLi4vLi4vLi4vbm9kZV9tb2R1bGVzL3d4dC9kaXN0L3V0aWxzL2RlZmluZS1jb250ZW50LXNjcmlwdC5tanMiLCIuLi8uLi8uLi9zcmMvY29yZS90cmVlLnRzIiwiLi4vLi4vLi4vc3JjL2NvcmUvYW5jaG9yLnRzIiwiLi4vLi4vLi4vc3JjL2NvcmUvdGV4dC50cyIsIi4uLy4uLy4uL3NyYy9jb3JlL2RvbS1sb2NhdG9yLnRzIiwiLi4vLi4vLi4vc3JjL2FkYXB0ZXJzL2RvdWJhby50cyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy9Ad3h0LWRldi9zdG9yYWdlL25vZGVfbW9kdWxlcy9Ad3h0LWRldi9icm93c2VyL3NyYy9pbmRleC5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvYXN5bmMtbXV0ZXgvaW5kZXgubWpzIiwiLi4vLi4vLi4vbm9kZV9tb2R1bGVzL2RlcXVhbC9saXRlL2luZGV4Lm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy9Ad3h0LWRldi9zdG9yYWdlL2Rpc3QvaW5kZXgubWpzIiwiLi4vLi4vLi4vc3JjL2NvcmUvY2F0YWxvZ3VlLXN0b3JhZ2UudHMiLCIuLi8uLi8uLi9zcmMvYWRhcHRlcnMvZG91YmFvLWNhdGFsb2d1ZS50cyIsIi4uLy4uLy4uL3NyYy91aS9zaWRlYmFyLnRzIiwiLi4vLi4vLi4vZW50cnlwb2ludHMvY29udGVudC50cyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9pbnRlcm5hbC9sb2dnZXIubWpzIiwiLi4vLi4vLi4vbm9kZV9tb2R1bGVzL0B3eHQtZGV2L2Jyb3dzZXIvc3JjL2luZGV4Lm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC9icm93c2VyLm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9pbnRlcm5hbC9jdXN0b20tZXZlbnRzLm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9pbnRlcm5hbC9sb2NhdGlvbi13YXRjaGVyLm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9jb250ZW50LXNjcmlwdC1jb250ZXh0Lm1qcyJdLCJzb3VyY2VzQ29udGVudCI6WyIvLyNyZWdpb24gc3JjL3V0aWxzL2RlZmluZS1jb250ZW50LXNjcmlwdC50c1xuZnVuY3Rpb24gZGVmaW5lQ29udGVudFNjcmlwdChkZWZpbml0aW9uKSB7XG5cdHJldHVybiBkZWZpbml0aW9uO1xufVxuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBkZWZpbmVDb250ZW50U2NyaXB0IH07XG4iLCJpbXBvcnQgdHlwZSB7IFRyZWVOb2RlIH0gZnJvbSBcIi4vdHlwZXNcIjtcblxuZXhwb3J0IGludGVyZmFjZSBEaXJlY3RvcnlUcmVlTm9kZSBleHRlbmRzIFRyZWVOb2RlIHtcbiAgY2hpbGRyZW46IERpcmVjdG9yeVRyZWVOb2RlW107XG4gIGRlcHRoOiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgQnVpbGREaXJlY3RvcnlUcmVlUmVzdWx0IHtcbiAgcm9vdHM6IERpcmVjdG9yeVRyZWVOb2RlW107XG4gIG9ycGhhbklkczogc3RyaW5nW107XG4gIGN5Y2xlSWRzOiBzdHJpbmdbXTtcbn1cblxuLyoqIOagueaNruiKgueCueeahCBwYXJlbnRJZCDlhbPns7vmnoTlu7rlj6/muLLmn5PnmoTnm67lvZXmoJHvvIzlubborrDlvZXlraTlhL/oioLngrnlkoznjq/lvaLlvJXnlKjjgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiBidWlsZERpcmVjdG9yeVRyZWUobm9kZXM6IFRyZWVOb2RlW10pOiBCdWlsZERpcmVjdG9yeVRyZWVSZXN1bHQge1xuICBjb25zdCBzb3J0ZWROb2RlcyA9IFsuLi5ub2Rlc10uc29ydChjb21wYXJlVHJlZU5vZGVzKTtcbiAgY29uc3Qgbm9kZUJ5SWQgPSBuZXcgTWFwPHN0cmluZywgRGlyZWN0b3J5VHJlZU5vZGU+KCk7XG4gIGNvbnN0IGNoaWxkcmVuQnlQYXJlbnRJZCA9IG5ldyBNYXA8c3RyaW5nIHwgbnVsbCwgRGlyZWN0b3J5VHJlZU5vZGVbXT4oKTtcbiAgY29uc3Qgb3JwaGFuSWRzOiBzdHJpbmdbXSA9IFtdO1xuICBjb25zdCBjeWNsZUlkczogc3RyaW5nW10gPSBbXTtcblxuICBmb3IgKGNvbnN0IG5vZGUgb2Ygc29ydGVkTm9kZXMpIHtcbiAgICBub2RlQnlJZC5zZXQobm9kZS5pZCwge1xuICAgICAgLi4ubm9kZSxcbiAgICAgIGNoaWxkcmVuOiBbXSxcbiAgICAgIGRlcHRoOiAwXG4gICAgfSk7XG4gIH1cblxuICBmb3IgKGNvbnN0IG5vZGUgb2Ygbm9kZUJ5SWQudmFsdWVzKCkpIHtcbiAgICBsZXQgcGFyZW50SWQgPSBub2RlLnBhcmVudElkO1xuXG4gICAgaWYgKHBhcmVudElkICYmICFub2RlQnlJZC5oYXMocGFyZW50SWQpKSB7XG4gICAgICBvcnBoYW5JZHMucHVzaChub2RlLmlkKTtcbiAgICAgIHBhcmVudElkID0gbnVsbDtcbiAgICB9XG5cbiAgICBpZiAocGFyZW50SWQgJiYgY3JlYXRlc0N5Y2xlKG5vZGUuaWQsIHBhcmVudElkLCBub2RlQnlJZCkpIHtcbiAgICAgIGN5Y2xlSWRzLnB1c2gobm9kZS5pZCk7XG4gICAgICBwYXJlbnRJZCA9IG51bGw7XG4gICAgfVxuXG4gICAgY29uc3Qgc2libGluZ3MgPSBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KHBhcmVudElkKSA/PyBbXTtcbiAgICBzaWJsaW5ncy5wdXNoKG5vZGUpO1xuICAgIGNoaWxkcmVuQnlQYXJlbnRJZC5zZXQocGFyZW50SWQsIHNpYmxpbmdzKTtcbiAgfVxuXG4gIGF0dGFjaENoaWxkcmVuKG51bGwsIDAsIGNoaWxkcmVuQnlQYXJlbnRJZCk7XG5cbiAgcmV0dXJuIHtcbiAgICByb290czogY2hpbGRyZW5CeVBhcmVudElkLmdldChudWxsKSA/PyBbXSxcbiAgICBvcnBoYW5JZHMsXG4gICAgY3ljbGVJZHNcbiAgfTtcbn1cblxuLyoqIOmAkuW9kuaKiuWtkOiKgueCueaMguWIsOeItuiKgueCueS4i++8jOWQjOaXtuWGmeWFpeavj+S4quiKgueCueWcqOagkeS4reeahOa3seW6puOAgiAqL1xuZnVuY3Rpb24gYXR0YWNoQ2hpbGRyZW4oXG4gIHBhcmVudElkOiBzdHJpbmcgfCBudWxsLFxuICBkZXB0aDogbnVtYmVyLFxuICBjaGlsZHJlbkJ5UGFyZW50SWQ6IE1hcDxzdHJpbmcgfCBudWxsLCBEaXJlY3RvcnlUcmVlTm9kZVtdPlxuKSB7XG4gIGNvbnN0IGNoaWxkcmVuID0gY2hpbGRyZW5CeVBhcmVudElkLmdldChwYXJlbnRJZCkgPz8gW107XG5cbiAgZm9yIChjb25zdCBjaGlsZCBvZiBjaGlsZHJlbikge1xuICAgIGNoaWxkLmRlcHRoID0gZGVwdGg7XG4gICAgY2hpbGQuY2hpbGRyZW4gPSBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KGNoaWxkLmlkKSA/PyBbXTtcbiAgICBhdHRhY2hDaGlsZHJlbihjaGlsZC5pZCwgZGVwdGggKyAxLCBjaGlsZHJlbkJ5UGFyZW50SWQpO1xuICB9XG59XG5cbi8qKiDmo4Dmn6XmioogcGFyZW50SWQg5L2c5Li6IG5vZGVJZCDnmoTniLbnuqfmmK/lkKbkvJrlvaLmiJDlvqrnjq/lvJXnlKjjgIIgKi9cbmZ1bmN0aW9uIGNyZWF0ZXNDeWNsZShcbiAgbm9kZUlkOiBzdHJpbmcsXG4gIHBhcmVudElkOiBzdHJpbmcsXG4gIG5vZGVCeUlkOiBNYXA8c3RyaW5nLCBEaXJlY3RvcnlUcmVlTm9kZT5cbikge1xuICBsZXQgY3VycmVudFBhcmVudElkOiBzdHJpbmcgfCBudWxsID0gcGFyZW50SWQ7XG4gIGNvbnN0IHZpc2l0ZWQgPSBuZXcgU2V0PHN0cmluZz4oKTtcblxuICB3aGlsZSAoY3VycmVudFBhcmVudElkKSB7XG4gICAgaWYgKGN1cnJlbnRQYXJlbnRJZCA9PT0gbm9kZUlkKSB7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9XG5cbiAgICBpZiAodmlzaXRlZC5oYXMoY3VycmVudFBhcmVudElkKSkge1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfVxuXG4gICAgdmlzaXRlZC5hZGQoY3VycmVudFBhcmVudElkKTtcbiAgICBjdXJyZW50UGFyZW50SWQgPSBub2RlQnlJZC5nZXQoY3VycmVudFBhcmVudElkKT8ucGFyZW50SWQgPz8gbnVsbDtcbiAgfVxuXG4gIHJldHVybiBmYWxzZTtcbn1cblxuLyoqIOaMieS8muivnemhuuW6j+WSjOWIm+W7uuaXtumXtOeos+WumuaOkuW6j+ebruW9leiKgueCueOAgiAqL1xuZnVuY3Rpb24gY29tcGFyZVRyZWVOb2RlcyhsZWZ0OiBUcmVlTm9kZSwgcmlnaHQ6IFRyZWVOb2RlKSB7XG4gIGlmIChsZWZ0Lm9yZGVyICE9PSByaWdodC5vcmRlcikge1xuICAgIHJldHVybiBsZWZ0Lm9yZGVyIC0gcmlnaHQub3JkZXI7XG4gIH1cblxuICByZXR1cm4gbGVmdC5jcmVhdGVkQXQgLSByaWdodC5jcmVhdGVkQXQ7XG59XG4iLCJjb25zdCBBTkNIT1JfQVRUUklCVVRFID0gXCJkYXRhLWFpLWNhdGFsb2d1ZS1hbmNob3JcIjtcblxuLyoqIOWwhuiKgueCuSBpZCDovazmiJDpgILlkIjmlL7ov5sgRE9NIOWxnuaAp+WSjCBDU1Mg6YCJ5oup5Zmo55qE5a6J5YWo5a2X56ym5Liy44CCICovXG5leHBvcnQgZnVuY3Rpb24gdG9TYWZlQW5jaG9yUGFydCh2YWx1ZTogc3RyaW5nKSB7XG4gIHJldHVybiB2YWx1ZS5yZXBsYWNlKC9bXmEtekEtWjAtOV8tXS9nLCBcIi1cIik7XG59XG5cbi8qKiDmoLnmja7nm67lvZXoioLngrkgaWQg5rS+55Sf6L+Q6KGM5pe26ZSa54K5IGlk77yb6ZSa54K55LiN5oyB5LmF5YyW77yM5Y+q5Zyo6ZyA6KaB5pe26YeN5paw6K6h566X44CCICovXG5leHBvcnQgZnVuY3Rpb24gZ2V0Tm9kZUFuY2hvcklkKG5vZGVJZDogc3RyaW5nKSB7XG4gIHJldHVybiBgYWktY2F0YWxvZ3VlLSR7dG9TYWZlQW5jaG9yUGFydChub2RlSWQpfWA7XG59XG5cbi8qKiDnu5nmtojmga8gRE9NIOazqOWFpei/kOihjOaXtumUmueCue+8jOWQjue7reeCueWHu+ebruW9leaXtuWPr+S7peS8mOWFiOW/q+mAn+WumuS9jeOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGF0dGFjaE5vZGVBbmNob3IoZWxlbWVudDogSFRNTEVsZW1lbnQsIG5vZGVJZDogc3RyaW5nKSB7XG4gIGVsZW1lbnQuc2V0QXR0cmlidXRlKEFOQ0hPUl9BVFRSSUJVVEUsIGdldE5vZGVBbmNob3JJZChub2RlSWQpKTtcbn1cblxuLyoqIOWcqOaMh+WumiBET00g6IyD5Zu05YaF5oyJ6IqC54K5IGlkIOafpeaJvuW3sue7j+azqOWFpei/h+eahOi/kOihjOaXtumUmueCueOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGZpbmRFbGVtZW50QnlOb2RlQW5jaG9yKHJvb3Q6IFBhcmVudE5vZGUsIG5vZGVJZDogc3RyaW5nKSB7XG4gIGNvbnN0IGFuY2hvcklkID0gZ2V0Tm9kZUFuY2hvcklkKG5vZGVJZCk7XG4gIHJldHVybiByb290LnF1ZXJ5U2VsZWN0b3I8SFRNTEVsZW1lbnQ+KFxuICAgIGBbJHtBTkNIT1JfQVRUUklCVVRFfT1cIiR7YW5jaG9ySWR9XCJdYFxuICApO1xufVxuIiwiLyoqIOWwhua2iOaBr+aWh+acrOagh+WHhuWMlu+8jOmBv+WFjeaNouihjOOAgei/nue7reepuueZveOAgembtuWuveWtl+espuWvvOiHtOWQjOS4gOmXrumimOeul+WHuuS4jeWQjOWTiOW4jOOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG5vcm1hbGl6ZU1lc3NhZ2VUZXh0KHRleHQ6IHN0cmluZykge1xuICByZXR1cm4gdGV4dFxuICAgIC5yZXBsYWNlKC9bXFx1MjAwYi1cXHUyMDBkXFx1ZmVmZl0vZywgXCJcIilcbiAgICAucmVwbGFjZSgvXFxzKy9nLCBcIiBcIilcbiAgICAudHJpbSgpO1xufVxuXG4vKiog5qC55o2u5qCH5YeG5YyW5ZCO55qE5raI5oGv5paH5pys6K6h566XIFNIQS0yNTYg5ZOI5biM77yM55So5L2c5Yi35paw5ZCO5oGi5aSN5a6a5L2N55qE5paH5pys5oyH57q544CCICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gaGFzaFRleHQodGV4dDogc3RyaW5nKSB7XG4gIGNvbnN0IG5vcm1hbGl6ZWRUZXh0ID0gbm9ybWFsaXplTWVzc2FnZVRleHQodGV4dCk7XG4gIGNvbnN0IGJ5dGVzID0gbmV3IFRleHRFbmNvZGVyKCkuZW5jb2RlKG5vcm1hbGl6ZWRUZXh0KTtcbiAgY29uc3QgZGlnZXN0ID0gYXdhaXQgY3J5cHRvLnN1YnRsZS5kaWdlc3QoXCJTSEEtMjU2XCIsIGJ5dGVzKTtcblxuICByZXR1cm4gWy4uLm5ldyBVaW50OEFycmF5KGRpZ2VzdCldXG4gICAgLm1hcCgoYnl0ZSkgPT4gYnl0ZS50b1N0cmluZygxNikucGFkU3RhcnQoMiwgXCIwXCIpKVxuICAgIC5qb2luKFwiXCIpO1xufVxuIiwiaW1wb3J0IHsgaGFzaFRleHQgfSBmcm9tIFwiLi90ZXh0XCI7XG5pbXBvcnQgdHlwZSB7IFRyZWVOb2RlIH0gZnJvbSBcIi4vdHlwZXNcIjtcblxuZXhwb3J0IGludGVyZmFjZSBNZXNzYWdlRWxlbWVudENhbmRpZGF0ZSB7XG4gIGVsZW1lbnQ6IEhUTUxFbGVtZW50O1xuICBvcmRlcjogbnVtYmVyO1xuICB0ZXh0SGFzaDogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEZpbmRCZXN0TWVzc2FnZU1hdGNoT3B0aW9ucyB7XG4gIG5vZGU6IFRyZWVOb2RlO1xuICBlbGVtZW50czogSFRNTEVsZW1lbnRbXTtcbiAgZXh0cmFjdFRleHQoZWxlbWVudDogSFRNTEVsZW1lbnQpOiBzdHJpbmc7XG59XG5cbi8qKiDlsIbkuIDnu4Tmtojmga8gRE9NIOi9rOaIkOWPr+avlOi+g+eahOWAmemAiemhue+8jOWAmemAiemhuuW6j+aMieW9k+WJjSBET00g5Lit55qE55So5oi36Zeu6aKY6aG65bqP5LuOIDEg5byA5aeL44CCICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gY29sbGVjdE1lc3NhZ2VDYW5kaWRhdGVzKHtcbiAgZWxlbWVudHMsXG4gIGV4dHJhY3RUZXh0XG59OiBPbWl0PEZpbmRCZXN0TWVzc2FnZU1hdGNoT3B0aW9ucywgXCJub2RlXCI+KSB7XG4gIGNvbnN0IGNhbmRpZGF0ZXM6IE1lc3NhZ2VFbGVtZW50Q2FuZGlkYXRlW10gPSBbXTtcblxuICBmb3IgKGNvbnN0IFtpbmRleCwgZWxlbWVudF0gb2YgZWxlbWVudHMuZW50cmllcygpKSB7XG4gICAgY2FuZGlkYXRlcy5wdXNoKHtcbiAgICAgIGVsZW1lbnQsXG4gICAgICBvcmRlcjogaW5kZXggKyAxLFxuICAgICAgdGV4dEhhc2g6IGF3YWl0IGhhc2hUZXh0KGV4dHJhY3RUZXh0KGVsZW1lbnQpKVxuICAgIH0pO1xuICB9XG5cbiAgcmV0dXJuIGNhbmRpZGF0ZXM7XG59XG5cbi8qKiDlnKjlvZPliY3lt7LliqDovb3nmoTmtojmga8gRE9NIOS4reafpeaJvuebruagh+iKgueCue+8m+WmguaenOaWh+acrOmHjeWkje+8jOWImemAieaLqSBvcmRlciDmnIDmjqXov5HnmoTlgJnpgInjgIIgKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBmaW5kQmVzdE1lc3NhZ2VNYXRjaChvcHRpb25zOiBGaW5kQmVzdE1lc3NhZ2VNYXRjaE9wdGlvbnMpIHtcbiAgY29uc3QgY2FuZGlkYXRlcyA9IGF3YWl0IGNvbGxlY3RNZXNzYWdlQ2FuZGlkYXRlcyhvcHRpb25zKTtcbiAgcmV0dXJuIHNlbGVjdEJlc3RNZXNzYWdlQ2FuZGlkYXRlKG9wdGlvbnMubm9kZSwgY2FuZGlkYXRlcyk/LmVsZW1lbnQgPz8gbnVsbDtcbn1cblxuLyoqIOS7juW3sue7j+iuoeeul+WlveeahOWAmemAiemhuemHjOmAieaLqeacgOWMuemFjeeahOa2iOaBr++8jOS+v+S6jua1i+ivleWSjCBhZGFwdGVyIOWkjeeUqOOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHNlbGVjdEJlc3RNZXNzYWdlQ2FuZGlkYXRlKFxuICBub2RlOiBQaWNrPFRyZWVOb2RlLCBcInRleHRIYXNoXCIgfCBcIm9yZGVyXCI+LFxuICBjYW5kaWRhdGVzOiBNZXNzYWdlRWxlbWVudENhbmRpZGF0ZVtdXG4pIHtcbiAgY29uc3QgbWF0Y2hpbmdDYW5kaWRhdGVzID0gY2FuZGlkYXRlcy5maWx0ZXIoXG4gICAgKGNhbmRpZGF0ZSkgPT4gY2FuZGlkYXRlLnRleHRIYXNoID09PSBub2RlLnRleHRIYXNoXG4gICk7XG5cbiAgaWYgKG1hdGNoaW5nQ2FuZGlkYXRlcy5sZW5ndGggPD0gMSkge1xuICAgIHJldHVybiBtYXRjaGluZ0NhbmRpZGF0ZXNbMF0gPz8gbnVsbDtcbiAgfVxuXG4gIHJldHVybiBtYXRjaGluZ0NhbmRpZGF0ZXMuc29ydChcbiAgICAobGVmdCwgcmlnaHQpID0+XG4gICAgICBNYXRoLmFicyhsZWZ0Lm9yZGVyIC0gbm9kZS5vcmRlcikgLSBNYXRoLmFicyhyaWdodC5vcmRlciAtIG5vZGUub3JkZXIpXG4gIClbMF0gPz8gbnVsbDtcbn1cbiIsImltcG9ydCB7XG4gIGF0dGFjaE5vZGVBbmNob3IsXG4gIGZpbmRFbGVtZW50QnlOb2RlQW5jaG9yXG59IGZyb20gXCIuLi9jb3JlL2FuY2hvclwiO1xuaW1wb3J0IHsgZmluZEJlc3RNZXNzYWdlTWF0Y2ggfSBmcm9tIFwiLi4vY29yZS9kb20tbG9jYXRvclwiO1xuaW1wb3J0IHR5cGUgeyBUcmVlTm9kZSB9IGZyb20gXCIuLi9jb3JlL3R5cGVzXCI7XG5cbmNvbnN0IE1FU1NBR0VfSURfU0VMRUNUT1IgPSBcIltkYXRhLW1lc3NhZ2UtaWRdXCI7XG5jb25zdCBVU0VSX0JVQkJMRV9TRUxFQ1RPUiA9IFwiLmJnLWctc2VuZC1tc2ctYnViYmxlLWJnXCI7XG5jb25zdCBNQVhfU0NST0xMX0FUVEVNUFRTID0gMjQ7XG5jb25zdCBTQ1JPTExfU0VUVExFX01TID0gMjIwO1xuXG4vKiog5Yik5pat5b2T5YmN6aG16Z2i5piv5ZCm5piv6LGG5YyF5a+56K+d6aG144CCICovXG5leHBvcnQgZnVuY3Rpb24gaXNEb3ViYW9QYWdlKGxvY2F0aW9uOiBMb2NhdGlvbiA9IHdpbmRvdy5sb2NhdGlvbikge1xuICByZXR1cm4gKFxuICAgIGxvY2F0aW9uLmhvc3RuYW1lID09PSBcInd3dy5kb3ViYW8uY29tXCIgJiZcbiAgICAobG9jYXRpb24ucGF0aG5hbWUgPT09IFwiL2NoYXRcIiB8fCBsb2NhdGlvbi5wYXRobmFtZS5zdGFydHNXaXRoKFwiL2NoYXQvXCIpKVxuICApO1xufVxuXG4vKiog5LuO6LGG5YyF5a+56K+d6aG1IFVSTCDkuK3mj5Dlj5YgY29udmVyc2F0aW9uSWTjgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiBnZXREb3ViYW9Db252ZXJzYXRpb25JZChsb2NhdGlvbjogTG9jYXRpb24gPSB3aW5kb3cubG9jYXRpb24pIHtcbiAgY29uc3QgbWF0Y2ggPSBsb2NhdGlvbi5wYXRobmFtZS5tYXRjaCgvXlxcL2NoYXRcXC8oW14vPyNdKykvKTtcbiAgcmV0dXJuIG1hdGNoPy5bMV0gPz8gbnVsbDtcbn1cblxuLyoqIOaMieebruW9leiKgueCuei3s+i9rOWIsOixhuWMhemhtemdouS4reeahOeUqOaIt+mXrumimOa2iOaBr+OAgiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNjcm9sbERvdWJhb1RvTm9kZShcbiAgbm9kZTogVHJlZU5vZGUsXG4gIHJvb3Q6IFBhcmVudE5vZGUgPSBkb2N1bWVudFxuKSB7XG4gIGNvbnN0IGFuY2hvcmVkRWxlbWVudCA9IGZpbmRFbGVtZW50QnlOb2RlQW5jaG9yKHJvb3QsIG5vZGUuaWQpO1xuXG4gIGlmIChhbmNob3JlZEVsZW1lbnQpIHtcbiAgICBzY3JvbGxNZXNzYWdlSW50b1ZpZXcoYW5jaG9yZWRFbGVtZW50KTtcbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIGNvbnN0IGxvYWRlZEVsZW1lbnQgPSBhd2FpdCBmaW5kTG9hZGVkRG91YmFvVXNlck1lc3NhZ2Uobm9kZSwgcm9vdCk7XG5cbiAgaWYgKGxvYWRlZEVsZW1lbnQpIHtcbiAgICBhdHRhY2hOb2RlQW5jaG9yKGxvYWRlZEVsZW1lbnQsIG5vZGUuaWQpO1xuICAgIHNjcm9sbE1lc3NhZ2VJbnRvVmlldyhsb2FkZWRFbGVtZW50KTtcbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIHJldHVybiBzY3JvbGxBbmRGaW5kRG91YmFvVXNlck1lc3NhZ2Uobm9kZSwgcm9vdCk7XG59XG5cbi8qKiDmn6Xmib7osYbljIXpobXpnaLlvZPliY3lj6/op4Ev5bey5Yqg6L2955qE55So5oi35raI5oGvIERPTeOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGdldERvdWJhb1VzZXJNZXNzYWdlRWxlbWVudHMocm9vdDogUGFyZW50Tm9kZSA9IGRvY3VtZW50KSB7XG4gIHJldHVybiBnZXREb3ViYW9NZXNzYWdlRWxlbWVudHMocm9vdCkuZmlsdGVyKGlzRG91YmFvVXNlck1lc3NhZ2VFbGVtZW50KTtcbn1cblxuLyoqIOafpeaJvuixhuWMhemhtemdouW9k+WJjeWPr+ingeaIluW3suWKoOi9veeahOWFqOmDqOa2iOaBryBET03jgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiBnZXREb3ViYW9NZXNzYWdlRWxlbWVudHMocm9vdDogUGFyZW50Tm9kZSA9IGRvY3VtZW50KSB7XG4gIHJldHVybiBBcnJheS5mcm9tKHJvb3QucXVlcnlTZWxlY3RvckFsbDxIVE1MRWxlbWVudD4oTUVTU0FHRV9JRF9TRUxFQ1RPUikpO1xufVxuXG4vKiog5LuO6LGG5YyF55So5oi35raI5oGvIERPTSDkuK3mj5Dlj5bpl67popjmlofmnKzjgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiBleHRyYWN0RG91YmFvVXNlck1lc3NhZ2VUZXh0KGVsZW1lbnQ6IEhUTUxFbGVtZW50KSB7XG4gIGNvbnN0IGJ1YmJsZSA9IGVsZW1lbnQucXVlcnlTZWxlY3RvcjxIVE1MRWxlbWVudD4oVVNFUl9CVUJCTEVfU0VMRUNUT1IpO1xuICByZXR1cm4gKGJ1YmJsZSA/PyBlbGVtZW50KS5pbm5lclRleHQ7XG59XG5cbi8qKiDmn6Xmib7osYbljIXomZrmi5/liJfooajnmoTmu5rliqjlrrnlmajjgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiBnZXREb3ViYW9NZXNzYWdlU2Nyb2xsZXIocm9vdDogUGFyZW50Tm9kZSA9IGRvY3VtZW50KSB7XG4gIGNvbnN0IHNjcm9sbGVycyA9IEFycmF5LmZyb20ocm9vdC5xdWVyeVNlbGVjdG9yQWxsPEhUTUxFbGVtZW50PihcIi5zY3JvbGxlclwiKSk7XG5cbiAgcmV0dXJuIHNjcm9sbGVycy5maW5kKChlbGVtZW50KSA9PiB7XG4gICAgcmV0dXJuIChcbiAgICAgIGVsZW1lbnQuc2Nyb2xsSGVpZ2h0ID4gZWxlbWVudC5jbGllbnRIZWlnaHQgJiZcbiAgICAgIGVsZW1lbnQucXVlcnlTZWxlY3RvcihNRVNTQUdFX0lEX1NFTEVDVE9SKVxuICAgICk7XG4gIH0pID8/IG51bGw7XG59XG5cbi8qKiDliKTmlq3kuIDkuKrluKYgZGF0YS1tZXNzYWdlLWlkIOeahOa2iOaBryBET00g5piv5ZCm5piv55So5oi35Y+R6YCB55qE6Zeu6aKY44CCICovXG5leHBvcnQgZnVuY3Rpb24gaXNEb3ViYW9Vc2VyTWVzc2FnZUVsZW1lbnQoZWxlbWVudDogSFRNTEVsZW1lbnQpIHtcbiAgcmV0dXJuIChcbiAgICBlbGVtZW50LmNsYXNzTGlzdC5jb250YWlucyhcImp1c3RpZnktZW5kXCIpIHx8XG4gICAgQm9vbGVhbihlbGVtZW50LnF1ZXJ5U2VsZWN0b3IoVVNFUl9CVUJCTEVfU0VMRUNUT1IpKVxuICApO1xufVxuXG4vKiog5LuO5oyH5a6a5raI5oGv5ZCR5YmN5p+l5om+5pyA6L+R5LiA5p2h55So5oi35raI5oGv44CCICovXG5leHBvcnQgZnVuY3Rpb24gZmluZFByZXZpb3VzRG91YmFvVXNlck1lc3NhZ2UoXG4gIG1lc3NhZ2U6IEhUTUxFbGVtZW50LFxuICByb290OiBQYXJlbnROb2RlID0gZG9jdW1lbnRcbikge1xuICBjb25zdCBtZXNzYWdlcyA9IGdldERvdWJhb01lc3NhZ2VFbGVtZW50cyhyb290KTtcbiAgY29uc3QgbWVzc2FnZUluZGV4ID0gbWVzc2FnZXMuaW5kZXhPZihtZXNzYWdlKTtcblxuICBpZiAobWVzc2FnZUluZGV4IDw9IDApIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuXG4gIGZvciAobGV0IGluZGV4ID0gbWVzc2FnZUluZGV4IC0gMTsgaW5kZXggPj0gMDsgaW5kZXggLT0gMSkge1xuICAgIGNvbnN0IGNhbmRpZGF0ZSA9IG1lc3NhZ2VzW2luZGV4XTtcblxuICAgIGlmIChjYW5kaWRhdGUgJiYgaXNEb3ViYW9Vc2VyTWVzc2FnZUVsZW1lbnQoY2FuZGlkYXRlKSkge1xuICAgICAgcmV0dXJuIGNhbmRpZGF0ZTtcbiAgICB9XG4gIH1cblxuICByZXR1cm4gbnVsbDtcbn1cblxuLyoqIOWcqOW9k+WJjeW3suWKoOi9veeahOixhuWMheeUqOaIt+a2iOaBr+mHjOafpeaJvuebruagh+iKgueCueOAgiAqL1xuYXN5bmMgZnVuY3Rpb24gZmluZExvYWRlZERvdWJhb1VzZXJNZXNzYWdlKFxuICBub2RlOiBUcmVlTm9kZSxcbiAgcm9vdDogUGFyZW50Tm9kZVxuKSB7XG4gIGNvbnN0IHNvdXJjZUVsZW1lbnQgPSBmaW5kRG91YmFvTWVzc2FnZUJ5U291cmNlSWQobm9kZSwgcm9vdCk7XG5cbiAgaWYgKHNvdXJjZUVsZW1lbnQgJiYgaXNEb3ViYW9Vc2VyTWVzc2FnZUVsZW1lbnQoc291cmNlRWxlbWVudCkpIHtcbiAgICByZXR1cm4gc291cmNlRWxlbWVudDtcbiAgfVxuXG4gIHJldHVybiBmaW5kQmVzdE1lc3NhZ2VNYXRjaCh7XG4gICAgbm9kZSxcbiAgICBlbGVtZW50czogZ2V0RG91YmFvVXNlck1lc3NhZ2VFbGVtZW50cyhyb290KSxcbiAgICBleHRyYWN0VGV4dDogZXh0cmFjdERvdWJhb1VzZXJNZXNzYWdlVGV4dFxuICB9KTtcbn1cblxuLyoqIOS8mOWFiOeUqOixhuWMheiHquW3seeahCBkYXRhLW1lc3NhZ2UtaWQg5p+l5om+5raI5oGvIERPTeOAgiAqL1xuZnVuY3Rpb24gZmluZERvdWJhb01lc3NhZ2VCeVNvdXJjZUlkKG5vZGU6IFRyZWVOb2RlLCByb290OiBQYXJlbnROb2RlKSB7XG4gIGlmICghbm9kZS5zb3VyY2VNZXNzYWdlSWQpIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuXG4gIHJldHVybiByb290LnF1ZXJ5U2VsZWN0b3I8SFRNTEVsZW1lbnQ+KFxuICAgIGBbZGF0YS1tZXNzYWdlLWlkPVwiJHtub2RlLnNvdXJjZU1lc3NhZ2VJZH1cIl1gXG4gICk7XG59XG5cbi8qKiDlr7nosYbljIXomZrmi5/liJfooajlkJHkuIrmu5rliqjliqDovb3ml6fmtojmga/vvIzlubblnKjmr4/mrKHliqDovb3lkI7ph43or5XlrprkvY3jgIIgKi9cbmFzeW5jIGZ1bmN0aW9uIHNjcm9sbEFuZEZpbmREb3ViYW9Vc2VyTWVzc2FnZShcbiAgbm9kZTogVHJlZU5vZGUsXG4gIHJvb3Q6IFBhcmVudE5vZGVcbikge1xuICBjb25zdCBzY3JvbGxlciA9IGdldERvdWJhb01lc3NhZ2VTY3JvbGxlcihyb290KTtcblxuICBpZiAoIXNjcm9sbGVyKSB7XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgZm9yIChsZXQgYXR0ZW1wdCA9IDA7IGF0dGVtcHQgPCBNQVhfU0NST0xMX0FUVEVNUFRTOyBhdHRlbXB0ICs9IDEpIHtcbiAgICBjb25zdCBiZWZvcmVTY3JvbGxUb3AgPSBzY3JvbGxlci5zY3JvbGxUb3A7XG4gICAgc2Nyb2xsVG93YXJkT2xkZXJNZXNzYWdlcyhzY3JvbGxlcik7XG4gICAgYXdhaXQgd2FpdChTQ1JPTExfU0VUVExFX01TKTtcblxuICAgIGNvbnN0IGVsZW1lbnQgPSBhd2FpdCBmaW5kTG9hZGVkRG91YmFvVXNlck1lc3NhZ2Uobm9kZSwgcm9vdCk7XG5cbiAgICBpZiAoZWxlbWVudCkge1xuICAgICAgYXR0YWNoTm9kZUFuY2hvcihlbGVtZW50LCBub2RlLmlkKTtcbiAgICAgIHNjcm9sbE1lc3NhZ2VJbnRvVmlldyhlbGVtZW50KTtcbiAgICAgIHJldHVybiB0cnVlO1xuICAgIH1cblxuICAgIGlmIChzY3JvbGxlci5zY3JvbGxUb3AgPT09IGJlZm9yZVNjcm9sbFRvcCAmJiBzY3JvbGxlci5zY3JvbGxUb3AgPD0gMCkge1xuICAgICAgYnJlYWs7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIGZhbHNlO1xufVxuXG4vKiog5bCG6LGG5YyF5rua5Yqo5a655Zmo5ZCR5pu05pep55qE5raI5oGv5pa55ZCR56e75Yqo5LiA5bGP44CCICovXG5mdW5jdGlvbiBzY3JvbGxUb3dhcmRPbGRlck1lc3NhZ2VzKHNjcm9sbGVyOiBIVE1MRWxlbWVudCkge1xuICBzY3JvbGxlci5zY3JvbGxCeSh7XG4gICAgdG9wOiAtTWF0aC5tYXgoc2Nyb2xsZXIuY2xpZW50SGVpZ2h0ICogMC44NSwgNDgwKSxcbiAgICBiZWhhdmlvcjogXCJhdXRvXCJcbiAgfSk7XG59XG5cbi8qKiDlsIbljLnphY3liLDnmoTmtojmga/mu5rliqjliLDop4blj6PkuK3pl7TvvIzmlrnkvr/nlKjmiLfnoa7orqTot7Povaznu5PmnpzjgIIgKi9cbmZ1bmN0aW9uIHNjcm9sbE1lc3NhZ2VJbnRvVmlldyhlbGVtZW50OiBIVE1MRWxlbWVudCkge1xuICBlbGVtZW50LnNjcm9sbEludG9WaWV3KHtcbiAgICBibG9jazogXCJjZW50ZXJcIixcbiAgICBpbmxpbmU6IFwibmVhcmVzdFwiLFxuICAgIGJlaGF2aW9yOiBcInNtb290aFwiXG4gIH0pO1xufVxuXG4vKiog562J5b6F6Jma5ouf5YiX6KGo5a6M5oiQ5LiA6L2uIERPTSDmm7TmlrDjgIIgKi9cbmZ1bmN0aW9uIHdhaXQobXM6IG51bWJlcikge1xuICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHdpbmRvdy5zZXRUaW1lb3V0KHJlc29sdmUsIG1zKSk7XG59XG4iLCIvLyAjcmVnaW9uIHNuaXBwZXRcbmV4cG9ydCBjb25zdCBicm93c2VyID0gZ2xvYmFsVGhpcy5icm93c2VyPy5ydW50aW1lPy5pZFxuICA/IGdsb2JhbFRoaXMuYnJvd3NlclxuICA6IGdsb2JhbFRoaXMuY2hyb21lO1xuLy8gI2VuZHJlZ2lvbiBzbmlwcGV0XG4iLCJjb25zdCBFX1RJTUVPVVQgPSBuZXcgRXJyb3IoJ3RpbWVvdXQgd2hpbGUgd2FpdGluZyBmb3IgbXV0ZXggdG8gYmVjb21lIGF2YWlsYWJsZScpO1xuY29uc3QgRV9BTFJFQURZX0xPQ0tFRCA9IG5ldyBFcnJvcignbXV0ZXggYWxyZWFkeSBsb2NrZWQnKTtcbmNvbnN0IEVfQ0FOQ0VMRUQgPSBuZXcgRXJyb3IoJ3JlcXVlc3QgZm9yIGxvY2sgY2FuY2VsZWQnKTtcblxudmFyIF9fYXdhaXRlciQyID0gKHVuZGVmaW5lZCAmJiB1bmRlZmluZWQuX19hd2FpdGVyKSB8fCBmdW5jdGlvbiAodGhpc0FyZywgX2FyZ3VtZW50cywgUCwgZ2VuZXJhdG9yKSB7XG4gICAgZnVuY3Rpb24gYWRvcHQodmFsdWUpIHsgcmV0dXJuIHZhbHVlIGluc3RhbmNlb2YgUCA/IHZhbHVlIDogbmV3IFAoZnVuY3Rpb24gKHJlc29sdmUpIHsgcmVzb2x2ZSh2YWx1ZSk7IH0pOyB9XG4gICAgcmV0dXJuIG5ldyAoUCB8fCAoUCA9IFByb21pc2UpKShmdW5jdGlvbiAocmVzb2x2ZSwgcmVqZWN0KSB7XG4gICAgICAgIGZ1bmN0aW9uIGZ1bGZpbGxlZCh2YWx1ZSkgeyB0cnkgeyBzdGVwKGdlbmVyYXRvci5uZXh0KHZhbHVlKSk7IH0gY2F0Y2ggKGUpIHsgcmVqZWN0KGUpOyB9IH1cbiAgICAgICAgZnVuY3Rpb24gcmVqZWN0ZWQodmFsdWUpIHsgdHJ5IHsgc3RlcChnZW5lcmF0b3JbXCJ0aHJvd1wiXSh2YWx1ZSkpOyB9IGNhdGNoIChlKSB7IHJlamVjdChlKTsgfSB9XG4gICAgICAgIGZ1bmN0aW9uIHN0ZXAocmVzdWx0KSB7IHJlc3VsdC5kb25lID8gcmVzb2x2ZShyZXN1bHQudmFsdWUpIDogYWRvcHQocmVzdWx0LnZhbHVlKS50aGVuKGZ1bGZpbGxlZCwgcmVqZWN0ZWQpOyB9XG4gICAgICAgIHN0ZXAoKGdlbmVyYXRvciA9IGdlbmVyYXRvci5hcHBseSh0aGlzQXJnLCBfYXJndW1lbnRzIHx8IFtdKSkubmV4dCgpKTtcbiAgICB9KTtcbn07XG5jbGFzcyBTZW1hcGhvcmUge1xuICAgIGNvbnN0cnVjdG9yKF92YWx1ZSwgX2NhbmNlbEVycm9yID0gRV9DQU5DRUxFRCkge1xuICAgICAgICB0aGlzLl92YWx1ZSA9IF92YWx1ZTtcbiAgICAgICAgdGhpcy5fY2FuY2VsRXJyb3IgPSBfY2FuY2VsRXJyb3I7XG4gICAgICAgIHRoaXMuX3F1ZXVlID0gW107XG4gICAgICAgIHRoaXMuX3dlaWdodGVkV2FpdGVycyA9IFtdO1xuICAgIH1cbiAgICBhY3F1aXJlKHdlaWdodCA9IDEsIHByaW9yaXR5ID0gMCkge1xuICAgICAgICBpZiAod2VpZ2h0IDw9IDApXG4gICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYGludmFsaWQgd2VpZ2h0ICR7d2VpZ2h0fTogbXVzdCBiZSBwb3NpdGl2ZWApO1xuICAgICAgICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUsIHJlamVjdCkgPT4ge1xuICAgICAgICAgICAgY29uc3QgdGFzayA9IHsgcmVzb2x2ZSwgcmVqZWN0LCB3ZWlnaHQsIHByaW9yaXR5IH07XG4gICAgICAgICAgICBjb25zdCBpID0gZmluZEluZGV4RnJvbUVuZCh0aGlzLl9xdWV1ZSwgKG90aGVyKSA9PiBwcmlvcml0eSA8PSBvdGhlci5wcmlvcml0eSk7XG4gICAgICAgICAgICBpZiAoaSA9PT0gLTEgJiYgd2VpZ2h0IDw9IHRoaXMuX3ZhbHVlKSB7XG4gICAgICAgICAgICAgICAgLy8gTmVlZHMgaW1tZWRpYXRlIGRpc3BhdGNoLCBza2lwIHRoZSBxdWV1ZVxuICAgICAgICAgICAgICAgIHRoaXMuX2Rpc3BhdGNoSXRlbSh0YXNrKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGVsc2Uge1xuICAgICAgICAgICAgICAgIHRoaXMuX3F1ZXVlLnNwbGljZShpICsgMSwgMCwgdGFzayk7XG4gICAgICAgICAgICB9XG4gICAgICAgIH0pO1xuICAgIH1cbiAgICBydW5FeGNsdXNpdmUoY2FsbGJhY2tfMSkge1xuICAgICAgICByZXR1cm4gX19hd2FpdGVyJDIodGhpcywgYXJndW1lbnRzLCB2b2lkIDAsIGZ1bmN0aW9uKiAoY2FsbGJhY2ssIHdlaWdodCA9IDEsIHByaW9yaXR5ID0gMCkge1xuICAgICAgICAgICAgY29uc3QgW3ZhbHVlLCByZWxlYXNlXSA9IHlpZWxkIHRoaXMuYWNxdWlyZSh3ZWlnaHQsIHByaW9yaXR5KTtcbiAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgcmV0dXJuIHlpZWxkIGNhbGxiYWNrKHZhbHVlKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGZpbmFsbHkge1xuICAgICAgICAgICAgICAgIHJlbGVhc2UoKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgfSk7XG4gICAgfVxuICAgIHdhaXRGb3JVbmxvY2sod2VpZ2h0ID0gMSwgcHJpb3JpdHkgPSAwKSB7XG4gICAgICAgIGlmICh3ZWlnaHQgPD0gMClcbiAgICAgICAgICAgIHRocm93IG5ldyBFcnJvcihgaW52YWxpZCB3ZWlnaHQgJHt3ZWlnaHR9OiBtdXN0IGJlIHBvc2l0aXZlYCk7XG4gICAgICAgIGlmICh0aGlzLl9jb3VsZExvY2tJbW1lZGlhdGVseSh3ZWlnaHQsIHByaW9yaXR5KSkge1xuICAgICAgICAgICAgcmV0dXJuIFByb21pc2UucmVzb2x2ZSgpO1xuICAgICAgICB9XG4gICAgICAgIGVsc2Uge1xuICAgICAgICAgICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB7XG4gICAgICAgICAgICAgICAgaWYgKCF0aGlzLl93ZWlnaHRlZFdhaXRlcnNbd2VpZ2h0IC0gMV0pXG4gICAgICAgICAgICAgICAgICAgIHRoaXMuX3dlaWdodGVkV2FpdGVyc1t3ZWlnaHQgLSAxXSA9IFtdO1xuICAgICAgICAgICAgICAgIGluc2VydFNvcnRlZCh0aGlzLl93ZWlnaHRlZFdhaXRlcnNbd2VpZ2h0IC0gMV0sIHsgcmVzb2x2ZSwgcHJpb3JpdHkgfSk7XG4gICAgICAgICAgICB9KTtcbiAgICAgICAgfVxuICAgIH1cbiAgICBpc0xvY2tlZCgpIHtcbiAgICAgICAgcmV0dXJuIHRoaXMuX3ZhbHVlIDw9IDA7XG4gICAgfVxuICAgIGdldFZhbHVlKCkge1xuICAgICAgICByZXR1cm4gdGhpcy5fdmFsdWU7XG4gICAgfVxuICAgIHNldFZhbHVlKHZhbHVlKSB7XG4gICAgICAgIHRoaXMuX3ZhbHVlID0gdmFsdWU7XG4gICAgICAgIHRoaXMuX2Rpc3BhdGNoUXVldWUoKTtcbiAgICB9XG4gICAgcmVsZWFzZSh3ZWlnaHQgPSAxKSB7XG4gICAgICAgIGlmICh3ZWlnaHQgPD0gMClcbiAgICAgICAgICAgIHRocm93IG5ldyBFcnJvcihgaW52YWxpZCB3ZWlnaHQgJHt3ZWlnaHR9OiBtdXN0IGJlIHBvc2l0aXZlYCk7XG4gICAgICAgIHRoaXMuX3ZhbHVlICs9IHdlaWdodDtcbiAgICAgICAgdGhpcy5fZGlzcGF0Y2hRdWV1ZSgpO1xuICAgIH1cbiAgICBjYW5jZWwoKSB7XG4gICAgICAgIHRoaXMuX3F1ZXVlLmZvckVhY2goKGVudHJ5KSA9PiBlbnRyeS5yZWplY3QodGhpcy5fY2FuY2VsRXJyb3IpKTtcbiAgICAgICAgdGhpcy5fcXVldWUgPSBbXTtcbiAgICB9XG4gICAgX2Rpc3BhdGNoUXVldWUoKSB7XG4gICAgICAgIHRoaXMuX2RyYWluVW5sb2NrV2FpdGVycygpO1xuICAgICAgICB3aGlsZSAodGhpcy5fcXVldWUubGVuZ3RoID4gMCAmJiB0aGlzLl9xdWV1ZVswXS53ZWlnaHQgPD0gdGhpcy5fdmFsdWUpIHtcbiAgICAgICAgICAgIHRoaXMuX2Rpc3BhdGNoSXRlbSh0aGlzLl9xdWV1ZS5zaGlmdCgpKTtcbiAgICAgICAgICAgIHRoaXMuX2RyYWluVW5sb2NrV2FpdGVycygpO1xuICAgICAgICB9XG4gICAgfVxuICAgIF9kaXNwYXRjaEl0ZW0oaXRlbSkge1xuICAgICAgICBjb25zdCBwcmV2aW91c1ZhbHVlID0gdGhpcy5fdmFsdWU7XG4gICAgICAgIHRoaXMuX3ZhbHVlIC09IGl0ZW0ud2VpZ2h0O1xuICAgICAgICBpdGVtLnJlc29sdmUoW3ByZXZpb3VzVmFsdWUsIHRoaXMuX25ld1JlbGVhc2VyKGl0ZW0ud2VpZ2h0KV0pO1xuICAgIH1cbiAgICBfbmV3UmVsZWFzZXIod2VpZ2h0KSB7XG4gICAgICAgIGxldCBjYWxsZWQgPSBmYWxzZTtcbiAgICAgICAgcmV0dXJuICgpID0+IHtcbiAgICAgICAgICAgIGlmIChjYWxsZWQpXG4gICAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgY2FsbGVkID0gdHJ1ZTtcbiAgICAgICAgICAgIHRoaXMucmVsZWFzZSh3ZWlnaHQpO1xuICAgICAgICB9O1xuICAgIH1cbiAgICBfZHJhaW5VbmxvY2tXYWl0ZXJzKCkge1xuICAgICAgICBpZiAodGhpcy5fcXVldWUubGVuZ3RoID09PSAwKSB7XG4gICAgICAgICAgICBmb3IgKGxldCB3ZWlnaHQgPSB0aGlzLl92YWx1ZTsgd2VpZ2h0ID4gMDsgd2VpZ2h0LS0pIHtcbiAgICAgICAgICAgICAgICBjb25zdCB3YWl0ZXJzID0gdGhpcy5fd2VpZ2h0ZWRXYWl0ZXJzW3dlaWdodCAtIDFdO1xuICAgICAgICAgICAgICAgIGlmICghd2FpdGVycylcbiAgICAgICAgICAgICAgICAgICAgY29udGludWU7XG4gICAgICAgICAgICAgICAgd2FpdGVycy5mb3JFYWNoKCh3YWl0ZXIpID0+IHdhaXRlci5yZXNvbHZlKCkpO1xuICAgICAgICAgICAgICAgIHRoaXMuX3dlaWdodGVkV2FpdGVyc1t3ZWlnaHQgLSAxXSA9IFtdO1xuICAgICAgICAgICAgfVxuICAgICAgICB9XG4gICAgICAgIGVsc2Uge1xuICAgICAgICAgICAgY29uc3QgcXVldWVkUHJpb3JpdHkgPSB0aGlzLl9xdWV1ZVswXS5wcmlvcml0eTtcbiAgICAgICAgICAgIGZvciAobGV0IHdlaWdodCA9IHRoaXMuX3ZhbHVlOyB3ZWlnaHQgPiAwOyB3ZWlnaHQtLSkge1xuICAgICAgICAgICAgICAgIGNvbnN0IHdhaXRlcnMgPSB0aGlzLl93ZWlnaHRlZFdhaXRlcnNbd2VpZ2h0IC0gMV07XG4gICAgICAgICAgICAgICAgaWYgKCF3YWl0ZXJzKVxuICAgICAgICAgICAgICAgICAgICBjb250aW51ZTtcbiAgICAgICAgICAgICAgICBjb25zdCBpID0gd2FpdGVycy5maW5kSW5kZXgoKHdhaXRlcikgPT4gd2FpdGVyLnByaW9yaXR5IDw9IHF1ZXVlZFByaW9yaXR5KTtcbiAgICAgICAgICAgICAgICAoaSA9PT0gLTEgPyB3YWl0ZXJzIDogd2FpdGVycy5zcGxpY2UoMCwgaSkpXG4gICAgICAgICAgICAgICAgICAgIC5mb3JFYWNoKCh3YWl0ZXIgPT4gd2FpdGVyLnJlc29sdmUoKSkpO1xuICAgICAgICAgICAgfVxuICAgICAgICB9XG4gICAgfVxuICAgIF9jb3VsZExvY2tJbW1lZGlhdGVseSh3ZWlnaHQsIHByaW9yaXR5KSB7XG4gICAgICAgIHJldHVybiAodGhpcy5fcXVldWUubGVuZ3RoID09PSAwIHx8IHRoaXMuX3F1ZXVlWzBdLnByaW9yaXR5IDwgcHJpb3JpdHkpICYmXG4gICAgICAgICAgICB3ZWlnaHQgPD0gdGhpcy5fdmFsdWU7XG4gICAgfVxufVxuZnVuY3Rpb24gaW5zZXJ0U29ydGVkKGEsIHYpIHtcbiAgICBjb25zdCBpID0gZmluZEluZGV4RnJvbUVuZChhLCAob3RoZXIpID0+IHYucHJpb3JpdHkgPD0gb3RoZXIucHJpb3JpdHkpO1xuICAgIGEuc3BsaWNlKGkgKyAxLCAwLCB2KTtcbn1cbmZ1bmN0aW9uIGZpbmRJbmRleEZyb21FbmQoYSwgcHJlZGljYXRlKSB7XG4gICAgZm9yIChsZXQgaSA9IGEubGVuZ3RoIC0gMTsgaSA+PSAwOyBpLS0pIHtcbiAgICAgICAgaWYgKHByZWRpY2F0ZShhW2ldKSkge1xuICAgICAgICAgICAgcmV0dXJuIGk7XG4gICAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIC0xO1xufVxuXG52YXIgX19hd2FpdGVyJDEgPSAodW5kZWZpbmVkICYmIHVuZGVmaW5lZC5fX2F3YWl0ZXIpIHx8IGZ1bmN0aW9uICh0aGlzQXJnLCBfYXJndW1lbnRzLCBQLCBnZW5lcmF0b3IpIHtcbiAgICBmdW5jdGlvbiBhZG9wdCh2YWx1ZSkgeyByZXR1cm4gdmFsdWUgaW5zdGFuY2VvZiBQID8gdmFsdWUgOiBuZXcgUChmdW5jdGlvbiAocmVzb2x2ZSkgeyByZXNvbHZlKHZhbHVlKTsgfSk7IH1cbiAgICByZXR1cm4gbmV3IChQIHx8IChQID0gUHJvbWlzZSkpKGZ1bmN0aW9uIChyZXNvbHZlLCByZWplY3QpIHtcbiAgICAgICAgZnVuY3Rpb24gZnVsZmlsbGVkKHZhbHVlKSB7IHRyeSB7IHN0ZXAoZ2VuZXJhdG9yLm5leHQodmFsdWUpKTsgfSBjYXRjaCAoZSkgeyByZWplY3QoZSk7IH0gfVxuICAgICAgICBmdW5jdGlvbiByZWplY3RlZCh2YWx1ZSkgeyB0cnkgeyBzdGVwKGdlbmVyYXRvcltcInRocm93XCJdKHZhbHVlKSk7IH0gY2F0Y2ggKGUpIHsgcmVqZWN0KGUpOyB9IH1cbiAgICAgICAgZnVuY3Rpb24gc3RlcChyZXN1bHQpIHsgcmVzdWx0LmRvbmUgPyByZXNvbHZlKHJlc3VsdC52YWx1ZSkgOiBhZG9wdChyZXN1bHQudmFsdWUpLnRoZW4oZnVsZmlsbGVkLCByZWplY3RlZCk7IH1cbiAgICAgICAgc3RlcCgoZ2VuZXJhdG9yID0gZ2VuZXJhdG9yLmFwcGx5KHRoaXNBcmcsIF9hcmd1bWVudHMgfHwgW10pKS5uZXh0KCkpO1xuICAgIH0pO1xufTtcbmNsYXNzIE11dGV4IHtcbiAgICBjb25zdHJ1Y3RvcihjYW5jZWxFcnJvcikge1xuICAgICAgICB0aGlzLl9zZW1hcGhvcmUgPSBuZXcgU2VtYXBob3JlKDEsIGNhbmNlbEVycm9yKTtcbiAgICB9XG4gICAgYWNxdWlyZSgpIHtcbiAgICAgICAgcmV0dXJuIF9fYXdhaXRlciQxKHRoaXMsIGFyZ3VtZW50cywgdm9pZCAwLCBmdW5jdGlvbiogKHByaW9yaXR5ID0gMCkge1xuICAgICAgICAgICAgY29uc3QgWywgcmVsZWFzZXJdID0geWllbGQgdGhpcy5fc2VtYXBob3JlLmFjcXVpcmUoMSwgcHJpb3JpdHkpO1xuICAgICAgICAgICAgcmV0dXJuIHJlbGVhc2VyO1xuICAgICAgICB9KTtcbiAgICB9XG4gICAgcnVuRXhjbHVzaXZlKGNhbGxiYWNrLCBwcmlvcml0eSA9IDApIHtcbiAgICAgICAgcmV0dXJuIHRoaXMuX3NlbWFwaG9yZS5ydW5FeGNsdXNpdmUoKCkgPT4gY2FsbGJhY2soKSwgMSwgcHJpb3JpdHkpO1xuICAgIH1cbiAgICBpc0xvY2tlZCgpIHtcbiAgICAgICAgcmV0dXJuIHRoaXMuX3NlbWFwaG9yZS5pc0xvY2tlZCgpO1xuICAgIH1cbiAgICB3YWl0Rm9yVW5sb2NrKHByaW9yaXR5ID0gMCkge1xuICAgICAgICByZXR1cm4gdGhpcy5fc2VtYXBob3JlLndhaXRGb3JVbmxvY2soMSwgcHJpb3JpdHkpO1xuICAgIH1cbiAgICByZWxlYXNlKCkge1xuICAgICAgICBpZiAodGhpcy5fc2VtYXBob3JlLmlzTG9ja2VkKCkpXG4gICAgICAgICAgICB0aGlzLl9zZW1hcGhvcmUucmVsZWFzZSgpO1xuICAgIH1cbiAgICBjYW5jZWwoKSB7XG4gICAgICAgIHJldHVybiB0aGlzLl9zZW1hcGhvcmUuY2FuY2VsKCk7XG4gICAgfVxufVxuXG52YXIgX19hd2FpdGVyID0gKHVuZGVmaW5lZCAmJiB1bmRlZmluZWQuX19hd2FpdGVyKSB8fCBmdW5jdGlvbiAodGhpc0FyZywgX2FyZ3VtZW50cywgUCwgZ2VuZXJhdG9yKSB7XG4gICAgZnVuY3Rpb24gYWRvcHQodmFsdWUpIHsgcmV0dXJuIHZhbHVlIGluc3RhbmNlb2YgUCA/IHZhbHVlIDogbmV3IFAoZnVuY3Rpb24gKHJlc29sdmUpIHsgcmVzb2x2ZSh2YWx1ZSk7IH0pOyB9XG4gICAgcmV0dXJuIG5ldyAoUCB8fCAoUCA9IFByb21pc2UpKShmdW5jdGlvbiAocmVzb2x2ZSwgcmVqZWN0KSB7XG4gICAgICAgIGZ1bmN0aW9uIGZ1bGZpbGxlZCh2YWx1ZSkgeyB0cnkgeyBzdGVwKGdlbmVyYXRvci5uZXh0KHZhbHVlKSk7IH0gY2F0Y2ggKGUpIHsgcmVqZWN0KGUpOyB9IH1cbiAgICAgICAgZnVuY3Rpb24gcmVqZWN0ZWQodmFsdWUpIHsgdHJ5IHsgc3RlcChnZW5lcmF0b3JbXCJ0aHJvd1wiXSh2YWx1ZSkpOyB9IGNhdGNoIChlKSB7IHJlamVjdChlKTsgfSB9XG4gICAgICAgIGZ1bmN0aW9uIHN0ZXAocmVzdWx0KSB7IHJlc3VsdC5kb25lID8gcmVzb2x2ZShyZXN1bHQudmFsdWUpIDogYWRvcHQocmVzdWx0LnZhbHVlKS50aGVuKGZ1bGZpbGxlZCwgcmVqZWN0ZWQpOyB9XG4gICAgICAgIHN0ZXAoKGdlbmVyYXRvciA9IGdlbmVyYXRvci5hcHBseSh0aGlzQXJnLCBfYXJndW1lbnRzIHx8IFtdKSkubmV4dCgpKTtcbiAgICB9KTtcbn07XG5mdW5jdGlvbiB3aXRoVGltZW91dChzeW5jLCB0aW1lb3V0LCB0aW1lb3V0RXJyb3IgPSBFX1RJTUVPVVQpIHtcbiAgICByZXR1cm4ge1xuICAgICAgICBhY3F1aXJlOiAod2VpZ2h0T3JQcmlvcml0eSwgcHJpb3JpdHkpID0+IHtcbiAgICAgICAgICAgIGxldCB3ZWlnaHQ7XG4gICAgICAgICAgICBpZiAoaXNTZW1hcGhvcmUoc3luYykpIHtcbiAgICAgICAgICAgICAgICB3ZWlnaHQgPSB3ZWlnaHRPclByaW9yaXR5O1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgZWxzZSB7XG4gICAgICAgICAgICAgICAgd2VpZ2h0ID0gdW5kZWZpbmVkO1xuICAgICAgICAgICAgICAgIHByaW9yaXR5ID0gd2VpZ2h0T3JQcmlvcml0eTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGlmICh3ZWlnaHQgIT09IHVuZGVmaW5lZCAmJiB3ZWlnaHQgPD0gMCkge1xuICAgICAgICAgICAgICAgIHRocm93IG5ldyBFcnJvcihgaW52YWxpZCB3ZWlnaHQgJHt3ZWlnaHR9OiBtdXN0IGJlIHBvc2l0aXZlYCk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUsIHJlamVjdCkgPT4gX19hd2FpdGVyKHRoaXMsIHZvaWQgMCwgdm9pZCAwLCBmdW5jdGlvbiogKCkge1xuICAgICAgICAgICAgICAgIGxldCBpc1RpbWVvdXQgPSBmYWxzZTtcbiAgICAgICAgICAgICAgICBjb25zdCBoYW5kbGUgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgICAgICAgICAgICAgICAgaXNUaW1lb3V0ID0gdHJ1ZTtcbiAgICAgICAgICAgICAgICAgICAgcmVqZWN0KHRpbWVvdXRFcnJvcik7XG4gICAgICAgICAgICAgICAgfSwgdGltZW91dCk7XG4gICAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgdGlja2V0ID0geWllbGQgKGlzU2VtYXBob3JlKHN5bmMpXG4gICAgICAgICAgICAgICAgICAgICAgICA/IHN5bmMuYWNxdWlyZSh3ZWlnaHQsIHByaW9yaXR5KVxuICAgICAgICAgICAgICAgICAgICAgICAgOiBzeW5jLmFjcXVpcmUocHJpb3JpdHkpKTtcbiAgICAgICAgICAgICAgICAgICAgaWYgKGlzVGltZW91dCkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY29uc3QgcmVsZWFzZSA9IEFycmF5LmlzQXJyYXkodGlja2V0KSA/IHRpY2tldFsxXSA6IHRpY2tldDtcbiAgICAgICAgICAgICAgICAgICAgICAgIHJlbGVhc2UoKTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICBlbHNlIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNsZWFyVGltZW91dChoYW5kbGUpO1xuICAgICAgICAgICAgICAgICAgICAgICAgcmVzb2x2ZSh0aWNrZXQpO1xuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIGNhdGNoIChlKSB7XG4gICAgICAgICAgICAgICAgICAgIGlmICghaXNUaW1lb3V0KSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBjbGVhclRpbWVvdXQoaGFuZGxlKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIHJlamVjdChlKTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH0pKTtcbiAgICAgICAgfSxcbiAgICAgICAgcnVuRXhjbHVzaXZlKGNhbGxiYWNrLCB3ZWlnaHQsIHByaW9yaXR5KSB7XG4gICAgICAgICAgICByZXR1cm4gX19hd2FpdGVyKHRoaXMsIHZvaWQgMCwgdm9pZCAwLCBmdW5jdGlvbiogKCkge1xuICAgICAgICAgICAgICAgIGxldCByZWxlYXNlID0gKCkgPT4gdW5kZWZpbmVkO1xuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHRpY2tldCA9IHlpZWxkIHRoaXMuYWNxdWlyZSh3ZWlnaHQsIHByaW9yaXR5KTtcbiAgICAgICAgICAgICAgICAgICAgaWYgKEFycmF5LmlzQXJyYXkodGlja2V0KSkge1xuICAgICAgICAgICAgICAgICAgICAgICAgcmVsZWFzZSA9IHRpY2tldFsxXTtcbiAgICAgICAgICAgICAgICAgICAgICAgIHJldHVybiB5aWVsZCBjYWxsYmFjayh0aWNrZXRbMF0pO1xuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICAgIGVsc2Uge1xuICAgICAgICAgICAgICAgICAgICAgICAgcmVsZWFzZSA9IHRpY2tldDtcbiAgICAgICAgICAgICAgICAgICAgICAgIHJldHVybiB5aWVsZCBjYWxsYmFjaygpO1xuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIGZpbmFsbHkge1xuICAgICAgICAgICAgICAgICAgICByZWxlYXNlKCk7XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgfSk7XG4gICAgICAgIH0sXG4gICAgICAgIHJlbGVhc2Uod2VpZ2h0KSB7XG4gICAgICAgICAgICBzeW5jLnJlbGVhc2Uod2VpZ2h0KTtcbiAgICAgICAgfSxcbiAgICAgICAgY2FuY2VsKCkge1xuICAgICAgICAgICAgcmV0dXJuIHN5bmMuY2FuY2VsKCk7XG4gICAgICAgIH0sXG4gICAgICAgIHdhaXRGb3JVbmxvY2s6ICh3ZWlnaHRPclByaW9yaXR5LCBwcmlvcml0eSkgPT4ge1xuICAgICAgICAgICAgbGV0IHdlaWdodDtcbiAgICAgICAgICAgIGlmIChpc1NlbWFwaG9yZShzeW5jKSkge1xuICAgICAgICAgICAgICAgIHdlaWdodCA9IHdlaWdodE9yUHJpb3JpdHk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBlbHNlIHtcbiAgICAgICAgICAgICAgICB3ZWlnaHQgPSB1bmRlZmluZWQ7XG4gICAgICAgICAgICAgICAgcHJpb3JpdHkgPSB3ZWlnaHRPclByaW9yaXR5O1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgaWYgKHdlaWdodCAhPT0gdW5kZWZpbmVkICYmIHdlaWdodCA8PSAwKSB7XG4gICAgICAgICAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBpbnZhbGlkIHdlaWdodCAke3dlaWdodH06IG11c3QgYmUgcG9zaXRpdmVgKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XG4gICAgICAgICAgICAgICAgY29uc3QgaGFuZGxlID0gc2V0VGltZW91dCgoKSA9PiByZWplY3QodGltZW91dEVycm9yKSwgdGltZW91dCk7XG4gICAgICAgICAgICAgICAgKGlzU2VtYXBob3JlKHN5bmMpXG4gICAgICAgICAgICAgICAgICAgID8gc3luYy53YWl0Rm9yVW5sb2NrKHdlaWdodCwgcHJpb3JpdHkpXG4gICAgICAgICAgICAgICAgICAgIDogc3luYy53YWl0Rm9yVW5sb2NrKHByaW9yaXR5KSkudGhlbigoKSA9PiB7XG4gICAgICAgICAgICAgICAgICAgIGNsZWFyVGltZW91dChoYW5kbGUpO1xuICAgICAgICAgICAgICAgICAgICByZXNvbHZlKCk7XG4gICAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICB9KTtcbiAgICAgICAgfSxcbiAgICAgICAgaXNMb2NrZWQ6ICgpID0+IHN5bmMuaXNMb2NrZWQoKSxcbiAgICAgICAgZ2V0VmFsdWU6ICgpID0+IHN5bmMuZ2V0VmFsdWUoKSxcbiAgICAgICAgc2V0VmFsdWU6ICh2YWx1ZSkgPT4gc3luYy5zZXRWYWx1ZSh2YWx1ZSksXG4gICAgfTtcbn1cbmZ1bmN0aW9uIGlzU2VtYXBob3JlKHN5bmMpIHtcbiAgICByZXR1cm4gc3luYy5nZXRWYWx1ZSAhPT0gdW5kZWZpbmVkO1xufVxuXG4vLyBlc2xpbnQtZGlzYWJsZS1uZXh0LWxpc25lIEB0eXBlc2NyaXB0LWVzbGludC9leHBsaWNpdC1tb2R1bGUtYm91bmRhcnktdHlwZXNcbmZ1bmN0aW9uIHRyeUFjcXVpcmUoc3luYywgYWxyZWFkeUFjcXVpcmVkRXJyb3IgPSBFX0FMUkVBRFlfTE9DS0VEKSB7XG4gICAgLy8gZXNsaW50LWRpc2FibGUtbmV4dC1saW5lIEB0eXBlc2NyaXB0LWVzbGludC9uby1leHBsaWNpdC1hbnlcbiAgICByZXR1cm4gd2l0aFRpbWVvdXQoc3luYywgMCwgYWxyZWFkeUFjcXVpcmVkRXJyb3IpO1xufVxuXG5leHBvcnQgeyBFX0FMUkVBRFlfTE9DS0VELCBFX0NBTkNFTEVELCBFX1RJTUVPVVQsIE11dGV4LCBTZW1hcGhvcmUsIHRyeUFjcXVpcmUsIHdpdGhUaW1lb3V0IH07XG4iLCJ2YXIgaGFzID0gT2JqZWN0LnByb3RvdHlwZS5oYXNPd25Qcm9wZXJ0eTtcblxuZXhwb3J0IGZ1bmN0aW9uIGRlcXVhbChmb28sIGJhcikge1xuXHR2YXIgY3RvciwgbGVuO1xuXHRpZiAoZm9vID09PSBiYXIpIHJldHVybiB0cnVlO1xuXG5cdGlmIChmb28gJiYgYmFyICYmIChjdG9yPWZvby5jb25zdHJ1Y3RvcikgPT09IGJhci5jb25zdHJ1Y3Rvcikge1xuXHRcdGlmIChjdG9yID09PSBEYXRlKSByZXR1cm4gZm9vLmdldFRpbWUoKSA9PT0gYmFyLmdldFRpbWUoKTtcblx0XHRpZiAoY3RvciA9PT0gUmVnRXhwKSByZXR1cm4gZm9vLnRvU3RyaW5nKCkgPT09IGJhci50b1N0cmluZygpO1xuXG5cdFx0aWYgKGN0b3IgPT09IEFycmF5KSB7XG5cdFx0XHRpZiAoKGxlbj1mb28ubGVuZ3RoKSA9PT0gYmFyLmxlbmd0aCkge1xuXHRcdFx0XHR3aGlsZSAobGVuLS0gJiYgZGVxdWFsKGZvb1tsZW5dLCBiYXJbbGVuXSkpO1xuXHRcdFx0fVxuXHRcdFx0cmV0dXJuIGxlbiA9PT0gLTE7XG5cdFx0fVxuXG5cdFx0aWYgKCFjdG9yIHx8IHR5cGVvZiBmb28gPT09ICdvYmplY3QnKSB7XG5cdFx0XHRsZW4gPSAwO1xuXHRcdFx0Zm9yIChjdG9yIGluIGZvbykge1xuXHRcdFx0XHRpZiAoaGFzLmNhbGwoZm9vLCBjdG9yKSAmJiArK2xlbiAmJiAhaGFzLmNhbGwoYmFyLCBjdG9yKSkgcmV0dXJuIGZhbHNlO1xuXHRcdFx0XHRpZiAoIShjdG9yIGluIGJhcikgfHwgIWRlcXVhbChmb29bY3Rvcl0sIGJhcltjdG9yXSkpIHJldHVybiBmYWxzZTtcblx0XHRcdH1cblx0XHRcdHJldHVybiBPYmplY3Qua2V5cyhiYXIpLmxlbmd0aCA9PT0gbGVuO1xuXHRcdH1cblx0fVxuXG5cdHJldHVybiBmb28gIT09IGZvbyAmJiBiYXIgIT09IGJhcjtcbn1cbiIsImltcG9ydCB7IGJyb3dzZXIgfSBmcm9tIFwiQHd4dC1kZXYvYnJvd3NlclwiO1xuaW1wb3J0IHsgTXV0ZXggfSBmcm9tIFwiYXN5bmMtbXV0ZXhcIjtcbmltcG9ydCB7IGRlcXVhbCB9IGZyb20gXCJkZXF1YWwvbGl0ZVwiO1xuXG4vLyNyZWdpb24gc3JjL2luZGV4LnRzXG4vKipcbiogU2ltcGxpZmllZCBzdG9yYWdlIEFQSXMgd2l0aCBzdXBwb3J0IGZvciB2ZXJzaW9uZWQgZmllbGRzLCBzbmFwc2hvdHMsIG1ldGFkYXRhLCBhbmQgaXRlbSBkZWZpbml0aW9ucy5cbipcbiogU2VlIFt0aGUgZ3VpZGVdKGh0dHBzOi8vd3h0LmRldi9zdG9yYWdlLmh0bWwpIGZvciBtb3JlIGluZm9ybWF0aW9uLlxuKiBAbW9kdWxlIEB3eHQtZGV2L3N0b3JhZ2VcbiovXG5jb25zdCBzdG9yYWdlID0gY3JlYXRlU3RvcmFnZSgpO1xuZnVuY3Rpb24gY3JlYXRlU3RvcmFnZSgpIHtcblx0Y29uc3QgZHJpdmVycyA9IHtcblx0XHRsb2NhbDogY3JlYXRlRHJpdmVyKFwibG9jYWxcIiksXG5cdFx0c2Vzc2lvbjogY3JlYXRlRHJpdmVyKFwic2Vzc2lvblwiKSxcblx0XHRzeW5jOiBjcmVhdGVEcml2ZXIoXCJzeW5jXCIpLFxuXHRcdG1hbmFnZWQ6IGNyZWF0ZURyaXZlcihcIm1hbmFnZWRcIilcblx0fTtcblx0Y29uc3QgZ2V0RHJpdmVyID0gKGFyZWEpID0+IHtcblx0XHRjb25zdCBkcml2ZXIgPSBkcml2ZXJzW2FyZWFdO1xuXHRcdGlmIChkcml2ZXIgPT0gbnVsbCkge1xuXHRcdFx0Y29uc3QgYXJlYU5hbWVzID0gT2JqZWN0LmtleXMoZHJpdmVycykuam9pbihcIiwgXCIpO1xuXHRcdFx0dGhyb3cgRXJyb3IoYEludmFsaWQgYXJlYSBcIiR7YXJlYX1cIi4gT3B0aW9uczogJHthcmVhTmFtZXN9YCk7XG5cdFx0fVxuXHRcdHJldHVybiBkcml2ZXI7XG5cdH07XG5cdGNvbnN0IHJlc29sdmVLZXkgPSAoa2V5KSA9PiB7XG5cdFx0Y29uc3QgZGVsaW1pbmF0b3JJbmRleCA9IGtleS5pbmRleE9mKFwiOlwiKTtcblx0XHRjb25zdCBkcml2ZXJBcmVhID0ga2V5LnN1YnN0cmluZygwLCBkZWxpbWluYXRvckluZGV4KTtcblx0XHRjb25zdCBkcml2ZXJLZXkgPSBrZXkuc3Vic3RyaW5nKGRlbGltaW5hdG9ySW5kZXggKyAxKTtcblx0XHRpZiAoZHJpdmVyS2V5ID09IG51bGwpIHRocm93IEVycm9yKGBTdG9yYWdlIGtleSBzaG91bGQgYmUgaW4gdGhlIGZvcm0gb2YgXCJhcmVhOmtleVwiLCBidXQgcmVjZWl2ZWQgXCIke2tleX1cImApO1xuXHRcdHJldHVybiB7XG5cdFx0XHRkcml2ZXJBcmVhLFxuXHRcdFx0ZHJpdmVyS2V5LFxuXHRcdFx0ZHJpdmVyOiBnZXREcml2ZXIoZHJpdmVyQXJlYSlcblx0XHR9O1xuXHR9O1xuXHRjb25zdCBnZXRNZXRhS2V5ID0gKGtleSkgPT4ga2V5ICsgXCIkXCI7XG5cdGNvbnN0IG1lcmdlTWV0YSA9IChvbGRNZXRhLCBuZXdNZXRhKSA9PiB7XG5cdFx0Y29uc3QgbmV3RmllbGRzID0geyAuLi5vbGRNZXRhIH07XG5cdFx0T2JqZWN0LmVudHJpZXMobmV3TWV0YSkuZm9yRWFjaCgoW2tleSwgdmFsdWVdKSA9PiB7XG5cdFx0XHRpZiAodmFsdWUgPT0gbnVsbCkgZGVsZXRlIG5ld0ZpZWxkc1trZXldO1xuXHRcdFx0ZWxzZSBuZXdGaWVsZHNba2V5XSA9IHZhbHVlO1xuXHRcdH0pO1xuXHRcdHJldHVybiBuZXdGaWVsZHM7XG5cdH07XG5cdGNvbnN0IGdldFZhbHVlT3JGYWxsYmFjayA9ICh2YWx1ZSwgZmFsbGJhY2spID0+IHZhbHVlID8/IGZhbGxiYWNrID8/IG51bGw7XG5cdGNvbnN0IGdldE1ldGFWYWx1ZSA9IChwcm9wZXJ0aWVzKSA9PiB0eXBlb2YgcHJvcGVydGllcyA9PT0gXCJvYmplY3RcIiAmJiAhQXJyYXkuaXNBcnJheShwcm9wZXJ0aWVzKSA/IHByb3BlcnRpZXMgOiB7fTtcblx0Y29uc3QgZ2V0SXRlbSA9IGFzeW5jIChkcml2ZXIsIGRyaXZlcktleSwgb3B0cykgPT4ge1xuXHRcdHJldHVybiBnZXRWYWx1ZU9yRmFsbGJhY2soYXdhaXQgZHJpdmVyLmdldEl0ZW0oZHJpdmVyS2V5KSwgb3B0cz8uZmFsbGJhY2sgPz8gb3B0cz8uZGVmYXVsdFZhbHVlKTtcblx0fTtcblx0Y29uc3QgZ2V0TWV0YSA9IGFzeW5jIChkcml2ZXIsIGRyaXZlcktleSkgPT4ge1xuXHRcdGNvbnN0IG1ldGFLZXkgPSBnZXRNZXRhS2V5KGRyaXZlcktleSk7XG5cdFx0cmV0dXJuIGdldE1ldGFWYWx1ZShhd2FpdCBkcml2ZXIuZ2V0SXRlbShtZXRhS2V5KSk7XG5cdH07XG5cdGNvbnN0IHNldEl0ZW0gPSBhc3luYyAoZHJpdmVyLCBkcml2ZXJLZXksIHZhbHVlKSA9PiB7XG5cdFx0YXdhaXQgZHJpdmVyLnNldEl0ZW0oZHJpdmVyS2V5LCB2YWx1ZSA/PyBudWxsKTtcblx0fTtcblx0Y29uc3Qgc2V0TWV0YSA9IGFzeW5jIChkcml2ZXIsIGRyaXZlcktleSwgcHJvcGVydGllcykgPT4ge1xuXHRcdGNvbnN0IG1ldGFLZXkgPSBnZXRNZXRhS2V5KGRyaXZlcktleSk7XG5cdFx0Y29uc3QgZXhpc3RpbmdGaWVsZHMgPSBnZXRNZXRhVmFsdWUoYXdhaXQgZHJpdmVyLmdldEl0ZW0obWV0YUtleSkpO1xuXHRcdGF3YWl0IGRyaXZlci5zZXRJdGVtKG1ldGFLZXksIG1lcmdlTWV0YShleGlzdGluZ0ZpZWxkcywgcHJvcGVydGllcykpO1xuXHR9O1xuXHRjb25zdCByZW1vdmVJdGVtID0gYXN5bmMgKGRyaXZlciwgZHJpdmVyS2V5LCBvcHRzKSA9PiB7XG5cdFx0YXdhaXQgZHJpdmVyLnJlbW92ZUl0ZW0oZHJpdmVyS2V5KTtcblx0XHRpZiAob3B0cz8ucmVtb3ZlTWV0YSkge1xuXHRcdFx0Y29uc3QgbWV0YUtleSA9IGdldE1ldGFLZXkoZHJpdmVyS2V5KTtcblx0XHRcdGF3YWl0IGRyaXZlci5yZW1vdmVJdGVtKG1ldGFLZXkpO1xuXHRcdH1cblx0fTtcblx0Y29uc3QgcmVtb3ZlTWV0YSA9IGFzeW5jIChkcml2ZXIsIGRyaXZlcktleSwgcHJvcGVydGllcykgPT4ge1xuXHRcdGNvbnN0IG1ldGFLZXkgPSBnZXRNZXRhS2V5KGRyaXZlcktleSk7XG5cdFx0aWYgKHByb3BlcnRpZXMgPT0gbnVsbCkgYXdhaXQgZHJpdmVyLnJlbW92ZUl0ZW0obWV0YUtleSk7XG5cdFx0ZWxzZSB7XG5cdFx0XHRjb25zdCBuZXdGaWVsZHMgPSBnZXRNZXRhVmFsdWUoYXdhaXQgZHJpdmVyLmdldEl0ZW0obWV0YUtleSkpO1xuXHRcdFx0W3Byb3BlcnRpZXNdLmZsYXQoKS5mb3JFYWNoKChmaWVsZCkgPT4gZGVsZXRlIG5ld0ZpZWxkc1tmaWVsZF0pO1xuXHRcdFx0YXdhaXQgZHJpdmVyLnNldEl0ZW0obWV0YUtleSwgbmV3RmllbGRzKTtcblx0XHR9XG5cdH07XG5cdGNvbnN0IHdhdGNoID0gKGRyaXZlciwgZHJpdmVyS2V5LCBjYikgPT4gZHJpdmVyLndhdGNoKGRyaXZlcktleSwgY2IpO1xuXHRyZXR1cm4ge1xuXHRcdGdldEl0ZW06IGFzeW5jIChrZXksIG9wdHMpID0+IHtcblx0XHRcdGNvbnN0IHsgZHJpdmVyLCBkcml2ZXJLZXkgfSA9IHJlc29sdmVLZXkoa2V5KTtcblx0XHRcdHJldHVybiBhd2FpdCBnZXRJdGVtKGRyaXZlciwgZHJpdmVyS2V5LCBvcHRzKTtcblx0XHR9LFxuXHRcdGdldEl0ZW1zOiBhc3luYyAoa2V5cykgPT4ge1xuXHRcdFx0Y29uc3QgYXJlYVRvS2V5TWFwID0gLyogQF9fUFVSRV9fICovIG5ldyBNYXAoKTtcblx0XHRcdGNvbnN0IGtleVRvT3B0c01hcCA9IC8qIEBfX1BVUkVfXyAqLyBuZXcgTWFwKCk7XG5cdFx0XHRjb25zdCBvcmRlcmVkS2V5cyA9IFtdO1xuXHRcdFx0a2V5cy5mb3JFYWNoKChrZXkpID0+IHtcblx0XHRcdFx0bGV0IGtleVN0cjtcblx0XHRcdFx0bGV0IG9wdHM7XG5cdFx0XHRcdGlmICh0eXBlb2Yga2V5ID09PSBcInN0cmluZ1wiKSBrZXlTdHIgPSBrZXk7XG5cdFx0XHRcdGVsc2UgaWYgKFwiZ2V0VmFsdWVcIiBpbiBrZXkpIHtcblx0XHRcdFx0XHRrZXlTdHIgPSBrZXkua2V5O1xuXHRcdFx0XHRcdG9wdHMgPSB7IGZhbGxiYWNrOiBrZXkuZmFsbGJhY2sgfTtcblx0XHRcdFx0fSBlbHNlIHtcblx0XHRcdFx0XHRrZXlTdHIgPSBrZXkua2V5O1xuXHRcdFx0XHRcdG9wdHMgPSBrZXkub3B0aW9ucztcblx0XHRcdFx0fVxuXHRcdFx0XHRvcmRlcmVkS2V5cy5wdXNoKGtleVN0cik7XG5cdFx0XHRcdGNvbnN0IHsgZHJpdmVyQXJlYSwgZHJpdmVyS2V5IH0gPSByZXNvbHZlS2V5KGtleVN0cik7XG5cdFx0XHRcdGNvbnN0IGFyZWFLZXlzID0gYXJlYVRvS2V5TWFwLmdldChkcml2ZXJBcmVhKSA/PyBbXTtcblx0XHRcdFx0YXJlYVRvS2V5TWFwLnNldChkcml2ZXJBcmVhLCBhcmVhS2V5cy5jb25jYXQoZHJpdmVyS2V5KSk7XG5cdFx0XHRcdGtleVRvT3B0c01hcC5zZXQoa2V5U3RyLCBvcHRzKTtcblx0XHRcdH0pO1xuXHRcdFx0Y29uc3QgcmVzdWx0c01hcCA9IC8qIEBfX1BVUkVfXyAqLyBuZXcgTWFwKCk7XG5cdFx0XHRhd2FpdCBQcm9taXNlLmFsbChBcnJheS5mcm9tKGFyZWFUb0tleU1hcC5lbnRyaWVzKCkpLm1hcChhc3luYyAoW2RyaXZlckFyZWEsIGtleXNdKSA9PiB7XG5cdFx0XHRcdChhd2FpdCBkcml2ZXJzW2RyaXZlckFyZWFdLmdldEl0ZW1zKGtleXMpKS5mb3JFYWNoKChkcml2ZXJSZXN1bHQpID0+IHtcblx0XHRcdFx0XHRjb25zdCBrZXkgPSBgJHtkcml2ZXJBcmVhfToke2RyaXZlclJlc3VsdC5rZXl9YDtcblx0XHRcdFx0XHRjb25zdCBvcHRzID0ga2V5VG9PcHRzTWFwLmdldChrZXkpO1xuXHRcdFx0XHRcdGNvbnN0IHZhbHVlID0gZ2V0VmFsdWVPckZhbGxiYWNrKGRyaXZlclJlc3VsdC52YWx1ZSwgb3B0cz8uZmFsbGJhY2sgPz8gb3B0cz8uZGVmYXVsdFZhbHVlKTtcblx0XHRcdFx0XHRyZXN1bHRzTWFwLnNldChrZXksIHZhbHVlKTtcblx0XHRcdFx0fSk7XG5cdFx0XHR9KSk7XG5cdFx0XHRyZXR1cm4gb3JkZXJlZEtleXMubWFwKChrZXkpID0+ICh7XG5cdFx0XHRcdGtleSxcblx0XHRcdFx0dmFsdWU6IHJlc3VsdHNNYXAuZ2V0KGtleSlcblx0XHRcdH0pKTtcblx0XHR9LFxuXHRcdGdldE1ldGE6IGFzeW5jIChrZXkpID0+IHtcblx0XHRcdGNvbnN0IHsgZHJpdmVyLCBkcml2ZXJLZXkgfSA9IHJlc29sdmVLZXkoa2V5KTtcblx0XHRcdHJldHVybiBhd2FpdCBnZXRNZXRhKGRyaXZlciwgZHJpdmVyS2V5KTtcblx0XHR9LFxuXHRcdGdldE1ldGFzOiBhc3luYyAoYXJncykgPT4ge1xuXHRcdFx0Y29uc3Qga2V5cyA9IGFyZ3MubWFwKChhcmcpID0+IHtcblx0XHRcdFx0Y29uc3Qga2V5ID0gdHlwZW9mIGFyZyA9PT0gXCJzdHJpbmdcIiA/IGFyZyA6IGFyZy5rZXk7XG5cdFx0XHRcdGNvbnN0IHsgZHJpdmVyQXJlYSwgZHJpdmVyS2V5IH0gPSByZXNvbHZlS2V5KGtleSk7XG5cdFx0XHRcdHJldHVybiB7XG5cdFx0XHRcdFx0a2V5LFxuXHRcdFx0XHRcdGRyaXZlckFyZWEsXG5cdFx0XHRcdFx0ZHJpdmVyS2V5LFxuXHRcdFx0XHRcdGRyaXZlck1ldGFLZXk6IGdldE1ldGFLZXkoZHJpdmVyS2V5KVxuXHRcdFx0XHR9O1xuXHRcdFx0fSk7XG5cdFx0XHRjb25zdCBhcmVhVG9Ecml2ZXJNZXRhS2V5c01hcCA9IGtleXMucmVkdWNlKChtYXAsIGtleSkgPT4ge1xuXHRcdFx0XHRtYXBba2V5LmRyaXZlckFyZWFdID8/PSBbXTtcblx0XHRcdFx0bWFwW2tleS5kcml2ZXJBcmVhXS5wdXNoKGtleSk7XG5cdFx0XHRcdHJldHVybiBtYXA7XG5cdFx0XHR9LCB7fSk7XG5cdFx0XHRjb25zdCByZXN1bHRzTWFwID0ge307XG5cdFx0XHRhd2FpdCBQcm9taXNlLmFsbChPYmplY3QuZW50cmllcyhhcmVhVG9Ecml2ZXJNZXRhS2V5c01hcCkubWFwKGFzeW5jIChbYXJlYSwga2V5c10pID0+IHtcblx0XHRcdFx0Y29uc3QgYXJlYVJlcyA9IGF3YWl0IGJyb3dzZXIuc3RvcmFnZVthcmVhXS5nZXQoa2V5cy5tYXAoKGtleSkgPT4ga2V5LmRyaXZlck1ldGFLZXkpKTtcblx0XHRcdFx0a2V5cy5mb3JFYWNoKChrZXkpID0+IHtcblx0XHRcdFx0XHRyZXN1bHRzTWFwW2tleS5rZXldID0gYXJlYVJlc1trZXkuZHJpdmVyTWV0YUtleV0gPz8ge307XG5cdFx0XHRcdH0pO1xuXHRcdFx0fSkpO1xuXHRcdFx0cmV0dXJuIGtleXMubWFwKChrZXkpID0+ICh7XG5cdFx0XHRcdGtleToga2V5LmtleSxcblx0XHRcdFx0bWV0YTogcmVzdWx0c01hcFtrZXkua2V5XVxuXHRcdFx0fSkpO1xuXHRcdH0sXG5cdFx0c2V0SXRlbTogYXN5bmMgKGtleSwgdmFsdWUpID0+IHtcblx0XHRcdGNvbnN0IHsgZHJpdmVyLCBkcml2ZXJLZXkgfSA9IHJlc29sdmVLZXkoa2V5KTtcblx0XHRcdGF3YWl0IHNldEl0ZW0oZHJpdmVyLCBkcml2ZXJLZXksIHZhbHVlKTtcblx0XHR9LFxuXHRcdHNldEl0ZW1zOiBhc3luYyAoaXRlbXMpID0+IHtcblx0XHRcdGNvbnN0IGFyZWFUb0tleVZhbHVlTWFwID0ge307XG5cdFx0XHRpdGVtcy5mb3JFYWNoKChpdGVtKSA9PiB7XG5cdFx0XHRcdGNvbnN0IHsgZHJpdmVyQXJlYSwgZHJpdmVyS2V5IH0gPSByZXNvbHZlS2V5KFwia2V5XCIgaW4gaXRlbSA/IGl0ZW0ua2V5IDogaXRlbS5pdGVtLmtleSk7XG5cdFx0XHRcdGFyZWFUb0tleVZhbHVlTWFwW2RyaXZlckFyZWFdID8/PSBbXTtcblx0XHRcdFx0YXJlYVRvS2V5VmFsdWVNYXBbZHJpdmVyQXJlYV0ucHVzaCh7XG5cdFx0XHRcdFx0a2V5OiBkcml2ZXJLZXksXG5cdFx0XHRcdFx0dmFsdWU6IGl0ZW0udmFsdWVcblx0XHRcdFx0fSk7XG5cdFx0XHR9KTtcblx0XHRcdGF3YWl0IFByb21pc2UuYWxsKE9iamVjdC5lbnRyaWVzKGFyZWFUb0tleVZhbHVlTWFwKS5tYXAoYXN5bmMgKFtkcml2ZXJBcmVhLCB2YWx1ZXNdKSA9PiB7XG5cdFx0XHRcdGF3YWl0IGdldERyaXZlcihkcml2ZXJBcmVhKS5zZXRJdGVtcyh2YWx1ZXMpO1xuXHRcdFx0fSkpO1xuXHRcdH0sXG5cdFx0c2V0TWV0YTogYXN5bmMgKGtleSwgcHJvcGVydGllcykgPT4ge1xuXHRcdFx0Y29uc3QgeyBkcml2ZXIsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShrZXkpO1xuXHRcdFx0YXdhaXQgc2V0TWV0YShkcml2ZXIsIGRyaXZlcktleSwgcHJvcGVydGllcyk7XG5cdFx0fSxcblx0XHRzZXRNZXRhczogYXN5bmMgKGl0ZW1zKSA9PiB7XG5cdFx0XHRjb25zdCBhcmVhVG9NZXRhVXBkYXRlc01hcCA9IHt9O1xuXHRcdFx0aXRlbXMuZm9yRWFjaCgoaXRlbSkgPT4ge1xuXHRcdFx0XHRjb25zdCB7IGRyaXZlckFyZWEsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShcImtleVwiIGluIGl0ZW0gPyBpdGVtLmtleSA6IGl0ZW0uaXRlbS5rZXkpO1xuXHRcdFx0XHRhcmVhVG9NZXRhVXBkYXRlc01hcFtkcml2ZXJBcmVhXSA/Pz0gW107XG5cdFx0XHRcdGFyZWFUb01ldGFVcGRhdGVzTWFwW2RyaXZlckFyZWFdLnB1c2goe1xuXHRcdFx0XHRcdGtleTogZHJpdmVyS2V5LFxuXHRcdFx0XHRcdHByb3BlcnRpZXM6IGl0ZW0ubWV0YVxuXHRcdFx0XHR9KTtcblx0XHRcdH0pO1xuXHRcdFx0YXdhaXQgUHJvbWlzZS5hbGwoT2JqZWN0LmVudHJpZXMoYXJlYVRvTWV0YVVwZGF0ZXNNYXApLm1hcChhc3luYyAoW3N0b3JhZ2VBcmVhLCB1cGRhdGVzXSkgPT4ge1xuXHRcdFx0XHRjb25zdCBkcml2ZXIgPSBnZXREcml2ZXIoc3RvcmFnZUFyZWEpO1xuXHRcdFx0XHRjb25zdCBtZXRhS2V5cyA9IHVwZGF0ZXMubWFwKCh7IGtleSB9KSA9PiBnZXRNZXRhS2V5KGtleSkpO1xuXHRcdFx0XHRjb25zdCBleGlzdGluZ01ldGFzID0gYXdhaXQgZHJpdmVyLmdldEl0ZW1zKG1ldGFLZXlzKTtcblx0XHRcdFx0Y29uc3QgZXhpc3RpbmdNZXRhTWFwID0gT2JqZWN0LmZyb21FbnRyaWVzKGV4aXN0aW5nTWV0YXMubWFwKCh7IGtleSwgdmFsdWUgfSkgPT4gW2tleSwgZ2V0TWV0YVZhbHVlKHZhbHVlKV0pKTtcblx0XHRcdFx0Y29uc3QgbWV0YVVwZGF0ZXMgPSB1cGRhdGVzLm1hcCgoeyBrZXksIHByb3BlcnRpZXMgfSkgPT4ge1xuXHRcdFx0XHRcdGNvbnN0IG1ldGFLZXkgPSBnZXRNZXRhS2V5KGtleSk7XG5cdFx0XHRcdFx0cmV0dXJuIHtcblx0XHRcdFx0XHRcdGtleTogbWV0YUtleSxcblx0XHRcdFx0XHRcdHZhbHVlOiBtZXJnZU1ldGEoZXhpc3RpbmdNZXRhTWFwW21ldGFLZXldID8/IHt9LCBwcm9wZXJ0aWVzKVxuXHRcdFx0XHRcdH07XG5cdFx0XHRcdH0pO1xuXHRcdFx0XHRhd2FpdCBkcml2ZXIuc2V0SXRlbXMobWV0YVVwZGF0ZXMpO1xuXHRcdFx0fSkpO1xuXHRcdH0sXG5cdFx0cmVtb3ZlSXRlbTogYXN5bmMgKGtleSwgb3B0cykgPT4ge1xuXHRcdFx0Y29uc3QgeyBkcml2ZXIsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShrZXkpO1xuXHRcdFx0YXdhaXQgcmVtb3ZlSXRlbShkcml2ZXIsIGRyaXZlcktleSwgb3B0cyk7XG5cdFx0fSxcblx0XHRyZW1vdmVJdGVtczogYXN5bmMgKGtleXMpID0+IHtcblx0XHRcdGNvbnN0IGFyZWFUb0tleXNNYXAgPSB7fTtcblx0XHRcdGtleXMuZm9yRWFjaCgoa2V5KSA9PiB7XG5cdFx0XHRcdGxldCBrZXlTdHI7XG5cdFx0XHRcdGxldCBvcHRzO1xuXHRcdFx0XHRpZiAodHlwZW9mIGtleSA9PT0gXCJzdHJpbmdcIikga2V5U3RyID0ga2V5O1xuXHRcdFx0XHRlbHNlIGlmIChcImdldFZhbHVlXCIgaW4ga2V5KSBrZXlTdHIgPSBrZXkua2V5O1xuXHRcdFx0XHRlbHNlIGlmIChcIml0ZW1cIiBpbiBrZXkpIHtcblx0XHRcdFx0XHRrZXlTdHIgPSBrZXkuaXRlbS5rZXk7XG5cdFx0XHRcdFx0b3B0cyA9IGtleS5vcHRpb25zO1xuXHRcdFx0XHR9IGVsc2Uge1xuXHRcdFx0XHRcdGtleVN0ciA9IGtleS5rZXk7XG5cdFx0XHRcdFx0b3B0cyA9IGtleS5vcHRpb25zO1xuXHRcdFx0XHR9XG5cdFx0XHRcdGNvbnN0IHsgZHJpdmVyQXJlYSwgZHJpdmVyS2V5IH0gPSByZXNvbHZlS2V5KGtleVN0cik7XG5cdFx0XHRcdGFyZWFUb0tleXNNYXBbZHJpdmVyQXJlYV0gPz89IFtdO1xuXHRcdFx0XHRhcmVhVG9LZXlzTWFwW2RyaXZlckFyZWFdLnB1c2goZHJpdmVyS2V5KTtcblx0XHRcdFx0aWYgKG9wdHM/LnJlbW92ZU1ldGEpIGFyZWFUb0tleXNNYXBbZHJpdmVyQXJlYV0ucHVzaChnZXRNZXRhS2V5KGRyaXZlcktleSkpO1xuXHRcdFx0fSk7XG5cdFx0XHRhd2FpdCBQcm9taXNlLmFsbChPYmplY3QuZW50cmllcyhhcmVhVG9LZXlzTWFwKS5tYXAoYXN5bmMgKFtkcml2ZXJBcmVhLCBrZXlzXSkgPT4ge1xuXHRcdFx0XHRhd2FpdCBnZXREcml2ZXIoZHJpdmVyQXJlYSkucmVtb3ZlSXRlbXMoa2V5cyk7XG5cdFx0XHR9KSk7XG5cdFx0fSxcblx0XHRjbGVhcjogYXN5bmMgKGJhc2UpID0+IHtcblx0XHRcdGF3YWl0IGdldERyaXZlcihiYXNlKS5jbGVhcigpO1xuXHRcdH0sXG5cdFx0cmVtb3ZlTWV0YTogYXN5bmMgKGtleSwgcHJvcGVydGllcykgPT4ge1xuXHRcdFx0Y29uc3QgeyBkcml2ZXIsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShrZXkpO1xuXHRcdFx0YXdhaXQgcmVtb3ZlTWV0YShkcml2ZXIsIGRyaXZlcktleSwgcHJvcGVydGllcyk7XG5cdFx0fSxcblx0XHRzbmFwc2hvdDogYXN5bmMgKGJhc2UsIG9wdHMpID0+IHtcblx0XHRcdGNvbnN0IGRhdGEgPSBhd2FpdCBnZXREcml2ZXIoYmFzZSkuc25hcHNob3QoKTtcblx0XHRcdG9wdHM/LmV4Y2x1ZGVLZXlzPy5mb3JFYWNoKChrZXkpID0+IHtcblx0XHRcdFx0ZGVsZXRlIGRhdGFba2V5XTtcblx0XHRcdFx0ZGVsZXRlIGRhdGFbZ2V0TWV0YUtleShrZXkpXTtcblx0XHRcdH0pO1xuXHRcdFx0cmV0dXJuIGRhdGE7XG5cdFx0fSxcblx0XHRyZXN0b3JlU25hcHNob3Q6IGFzeW5jIChiYXNlLCBkYXRhKSA9PiB7XG5cdFx0XHRhd2FpdCBnZXREcml2ZXIoYmFzZSkucmVzdG9yZVNuYXBzaG90KGRhdGEpO1xuXHRcdH0sXG5cdFx0d2F0Y2g6IChrZXksIGNiKSA9PiB7XG5cdFx0XHRjb25zdCB7IGRyaXZlciwgZHJpdmVyS2V5IH0gPSByZXNvbHZlS2V5KGtleSk7XG5cdFx0XHRyZXR1cm4gd2F0Y2goZHJpdmVyLCBkcml2ZXJLZXksIGNiKTtcblx0XHR9LFxuXHRcdHVud2F0Y2goKSB7XG5cdFx0XHRPYmplY3QudmFsdWVzKGRyaXZlcnMpLmZvckVhY2goKGRyaXZlcikgPT4ge1xuXHRcdFx0XHRkcml2ZXIudW53YXRjaCgpO1xuXHRcdFx0fSk7XG5cdFx0fSxcblx0XHRkZWZpbmVJdGVtOiAoa2V5LCBvcHRzKSA9PiB7XG5cdFx0XHRjb25zdCB7IGRyaXZlciwgZHJpdmVyS2V5IH0gPSByZXNvbHZlS2V5KGtleSk7XG5cdFx0XHRjb25zdCB7IHZlcnNpb246IHRhcmdldFZlcnNpb24gPSAxLCBtaWdyYXRpb25zID0ge30sIG9uTWlncmF0aW9uQ29tcGxldGUsIGRlYnVnID0gZmFsc2UgfSA9IG9wdHMgPz8ge307XG5cdFx0XHRpZiAodGFyZ2V0VmVyc2lvbiA8IDEpIHRocm93IEVycm9yKFwiU3RvcmFnZSBpdGVtIHZlcnNpb24gY2Fubm90IGJlIGxlc3MgdGhhbiAxLiBJbml0aWFsIHZlcnNpb25zIHNob3VsZCBiZSBzZXQgdG8gMSwgbm90IDAuXCIpO1xuXHRcdFx0bGV0IG5lZWRzVmVyc2lvblNldCA9IGZhbHNlO1xuXHRcdFx0Y29uc3QgbWlncmF0ZSA9IGFzeW5jICgpID0+IHtcblx0XHRcdFx0Y29uc3QgZHJpdmVyTWV0YUtleSA9IGdldE1ldGFLZXkoZHJpdmVyS2V5KTtcblx0XHRcdFx0Y29uc3QgW3sgdmFsdWUgfSwgeyB2YWx1ZTogbWV0YSB9XSA9IGF3YWl0IGRyaXZlci5nZXRJdGVtcyhbZHJpdmVyS2V5LCBkcml2ZXJNZXRhS2V5XSk7XG5cdFx0XHRcdG5lZWRzVmVyc2lvblNldCA9IHZhbHVlID09IG51bGwgJiYgbWV0YT8udiA9PSBudWxsICYmICEhdGFyZ2V0VmVyc2lvbjtcblx0XHRcdFx0aWYgKHZhbHVlID09IG51bGwpIHJldHVybjtcblx0XHRcdFx0Y29uc3QgY3VycmVudFZlcnNpb24gPSBtZXRhPy52ID8/IDE7XG5cdFx0XHRcdGlmIChjdXJyZW50VmVyc2lvbiA+IHRhcmdldFZlcnNpb24pIHRocm93IEVycm9yKGBWZXJzaW9uIGRvd25ncmFkZSBkZXRlY3RlZCAodiR7Y3VycmVudFZlcnNpb259IC0+IHYke3RhcmdldFZlcnNpb259KSBmb3IgXCIke2tleX1cImApO1xuXHRcdFx0XHRpZiAoY3VycmVudFZlcnNpb24gPT09IHRhcmdldFZlcnNpb24pIHJldHVybjtcblx0XHRcdFx0aWYgKGRlYnVnKSBjb25zb2xlLmRlYnVnKGBbQHd4dC1kZXYvc3RvcmFnZV0gUnVubmluZyBzdG9yYWdlIG1pZ3JhdGlvbiBmb3IgJHtrZXl9OiB2JHtjdXJyZW50VmVyc2lvbn0gLT4gdiR7dGFyZ2V0VmVyc2lvbn1gKTtcblx0XHRcdFx0Y29uc3QgbWlncmF0aW9uc1RvUnVuID0gQXJyYXkuZnJvbSh7IGxlbmd0aDogdGFyZ2V0VmVyc2lvbiAtIGN1cnJlbnRWZXJzaW9uIH0sIChfLCBpKSA9PiBjdXJyZW50VmVyc2lvbiArIGkgKyAxKTtcblx0XHRcdFx0bGV0IG1pZ3JhdGVkVmFsdWUgPSB2YWx1ZTtcblx0XHRcdFx0Zm9yIChjb25zdCBtaWdyYXRlVG9WZXJzaW9uIG9mIG1pZ3JhdGlvbnNUb1J1bikgdHJ5IHtcblx0XHRcdFx0XHRtaWdyYXRlZFZhbHVlID0gYXdhaXQgbWlncmF0aW9ucz8uW21pZ3JhdGVUb1ZlcnNpb25dPy4obWlncmF0ZWRWYWx1ZSkgPz8gbWlncmF0ZWRWYWx1ZTtcblx0XHRcdFx0XHRpZiAoZGVidWcpIGNvbnNvbGUuZGVidWcoYFtAd3h0LWRldi9zdG9yYWdlXSBTdG9yYWdlIG1pZ3JhdGlvbiBwcm9jZXNzZWQgZm9yIHZlcnNpb246IHYke21pZ3JhdGVUb1ZlcnNpb259YCk7XG5cdFx0XHRcdH0gY2F0Y2ggKGVycikge1xuXHRcdFx0XHRcdHRocm93IG5ldyBNaWdyYXRpb25FcnJvcihrZXksIG1pZ3JhdGVUb1ZlcnNpb24sIHsgY2F1c2U6IGVyciB9KTtcblx0XHRcdFx0fVxuXHRcdFx0XHRhd2FpdCBkcml2ZXIuc2V0SXRlbXMoW3tcblx0XHRcdFx0XHRrZXk6IGRyaXZlcktleSxcblx0XHRcdFx0XHR2YWx1ZTogbWlncmF0ZWRWYWx1ZVxuXHRcdFx0XHR9LCB7XG5cdFx0XHRcdFx0a2V5OiBkcml2ZXJNZXRhS2V5LFxuXHRcdFx0XHRcdHZhbHVlOiB7XG5cdFx0XHRcdFx0XHQuLi5tZXRhLFxuXHRcdFx0XHRcdFx0djogdGFyZ2V0VmVyc2lvblxuXHRcdFx0XHRcdH1cblx0XHRcdFx0fV0pO1xuXHRcdFx0XHRpZiAoZGVidWcpIGNvbnNvbGUuZGVidWcoYFtAd3h0LWRldi9zdG9yYWdlXSBTdG9yYWdlIG1pZ3JhdGlvbiBjb21wbGV0ZWQgZm9yICR7a2V5fSB2JHt0YXJnZXRWZXJzaW9ufWAsIHsgbWlncmF0ZWRWYWx1ZSB9KTtcblx0XHRcdFx0b25NaWdyYXRpb25Db21wbGV0ZT8uKG1pZ3JhdGVkVmFsdWUsIHRhcmdldFZlcnNpb24pO1xuXHRcdFx0fTtcblx0XHRcdGNvbnN0IG1pZ3JhdGlvbnNEb25lID0gb3B0cz8ubWlncmF0aW9ucyA9PSBudWxsID8gUHJvbWlzZS5yZXNvbHZlKCkgOiBtaWdyYXRlKCkuY2F0Y2goKGVycikgPT4ge1xuXHRcdFx0XHRjb25zb2xlLmVycm9yKGBbQHd4dC1kZXYvc3RvcmFnZV0gTWlncmF0aW9uIGZhaWxlZCBmb3IgJHtrZXl9YCwgZXJyKTtcblx0XHRcdH0pO1xuXHRcdFx0Y29uc3QgaW5pdE11dGV4ID0gbmV3IE11dGV4KCk7XG5cdFx0XHRjb25zdCBnZXRGYWxsYmFjayA9ICgpID0+IG9wdHM/LmZhbGxiYWNrID8/IG9wdHM/LmRlZmF1bHRWYWx1ZSA/PyBudWxsO1xuXHRcdFx0Y29uc3QgZ2V0T3JJbml0VmFsdWUgPSAoKSA9PiBpbml0TXV0ZXgucnVuRXhjbHVzaXZlKGFzeW5jICgpID0+IHtcblx0XHRcdFx0Y29uc3QgdmFsdWUgPSBhd2FpdCBkcml2ZXIuZ2V0SXRlbShkcml2ZXJLZXkpO1xuXHRcdFx0XHRpZiAodmFsdWUgIT0gbnVsbCB8fCBvcHRzPy5pbml0ID09IG51bGwpIHJldHVybiB2YWx1ZTtcblx0XHRcdFx0Y29uc3QgbmV3VmFsdWUgPSBhd2FpdCBvcHRzLmluaXQoKTtcblx0XHRcdFx0YXdhaXQgZHJpdmVyLnNldEl0ZW0oZHJpdmVyS2V5LCBuZXdWYWx1ZSk7XG5cdFx0XHRcdGlmICh2YWx1ZSA9PSBudWxsICYmIHRhcmdldFZlcnNpb24gPiAxKSBhd2FpdCBzZXRNZXRhKGRyaXZlciwgZHJpdmVyS2V5LCB7IHY6IHRhcmdldFZlcnNpb24gfSk7XG5cdFx0XHRcdHJldHVybiBuZXdWYWx1ZTtcblx0XHRcdH0pO1xuXHRcdFx0bWlncmF0aW9uc0RvbmUudGhlbihnZXRPckluaXRWYWx1ZSk7XG5cdFx0XHRyZXR1cm4ge1xuXHRcdFx0XHRrZXksXG5cdFx0XHRcdGdldCBkZWZhdWx0VmFsdWUoKSB7XG5cdFx0XHRcdFx0cmV0dXJuIGdldEZhbGxiYWNrKCk7XG5cdFx0XHRcdH0sXG5cdFx0XHRcdGdldCBmYWxsYmFjaygpIHtcblx0XHRcdFx0XHRyZXR1cm4gZ2V0RmFsbGJhY2soKTtcblx0XHRcdFx0fSxcblx0XHRcdFx0Z2V0VmFsdWU6IGFzeW5jICgpID0+IHtcblx0XHRcdFx0XHRhd2FpdCBtaWdyYXRpb25zRG9uZTtcblx0XHRcdFx0XHRpZiAob3B0cz8uaW5pdCkgcmV0dXJuIGF3YWl0IGdldE9ySW5pdFZhbHVlKCk7XG5cdFx0XHRcdFx0ZWxzZSByZXR1cm4gYXdhaXQgZ2V0SXRlbShkcml2ZXIsIGRyaXZlcktleSwgb3B0cyk7XG5cdFx0XHRcdH0sXG5cdFx0XHRcdGdldE1ldGE6IGFzeW5jICgpID0+IHtcblx0XHRcdFx0XHRhd2FpdCBtaWdyYXRpb25zRG9uZTtcblx0XHRcdFx0XHRyZXR1cm4gYXdhaXQgZ2V0TWV0YShkcml2ZXIsIGRyaXZlcktleSk7XG5cdFx0XHRcdH0sXG5cdFx0XHRcdHNldFZhbHVlOiBhc3luYyAodmFsdWUpID0+IHtcblx0XHRcdFx0XHRhd2FpdCBtaWdyYXRpb25zRG9uZTtcblx0XHRcdFx0XHRpZiAobmVlZHNWZXJzaW9uU2V0KSB7XG5cdFx0XHRcdFx0XHRuZWVkc1ZlcnNpb25TZXQgPSBmYWxzZTtcblx0XHRcdFx0XHRcdGF3YWl0IFByb21pc2UuYWxsKFtzZXRJdGVtKGRyaXZlciwgZHJpdmVyS2V5LCB2YWx1ZSksIHNldE1ldGEoZHJpdmVyLCBkcml2ZXJLZXksIHsgdjogdGFyZ2V0VmVyc2lvbiB9KV0pO1xuXHRcdFx0XHRcdH0gZWxzZSBhd2FpdCBzZXRJdGVtKGRyaXZlciwgZHJpdmVyS2V5LCB2YWx1ZSk7XG5cdFx0XHRcdH0sXG5cdFx0XHRcdHNldE1ldGE6IGFzeW5jIChwcm9wZXJ0aWVzKSA9PiB7XG5cdFx0XHRcdFx0YXdhaXQgbWlncmF0aW9uc0RvbmU7XG5cdFx0XHRcdFx0cmV0dXJuIGF3YWl0IHNldE1ldGEoZHJpdmVyLCBkcml2ZXJLZXksIHByb3BlcnRpZXMpO1xuXHRcdFx0XHR9LFxuXHRcdFx0XHRyZW1vdmVWYWx1ZTogYXN5bmMgKG9wdHMpID0+IHtcblx0XHRcdFx0XHRhd2FpdCBtaWdyYXRpb25zRG9uZTtcblx0XHRcdFx0XHRyZXR1cm4gYXdhaXQgcmVtb3ZlSXRlbShkcml2ZXIsIGRyaXZlcktleSwgb3B0cyk7XG5cdFx0XHRcdH0sXG5cdFx0XHRcdHJlbW92ZU1ldGE6IGFzeW5jIChwcm9wZXJ0aWVzKSA9PiB7XG5cdFx0XHRcdFx0YXdhaXQgbWlncmF0aW9uc0RvbmU7XG5cdFx0XHRcdFx0cmV0dXJuIGF3YWl0IHJlbW92ZU1ldGEoZHJpdmVyLCBkcml2ZXJLZXksIHByb3BlcnRpZXMpO1xuXHRcdFx0XHR9LFxuXHRcdFx0XHR3YXRjaDogKGNiKSA9PiB3YXRjaChkcml2ZXIsIGRyaXZlcktleSwgKG5ld1ZhbHVlLCBvbGRWYWx1ZSkgPT4gY2IobmV3VmFsdWUgPz8gZ2V0RmFsbGJhY2soKSwgb2xkVmFsdWUgPz8gZ2V0RmFsbGJhY2soKSkpLFxuXHRcdFx0XHRtaWdyYXRlXG5cdFx0XHR9O1xuXHRcdH1cblx0fTtcbn1cbmZ1bmN0aW9uIGNyZWF0ZURyaXZlcihzdG9yYWdlQXJlYSkge1xuXHRjb25zdCBnZXRTdG9yYWdlQXJlYSA9ICgpID0+IHtcblx0XHRpZiAoYnJvd3Nlci5ydW50aW1lID09IG51bGwpIHRocm93IEVycm9yKGAnd3h0L3N0b3JhZ2UnIG11c3QgYmUgbG9hZGVkIGluIGEgd2ViIGV4dGVuc2lvbiBlbnZpcm9ubWVudFxuXG4gLSBJZiB0aHJvd24gZHVyaW5nIGEgYnVpbGQsIHNlZSBodHRwczovL2dpdGh1Yi5jb20vd3h0LWRldi93eHQvaXNzdWVzLzM3MVxuIC0gSWYgdGhyb3duIGR1cmluZyB0ZXN0cywgbW9jayAnd3h0L2Jyb3dzZXInIGNvcnJlY3RseS4gU2VlIGh0dHBzOi8vd3h0LmRldi9ndWlkZS9nby1mdXJ0aGVyL3Rlc3RpbmcuaHRtbFxuYCk7XG5cdFx0aWYgKGJyb3dzZXIuc3RvcmFnZSA9PSBudWxsKSB0aHJvdyBFcnJvcihcIllvdSBtdXN0IGFkZCB0aGUgJ3N0b3JhZ2UnIHBlcm1pc3Npb24gdG8geW91ciBtYW5pZmVzdCB0byB1c2UgJ3d4dC9zdG9yYWdlJ1wiKTtcblx0XHRjb25zdCBhcmVhID0gYnJvd3Nlci5zdG9yYWdlW3N0b3JhZ2VBcmVhXTtcblx0XHRpZiAoYXJlYSA9PSBudWxsKSB0aHJvdyBFcnJvcihgXCJicm93c2VyLnN0b3JhZ2UuJHtzdG9yYWdlQXJlYX1cIiBpcyB1bmRlZmluZWRgKTtcblx0XHRyZXR1cm4gYXJlYTtcblx0fTtcblx0Y29uc3Qgd2F0Y2hMaXN0ZW5lcnMgPSAvKiBAX19QVVJFX18gKi8gbmV3IFNldCgpO1xuXHRyZXR1cm4ge1xuXHRcdGdldEl0ZW06IGFzeW5jIChrZXkpID0+IHtcblx0XHRcdHJldHVybiAoYXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5nZXQoa2V5KSlba2V5XTtcblx0XHR9LFxuXHRcdGdldEl0ZW1zOiBhc3luYyAoa2V5cykgPT4ge1xuXHRcdFx0Y29uc3QgcmVzdWx0ID0gYXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5nZXQoa2V5cyk7XG5cdFx0XHRyZXR1cm4ga2V5cy5tYXAoKGtleSkgPT4gKHtcblx0XHRcdFx0a2V5LFxuXHRcdFx0XHR2YWx1ZTogcmVzdWx0W2tleV0gPz8gbnVsbFxuXHRcdFx0fSkpO1xuXHRcdH0sXG5cdFx0c2V0SXRlbTogYXN5bmMgKGtleSwgdmFsdWUpID0+IHtcblx0XHRcdGlmICh2YWx1ZSA9PSBudWxsKSBhd2FpdCBnZXRTdG9yYWdlQXJlYSgpLnJlbW92ZShrZXkpO1xuXHRcdFx0ZWxzZSBhd2FpdCBnZXRTdG9yYWdlQXJlYSgpLnNldCh7IFtrZXldOiB2YWx1ZSB9KTtcblx0XHR9LFxuXHRcdHNldEl0ZW1zOiBhc3luYyAodmFsdWVzKSA9PiB7XG5cdFx0XHRjb25zdCBtYXAgPSB2YWx1ZXMucmVkdWNlKChtYXAsIHsga2V5LCB2YWx1ZSB9KSA9PiB7XG5cdFx0XHRcdG1hcFtrZXldID0gdmFsdWU7XG5cdFx0XHRcdHJldHVybiBtYXA7XG5cdFx0XHR9LCB7fSk7XG5cdFx0XHRhd2FpdCBnZXRTdG9yYWdlQXJlYSgpLnNldChtYXApO1xuXHRcdH0sXG5cdFx0cmVtb3ZlSXRlbTogYXN5bmMgKGtleSkgPT4ge1xuXHRcdFx0YXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5yZW1vdmUoa2V5KTtcblx0XHR9LFxuXHRcdHJlbW92ZUl0ZW1zOiBhc3luYyAoa2V5cykgPT4ge1xuXHRcdFx0YXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5yZW1vdmUoa2V5cyk7XG5cdFx0fSxcblx0XHRjbGVhcjogYXN5bmMgKCkgPT4ge1xuXHRcdFx0YXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5jbGVhcigpO1xuXHRcdH0sXG5cdFx0c25hcHNob3Q6IGFzeW5jICgpID0+IHtcblx0XHRcdHJldHVybiBhd2FpdCBnZXRTdG9yYWdlQXJlYSgpLmdldCgpO1xuXHRcdH0sXG5cdFx0cmVzdG9yZVNuYXBzaG90OiBhc3luYyAoZGF0YSkgPT4ge1xuXHRcdFx0YXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5zZXQoZGF0YSk7XG5cdFx0fSxcblx0XHR3YXRjaChrZXksIGNiKSB7XG5cdFx0XHRjb25zdCBsaXN0ZW5lciA9IChjaGFuZ2VzKSA9PiB7XG5cdFx0XHRcdGNvbnN0IGNoYW5nZSA9IGNoYW5nZXNba2V5XTtcblx0XHRcdFx0aWYgKGNoYW5nZSA9PSBudWxsIHx8IGRlcXVhbChjaGFuZ2UubmV3VmFsdWUsIGNoYW5nZS5vbGRWYWx1ZSkpIHJldHVybjtcblx0XHRcdFx0Y2IoY2hhbmdlLm5ld1ZhbHVlID8/IG51bGwsIGNoYW5nZS5vbGRWYWx1ZSA/PyBudWxsKTtcblx0XHRcdH07XG5cdFx0XHRnZXRTdG9yYWdlQXJlYSgpLm9uQ2hhbmdlZC5hZGRMaXN0ZW5lcihsaXN0ZW5lcik7XG5cdFx0XHR3YXRjaExpc3RlbmVycy5hZGQobGlzdGVuZXIpO1xuXHRcdFx0cmV0dXJuICgpID0+IHtcblx0XHRcdFx0Z2V0U3RvcmFnZUFyZWEoKS5vbkNoYW5nZWQucmVtb3ZlTGlzdGVuZXIobGlzdGVuZXIpO1xuXHRcdFx0XHR3YXRjaExpc3RlbmVycy5kZWxldGUobGlzdGVuZXIpO1xuXHRcdFx0fTtcblx0XHR9LFxuXHRcdHVud2F0Y2goKSB7XG5cdFx0XHR3YXRjaExpc3RlbmVycy5mb3JFYWNoKChsaXN0ZW5lcikgPT4ge1xuXHRcdFx0XHRnZXRTdG9yYWdlQXJlYSgpLm9uQ2hhbmdlZC5yZW1vdmVMaXN0ZW5lcihsaXN0ZW5lcik7XG5cdFx0XHR9KTtcblx0XHRcdHdhdGNoTGlzdGVuZXJzLmNsZWFyKCk7XG5cdFx0fVxuXHR9O1xufVxudmFyIE1pZ3JhdGlvbkVycm9yID0gY2xhc3MgZXh0ZW5kcyBFcnJvciB7XG5cdGNvbnN0cnVjdG9yKGtleSwgdmVyc2lvbiwgb3B0aW9ucykge1xuXHRcdHN1cGVyKGB2JHt2ZXJzaW9ufSBtaWdyYXRpb24gZmFpbGVkIGZvciBcIiR7a2V5fVwiYCwgb3B0aW9ucyk7XG5cdFx0dGhpcy5rZXkgPSBrZXk7XG5cdFx0dGhpcy52ZXJzaW9uID0gdmVyc2lvbjtcblx0fVxufTtcblxuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBNaWdyYXRpb25FcnJvciwgc3RvcmFnZSB9OyIsImltcG9ydCB0eXBlIHsgUGxhdGZvcm1JZCwgVHJlZU5vZGUgfSBmcm9tIFwiLi90eXBlc1wiO1xuXG5leHBvcnQgaW50ZXJmYWNlIENvbnZlcnNhdGlvblJlY29yZCB7XG4gIHBsYXRmb3JtOiBQbGF0Zm9ybUlkO1xuICBjb252ZXJzYXRpb25JZDogc3RyaW5nO1xuICB1cmw6IHN0cmluZztcbiAgY3JlYXRlZEF0OiBudW1iZXI7XG4gIHVwZGF0ZWRBdDogbnVtYmVyO1xufVxuXG4vKiog5paw5aKe5oiW5pu05paw5Lya6K+d5YWD5pWw5o2u77yM5L+d55WZ6aaW5qyh5Yib5bu65pe26Ze05bm25Yi35paw5pu05paw5pe26Ze044CCICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gdXBzZXJ0Q29udmVyc2F0aW9uKHJlY29yZDogQ29udmVyc2F0aW9uUmVjb3JkKSB7XG4gIGNvbnN0IGV4aXN0aW5nID0gYXdhaXQgZ2V0Q29udmVyc2F0aW9uKHJlY29yZC5wbGF0Zm9ybSwgcmVjb3JkLmNvbnZlcnNhdGlvbklkKTtcblxuICBhd2FpdCBzdG9yYWdlLnNldEl0ZW0oZ2V0Q29udmVyc2F0aW9uS2V5KHJlY29yZC5wbGF0Zm9ybSwgcmVjb3JkLmNvbnZlcnNhdGlvbklkKSwge1xuICAgIC4uLnJlY29yZCxcbiAgICBjcmVhdGVkQXQ6IGV4aXN0aW5nPy5jcmVhdGVkQXQgPz8gcmVjb3JkLmNyZWF0ZWRBdCxcbiAgICB1cGRhdGVkQXQ6IHJlY29yZC51cGRhdGVkQXRcbiAgfSk7XG59XG5cbi8qKiDku47mnKzlnLDmianlsZXlrZjlgqjor7vlj5bmjIflrprlubPlj7DkvJror53nmoTlhYPmlbDmja7jgIIgKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBnZXRDb252ZXJzYXRpb24oXG4gIHBsYXRmb3JtOiBQbGF0Zm9ybUlkLFxuICBjb252ZXJzYXRpb25JZDogc3RyaW5nXG4pIHtcbiAgcmV0dXJuIHN0b3JhZ2UuZ2V0SXRlbTxDb252ZXJzYXRpb25SZWNvcmQ+KFxuICAgIGdldENvbnZlcnNhdGlvbktleShwbGF0Zm9ybSwgY29udmVyc2F0aW9uSWQpXG4gICk7XG59XG5cbi8qKiDor7vlj5bmjIflrprkvJror53kuIvlt7Lnu4/mjZXojrfliLDnmoTnm67lvZXoioLngrnliJfooajjgIIgKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBnZXRDb252ZXJzYXRpb25Ob2RlcyhcbiAgcGxhdGZvcm06IFBsYXRmb3JtSWQsXG4gIGNvbnZlcnNhdGlvbklkOiBzdHJpbmdcbikge1xuICByZXR1cm4gKFxuICAgIChhd2FpdCBzdG9yYWdlLmdldEl0ZW08VHJlZU5vZGVbXT4oZ2V0Tm9kZXNLZXkocGxhdGZvcm0sIGNvbnZlcnNhdGlvbklkKSkpID8/XG4gICAgW11cbiAgKTtcbn1cblxuLyoqIOaMieiKgueCuSBpZCDmiJblubPlj7Dmtojmga8gaWQg5ZCI5bm25YaZ5YWl55uu5b2V6IqC54K577yM5bm25L+d5oyB6IqC54K56aG65bqP56iz5a6a44CCICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gdXBzZXJ0Q29udmVyc2F0aW9uTm9kZShub2RlOiBUcmVlTm9kZSkge1xuICBjb25zdCBub2RlcyA9IGF3YWl0IGdldENvbnZlcnNhdGlvbk5vZGVzKG5vZGUucGxhdGZvcm0sIG5vZGUuY29udmVyc2F0aW9uSWQpO1xuICBjb25zdCBleGlzdGluZ0luZGV4ID0gbm9kZXMuZmluZEluZGV4KChjYW5kaWRhdGUpID0+IHtcbiAgICBpZiAoY2FuZGlkYXRlLmlkID09PSBub2RlLmlkKSB7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9XG5cbiAgICByZXR1cm4gQm9vbGVhbihcbiAgICAgIG5vZGUuc291cmNlTWVzc2FnZUlkICYmXG4gICAgICAgIGNhbmRpZGF0ZS5zb3VyY2VNZXNzYWdlSWQgJiZcbiAgICAgICAgbm9kZS5zb3VyY2VNZXNzYWdlSWQgPT09IGNhbmRpZGF0ZS5zb3VyY2VNZXNzYWdlSWRcbiAgICApO1xuICB9KTtcblxuICBjb25zdCBuZXh0Tm9kZXMgPVxuICAgIGV4aXN0aW5nSW5kZXggPj0gMFxuICAgICAgPyBub2Rlcy5tYXAoKGNhbmRpZGF0ZSwgaW5kZXgpID0+XG4gICAgICAgICAgaW5kZXggPT09IGV4aXN0aW5nSW5kZXhcbiAgICAgICAgICAgID8geyAuLi5jYW5kaWRhdGUsIC4uLm5vZGUsIGNyZWF0ZWRBdDogY2FuZGlkYXRlLmNyZWF0ZWRBdCB9XG4gICAgICAgICAgICA6IGNhbmRpZGF0ZVxuICAgICAgICApXG4gICAgICA6IFsuLi5ub2Rlcywgbm9kZV07XG5cbiAgbmV4dE5vZGVzLnNvcnQoKGxlZnQsIHJpZ2h0KSA9PiB7XG4gICAgaWYgKGxlZnQub3JkZXIgIT09IHJpZ2h0Lm9yZGVyKSB7XG4gICAgICByZXR1cm4gbGVmdC5vcmRlciAtIHJpZ2h0Lm9yZGVyO1xuICAgIH1cblxuICAgIHJldHVybiBsZWZ0LmNyZWF0ZWRBdCAtIHJpZ2h0LmNyZWF0ZWRBdDtcbiAgfSk7XG5cbiAgYXdhaXQgc3RvcmFnZS5zZXRJdGVtKGdldE5vZGVzS2V5KG5vZGUucGxhdGZvcm0sIG5vZGUuY29udmVyc2F0aW9uSWQpLCBuZXh0Tm9kZXMpO1xuICByZXR1cm4gbmV4dE5vZGVzO1xufVxuXG4vKiog55Sf5oiQ5Lya6K+d5YWD5pWw5o2u5Zyo5pys5Zyw5a2Y5YKo5Lit55qE6ZSu5ZCN44CCICovXG5mdW5jdGlvbiBnZXRDb252ZXJzYXRpb25LZXkoXG4gIHBsYXRmb3JtOiBQbGF0Zm9ybUlkLFxuICBjb252ZXJzYXRpb25JZDogc3RyaW5nXG4pOiBgbG9jYWw6JHtzdHJpbmd9YCB7XG4gIHJldHVybiBgbG9jYWw6Y29udmVyc2F0aW9uOiR7cGxhdGZvcm19OiR7Y29udmVyc2F0aW9uSWR9YDtcbn1cblxuLyoqIOeUn+aIkOS8muivneebruW9leiKgueCueWIl+ihqOWcqOacrOWcsOWtmOWCqOS4reeahOmUruWQjeOAgiAqL1xuZnVuY3Rpb24gZ2V0Tm9kZXNLZXkoXG4gIHBsYXRmb3JtOiBQbGF0Zm9ybUlkLFxuICBjb252ZXJzYXRpb25JZDogc3RyaW5nXG4pOiBgbG9jYWw6JHtzdHJpbmd9YCB7XG4gIHJldHVybiBgbG9jYWw6bm9kZXM6JHtwbGF0Zm9ybX06JHtjb252ZXJzYXRpb25JZH1gO1xufVxuIiwiaW1wb3J0IHtcbiAgZXh0cmFjdERvdWJhb1VzZXJNZXNzYWdlVGV4dCxcbiAgZmluZFByZXZpb3VzRG91YmFvVXNlck1lc3NhZ2UsXG4gIGdldERvdWJhb0NvbnZlcnNhdGlvbklkLFxuICBnZXREb3ViYW9NZXNzYWdlRWxlbWVudHMsXG4gIGdldERvdWJhb1VzZXJNZXNzYWdlRWxlbWVudHMsXG4gIGlzRG91YmFvVXNlck1lc3NhZ2VFbGVtZW50LFxuICBpc0RvdWJhb1BhZ2Vcbn0gZnJvbSBcIi4vZG91YmFvXCI7XG5pbXBvcnQge1xuICBnZXRDb252ZXJzYXRpb25Ob2RlcyxcbiAgdXBzZXJ0Q29udmVyc2F0aW9uLFxuICB1cHNlcnRDb252ZXJzYXRpb25Ob2RlXG59IGZyb20gXCIuLi9jb3JlL2NhdGFsb2d1ZS1zdG9yYWdlXCI7XG5pbXBvcnQgeyBoYXNoVGV4dCB9IGZyb20gXCIuLi9jb3JlL3RleHRcIjtcbmltcG9ydCB0eXBlIHsgUmVsYXRpb25Tb3VyY2UsIFRyZWVOb2RlIH0gZnJvbSBcIi4uL2NvcmUvdHlwZXNcIjtcblxuY29uc3QgUExBVEZPUk0gPSBcImRvdWJhb1wiO1xuY29uc3QgRk9MTE9XX1VQX1RUTF9NUyA9IDUgKiA2MCAqIDEwMDA7XG5jb25zdCBQRU5ESU5HX01FU1NBR0VfVFRMX01TID0gMiAqIDYwICogMTAwMDtcbmNvbnN0IE1FU1NBR0VfU0VUVExFX01TID0gNTAwO1xuY29uc3QgREVCVUdfUFJFRklYID0gXCJbQUkgQ2F0YWxvZ3VlXVtEb3ViYW9dXCI7XG5cbmludGVyZmFjZSBQZW5kaW5nRm9sbG93VXAge1xuICBwYXJlbnROb2RlSWQ6IHN0cmluZztcbiAgY29udmVyc2F0aW9uSWQ6IHN0cmluZztcbiAgY3JlYXRlZEF0OiBudW1iZXI7XG59XG5cbmludGVyZmFjZSBQZW5kaW5nVXNlck1lc3NhZ2Uge1xuICBjb252ZXJzYXRpb25JZDogc3RyaW5nO1xuICBlbGVtZW50OiBIVE1MRWxlbWVudDtcbiAgc291cmNlTWVzc2FnZUlkOiBzdHJpbmc7XG4gIHRleHQ6IHN0cmluZztcbiAgdGV4dEhhc2g6IHN0cmluZztcbiAgcGFyZW50SWQ6IHN0cmluZyB8IG51bGw7XG4gIHJlbGF0aW9uU291cmNlOiBSZWxhdGlvblNvdXJjZTtcbiAgb3JkZXI6IG51bWJlcjtcbiAgY3JlYXRlZEF0OiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgRG91YmFvQ2F0YWxvZ3VlQ29udHJvbGxlciB7XG4gIC8qKiDlgZzmraLpobXpnaLnm5HlkKzlkowgRE9NIOinguWvn++8jOmHiuaUvuebruW9leaNleiOt+aOp+WItuWZqOOAgiAqL1xuICBkaXNjb25uZWN0KCk6IHZvaWQ7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgU3RhcnREb3ViYW9DYXRhbG9ndWVPcHRpb25zIHtcbiAgLyoqIOW9k+W9k+WJjeS8muivneebruW9leiKgueCueWPkeeUn+WPmOWMluaXtumAmuefpSBVSSDph43mlrDmuLLmn5PjgIIgKi9cbiAgb25Ob2Rlc0NoYW5nZShub2RlczogVHJlZU5vZGVbXSk6IHZvaWQ7XG59XG5cbi8qKiDlkK/liqjosYbljIXnm67lvZXmjZXojrfmjqfliLblmajvvIzlubbov5Tlm57lj6/mlq3lvIDnmoTnlJ/lkb3lkajmnJ/lj6Xmn4TjgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiBzdGFydERvdWJhb0NhdGFsb2d1ZSh7XG4gIG9uTm9kZXNDaGFuZ2Vcbn06IFN0YXJ0RG91YmFvQ2F0YWxvZ3VlT3B0aW9ucyk6IERvdWJhb0NhdGFsb2d1ZUNvbnRyb2xsZXIgfCBudWxsIHtcbiAgY29uc3Qgc3RhdGUgPSBjcmVhdGVEb3ViYW9DYXRhbG9ndWVTdGF0ZShvbk5vZGVzQ2hhbmdlKTtcbiAgc3RhdGUuc3RhcnQoKTtcblxuICByZXR1cm4ge1xuICAgIC8qKiDmmrTpnLLnu5nosIPnlKjmlrnnmoTlgZzmraLlhaXlj6PvvIznlKjkuo7ljbjovb3nm67lvZXmjZXojrfmjqfliLblmajjgIIgKi9cbiAgICBkaXNjb25uZWN0KCkge1xuICAgICAgc3RhdGUuc3RvcCgpO1xuICAgIH1cbiAgfTtcbn1cblxuLyoqIOWIm+W7uuixhuWMheebruW9leaNleiOt+eahOWGhemDqOeKtuaAgeacuu+8jOi0n+i0o+aJq+aPj+mhtemdouOAgeaNleiOt+i/vemXruWFs+ezu+WSjOaPkOS6pOiKgueCueOAgiAqL1xuZnVuY3Rpb24gY3JlYXRlRG91YmFvQ2F0YWxvZ3VlU3RhdGUob25Ob2Rlc0NoYW5nZTogKG5vZGVzOiBUcmVlTm9kZVtdKSA9PiB2b2lkKSB7XG4gIGxldCBjdXJyZW50Q29udmVyc2F0aW9uSWQ6IHN0cmluZyB8IG51bGwgPSBudWxsO1xuICBsZXQgcGVuZGluZ0ZvbGxvd1VwOiBQZW5kaW5nRm9sbG93VXAgfCBudWxsID0gbnVsbDtcbiAgbGV0IHBlbmRpbmdVc2VyTWVzc2FnZTogUGVuZGluZ1VzZXJNZXNzYWdlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBpc1NjYW5uaW5nID0gZmFsc2U7XG5cbiAgY29uc3Qgb2JzZXJ2ZXIgPSBuZXcgTXV0YXRpb25PYnNlcnZlcigoKSA9PiB7XG4gICAgdm9pZCBzY2FuKCk7XG4gIH0pO1xuXG4gIC8qKiDnu5HlrprpobXpnaLkuovku7blkowgRE9NIOinguWvn+WZqO+8jOW5tueri+WNs+aJp+ihjOS4gOasoeaJq+aPj+OAgiAqL1xuICBmdW5jdGlvbiBzdGFydCgpIHtcbiAgICBkZWJ1ZyhcInN0YXJ0IGNvbnRyb2xsZXJcIiwge1xuICAgICAgaHJlZjogd2luZG93LmxvY2F0aW9uLmhyZWYsXG4gICAgICBpc0RvdWJhb1BhZ2U6IGlzRG91YmFvUGFnZSgpXG4gICAgfSk7XG4gICAgZG9jdW1lbnQuYWRkRXZlbnRMaXN0ZW5lcihcImNsaWNrXCIsIGhhbmRsZUNsaWNrLCB0cnVlKTtcbiAgICBvYnNlcnZlci5vYnNlcnZlKGRvY3VtZW50LmRvY3VtZW50RWxlbWVudCwge1xuICAgICAgY2hpbGRMaXN0OiB0cnVlLFxuICAgICAgc3VidHJlZTogdHJ1ZSxcbiAgICAgIGF0dHJpYnV0ZXM6IHRydWUsXG4gICAgICBhdHRyaWJ1dGVGaWx0ZXI6IFtcImFyaWEtbGFiZWxcIiwgXCJ0aXRsZVwiLCBcImRhdGEtbG9hZGluZ1wiLCBcImRhdGEtc3RhdGVcIl1cbiAgICB9KTtcbiAgICB2b2lkIHNjYW4oKTtcbiAgfVxuXG4gIC8qKiDop6Pnu5HpobXpnaLkuovku7blkowgRE9NIOinguWvn+WZqO+8jOWBnOatouebruW9leaNleiOt+OAgiAqL1xuICBmdW5jdGlvbiBzdG9wKCkge1xuICAgIGRlYnVnKFwic3RvcCBjb250cm9sbGVyXCIpO1xuICAgIGRvY3VtZW50LnJlbW92ZUV2ZW50TGlzdGVuZXIoXCJjbGlja1wiLCBoYW5kbGVDbGljaywgdHJ1ZSk7XG4gICAgb2JzZXJ2ZXIuZGlzY29ubmVjdCgpO1xuICB9XG5cbiAgLyoqIOaJq+aPj+W9k+WJjeixhuWMheS8muivne+8jOaNleiOt+eos+WumueahOaWsOWinueUqOaIt+a2iOaBr+W5tuWQjOatpeebruW9leiKgueCueOAgiAqL1xuICBhc3luYyBmdW5jdGlvbiBzY2FuKCkge1xuICAgIGlmIChpc1NjYW5uaW5nIHx8ICFpc0RvdWJhb1BhZ2UoKSkge1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGlzU2Nhbm5pbmcgPSB0cnVlO1xuXG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGNvbnZlcnNhdGlvbklkID0gZ2V0RG91YmFvQ29udmVyc2F0aW9uSWQoKTtcblxuICAgICAgaWYgKCFjb252ZXJzYXRpb25JZCB8fCBpc1Byb3Zpc2lvbmFsQ29udmVyc2F0aW9uSWQoY29udmVyc2F0aW9uSWQpKSB7XG4gICAgICAgIGRlYnVnKFwic2tpcCBzY2FuIHdpdGhvdXQgZmluYWwgY29udmVyc2F0aW9uIGlkXCIsIHtcbiAgICAgICAgICBocmVmOiB3aW5kb3cubG9jYXRpb24uaHJlZixcbiAgICAgICAgICBjb252ZXJzYXRpb25JZFxuICAgICAgICB9KTtcbiAgICAgICAgcmVzZXRQZW5kaW5nU3RhdGUoKTtcbiAgICAgICAgb25Ob2Rlc0NoYW5nZShbXSk7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cblxuICAgICAgaWYgKGNvbnZlcnNhdGlvbklkICE9PSBjdXJyZW50Q29udmVyc2F0aW9uSWQpIHtcbiAgICAgICAgZGVidWcoXCJjb252ZXJzYXRpb24gY2hhbmdlZFwiLCB7XG4gICAgICAgICAgcHJldmlvdXNDb252ZXJzYXRpb25JZDogY3VycmVudENvbnZlcnNhdGlvbklkLFxuICAgICAgICAgIGNvbnZlcnNhdGlvbklkXG4gICAgICAgIH0pO1xuICAgICAgICBjdXJyZW50Q29udmVyc2F0aW9uSWQgPSBjb252ZXJzYXRpb25JZDtcbiAgICAgICAgcmVzZXRQZW5kaW5nU3RhdGUoKTtcbiAgICAgICAgb25Ob2Rlc0NoYW5nZShhd2FpdCBnZXRDb252ZXJzYXRpb25Ob2RlcyhQTEFURk9STSwgY29udmVyc2F0aW9uSWQpKTtcbiAgICAgIH1cblxuICAgICAgYXdhaXQgdXBzZXJ0Q29udmVyc2F0aW9uKHtcbiAgICAgICAgcGxhdGZvcm06IFBMQVRGT1JNLFxuICAgICAgICBjb252ZXJzYXRpb25JZCxcbiAgICAgICAgdXJsOiB3aW5kb3cubG9jYXRpb24uaHJlZixcbiAgICAgICAgY3JlYXRlZEF0OiBEYXRlLm5vdygpLFxuICAgICAgICB1cGRhdGVkQXQ6IERhdGUubm93KClcbiAgICAgIH0pO1xuXG4gICAgICBsZXQgZGlkQ29tbWl0ID0gZmFsc2U7XG5cbiAgICAgIGRvIHtcbiAgICAgICAgZXhwaXJlUGVuZGluZ1N0YXRlKCk7XG4gICAgICAgIGF3YWl0IGNhcHR1cmVOZXh0VXNlck1lc3NhZ2UoY29udmVyc2F0aW9uSWQpO1xuICAgICAgICBkaWRDb21taXQgPSBhd2FpdCBjb21taXRQZW5kaW5nTWVzc2FnZUlmU3RhYmxlKGNvbnZlcnNhdGlvbklkKTtcbiAgICAgIH0gd2hpbGUgKGRpZENvbW1pdCk7XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIGlzU2Nhbm5pbmcgPSBmYWxzZTtcbiAgICB9XG4gIH1cblxuICAvKiog5o2V6I636L+96Zeu5oyJ6ZKu54K55Ye777yM55So5LqO5oqK5LiL5LiA5p2h55So5oi35raI5oGv5oyC5Yiw5LiK5LiA6L2u6Zeu6aKY5LiL6Z2i44CCICovXG4gIGZ1bmN0aW9uIGhhbmRsZUNsaWNrKGV2ZW50OiBNb3VzZUV2ZW50KSB7XG4gICAgY29uc3QgdGFyZ2V0ID0gZXZlbnQudGFyZ2V0O1xuXG4gICAgaWYgKCEodGFyZ2V0IGluc3RhbmNlb2YgSFRNTEVsZW1lbnQpKSB7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgYnV0dG9uID0gdGFyZ2V0LmNsb3Nlc3QoXCJidXR0b25cIik7XG5cbiAgICBpZiAoIWJ1dHRvbiB8fCBidXR0b24udGV4dENvbnRlbnQ/LnRyaW0oKSAhPT0gXCLov73pl65cIikge1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGRlYnVnKFwiZm9sbG93LXVwIGJ1dHRvbiBjbGlja2VkXCIsIHtcbiAgICAgIHRleHQ6IGJ1dHRvbi50ZXh0Q29udGVudD8udHJpbSgpXG4gICAgfSk7XG4gICAgdm9pZCBjYXB0dXJlRm9sbG93VXBGcm9tQnV0dG9uKGJ1dHRvbik7XG4gIH1cblxuICAvKiog5LuO6L+96Zeu5oyJ6ZKu5omA5Zyo55qE5Yqp5omL5raI5oGv5Y+N5o6o5Ye654i257qn55So5oi36Zeu6aKY6IqC54K544CCICovXG4gIGFzeW5jIGZ1bmN0aW9uIGNhcHR1cmVGb2xsb3dVcEZyb21CdXR0b24oYnV0dG9uOiBIVE1MQnV0dG9uRWxlbWVudCkge1xuICAgIGNvbnN0IGNvbnZlcnNhdGlvbklkID0gZ2V0RG91YmFvQ29udmVyc2F0aW9uSWQoKTtcblxuICAgIGlmICghY29udmVyc2F0aW9uSWQpIHtcbiAgICAgIGRlYnVnKFwiaWdub3JlIGZvbGxvdy11cCBjbGljayB3aXRob3V0IGNvbnZlcnNhdGlvbiBpZFwiKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCBhc3Npc3RhbnRNZXNzYWdlID0gZmluZEFzc2lzdGFudE1lc3NhZ2VGb3JGb2xsb3dVcEJ1dHRvbihidXR0b24pO1xuXG4gICAgaWYgKCFhc3Npc3RhbnRNZXNzYWdlKSB7XG4gICAgICBkZWJ1ZyhcImZvbGxvdy11cCBjbGljayBoYXMgbm8gYXNzaXN0YW50IG1lc3NhZ2UgY29udGFpbmVyXCIpO1xuICAgICAgcGVuZGluZ0ZvbGxvd1VwID0gbnVsbDtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCB1c2VyTWVzc2FnZSA9IGZpbmRQcmV2aW91c0RvdWJhb1VzZXJNZXNzYWdlKGFzc2lzdGFudE1lc3NhZ2UpO1xuICAgIGNvbnN0IHVzZXJTb3VyY2VNZXNzYWdlSWQgPSB1c2VyTWVzc2FnZT8uZGF0YXNldC5tZXNzYWdlSWQ7XG5cbiAgICBpZiAoIXVzZXJTb3VyY2VNZXNzYWdlSWQpIHtcbiAgICAgIGRlYnVnKFwiZm9sbG93LXVwIGNsaWNrIGhhcyBubyBwcmV2aW91cyB1c2VyIG1lc3NhZ2VcIiwge1xuICAgICAgICBhc3Npc3RhbnRTb3VyY2VNZXNzYWdlSWQ6IGFzc2lzdGFudE1lc3NhZ2UuZGF0YXNldC5tZXNzYWdlSWQgPz8gbnVsbFxuICAgICAgfSk7XG4gICAgICBwZW5kaW5nRm9sbG93VXAgPSBudWxsO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IHBhcmVudE5vZGUgPSAoYXdhaXQgZ2V0Q29udmVyc2F0aW9uTm9kZXMoUExBVEZPUk0sIGNvbnZlcnNhdGlvbklkKSkuZmluZChcbiAgICAgIChub2RlKSA9PiBub2RlLnNvdXJjZU1lc3NhZ2VJZCA9PT0gdXNlclNvdXJjZU1lc3NhZ2VJZFxuICAgICk7XG4gICAgY29uc3QgcGFyZW50Tm9kZUlkID1cbiAgICAgIHBhcmVudE5vZGU/LmlkID8/IGNyZWF0ZU5vZGVJZChjb252ZXJzYXRpb25JZCwgdXNlclNvdXJjZU1lc3NhZ2VJZCwgMCwgXCJcIik7XG5cbiAgICBwZW5kaW5nRm9sbG93VXAgPSB7XG4gICAgICBwYXJlbnROb2RlSWQsXG4gICAgICBjb252ZXJzYXRpb25JZCxcbiAgICAgIGNyZWF0ZWRBdDogRGF0ZS5ub3coKVxuICAgIH07XG5cbiAgICBkZWJ1ZyhcImNhcHR1cmUgZm9sbG93LXVwIGNvbnRleHRcIiwge1xuICAgICAgY29udmVyc2F0aW9uSWQsXG4gICAgICBwYXJlbnROb2RlSWQsXG4gICAgICBwYXJlbnROb2RlRm91bmQ6IEJvb2xlYW4ocGFyZW50Tm9kZSksXG4gICAgICB1c2VyU291cmNlTWVzc2FnZUlkLFxuICAgICAgYXNzaXN0YW50U291cmNlTWVzc2FnZUlkOiBhc3Npc3RhbnRNZXNzYWdlLmRhdGFzZXQubWVzc2FnZUlkID8/IG51bGxcbiAgICB9KTtcbiAgfVxuXG4gIC8qKiDmn6Xmib7kuIvkuIDmnaHlsJrmnKrlhaXlupPkuJTmlofmnKznqLPlrprnmoTnlKjmiLfmtojmga/vvIzlubbmmoLlrZjnrYnlvoXliqnmiYvlm57nrZTnqLPlrprjgIIgKi9cbiAgYXN5bmMgZnVuY3Rpb24gY2FwdHVyZU5leHRVc2VyTWVzc2FnZShjb252ZXJzYXRpb25JZDogc3RyaW5nKSB7XG4gICAgaWYgKHBlbmRpbmdVc2VyTWVzc2FnZSkge1xuICAgICAgZGVidWcoXCJwZW5kaW5nIHVzZXIgbWVzc2FnZSBhbHJlYWR5IGV4aXN0c1wiLCB7XG4gICAgICAgIHNvdXJjZU1lc3NhZ2VJZDogcGVuZGluZ1VzZXJNZXNzYWdlLnNvdXJjZU1lc3NhZ2VJZCxcbiAgICAgICAgdGV4dDogcGVuZGluZ1VzZXJNZXNzYWdlLnRleHRcbiAgICAgIH0pO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IG5vZGVzID0gYXdhaXQgZ2V0Q29udmVyc2F0aW9uTm9kZXMoUExBVEZPUk0sIGNvbnZlcnNhdGlvbklkKTtcbiAgICBjb25zdCBrbm93blNvdXJjZU1lc3NhZ2VJZHMgPSBuZXcgU2V0KFxuICAgICAgbm9kZXNcbiAgICAgICAgLm1hcCgobm9kZSkgPT4gbm9kZS5zb3VyY2VNZXNzYWdlSWQpXG4gICAgICAgIC5maWx0ZXIoKHNvdXJjZU1lc3NhZ2VJZCk6IHNvdXJjZU1lc3NhZ2VJZCBpcyBzdHJpbmcgPT5cbiAgICAgICAgICBCb29sZWFuKHNvdXJjZU1lc3NhZ2VJZClcbiAgICAgICAgKVxuICAgICk7XG4gICAgY29uc3QgdXNlckVsZW1lbnRzID0gZ2V0RG91YmFvVXNlck1lc3NhZ2VFbGVtZW50cygpO1xuXG4gICAgZGVidWcoXCJzY2FuIHVzZXIgbWVzc2FnZXNcIiwge1xuICAgICAgY29udmVyc2F0aW9uSWQsXG4gICAgICB0b3RhbFVzZXJNZXNzYWdlczogdXNlckVsZW1lbnRzLmxlbmd0aCxcbiAgICAgIGtub3duVXNlck1lc3NhZ2VzOiBrbm93blNvdXJjZU1lc3NhZ2VJZHMuc2l6ZVxuICAgIH0pO1xuXG4gICAgZm9yIChjb25zdCBbaW5kZXgsIGVsZW1lbnRdIG9mIHVzZXJFbGVtZW50cy5lbnRyaWVzKCkpIHtcbiAgICAgIGNvbnN0IHNvdXJjZU1lc3NhZ2VJZCA9IGVsZW1lbnQuZGF0YXNldC5tZXNzYWdlSWQ7XG5cbiAgICAgIGlmICghc291cmNlTWVzc2FnZUlkIHx8IGtub3duU291cmNlTWVzc2FnZUlkcy5oYXMoc291cmNlTWVzc2FnZUlkKSkge1xuICAgICAgICBjb250aW51ZTtcbiAgICAgIH1cblxuICAgICAgY29uc3Qgc3RhYmxlTWVzc2FnZSA9IGF3YWl0IGNvbGxlY3RTdGFibGVVc2VyTWVzc2FnZShlbGVtZW50KTtcblxuICAgICAgaWYgKCFzdGFibGVNZXNzYWdlKSB7XG4gICAgICAgIGRlYnVnKFwic2tpcCB1bnN0YWJsZSB1c2VyIG1lc3NhZ2VcIiwge1xuICAgICAgICAgIHNvdXJjZU1lc3NhZ2VJZFxuICAgICAgICB9KTtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IGZvbGxvd1VwID0gY29uc3VtZVZhbGlkUGVuZGluZ0ZvbGxvd1VwKGNvbnZlcnNhdGlvbklkKTtcblxuICAgICAgcGVuZGluZ1VzZXJNZXNzYWdlID0ge1xuICAgICAgICBjb252ZXJzYXRpb25JZCxcbiAgICAgICAgZWxlbWVudCxcbiAgICAgICAgc291cmNlTWVzc2FnZUlkOiBzdGFibGVNZXNzYWdlLnNvdXJjZU1lc3NhZ2VJZCxcbiAgICAgICAgdGV4dDogc3RhYmxlTWVzc2FnZS50ZXh0LFxuICAgICAgICB0ZXh0SGFzaDogYXdhaXQgaGFzaFRleHQoc3RhYmxlTWVzc2FnZS50ZXh0KSxcbiAgICAgICAgcGFyZW50SWQ6IGZvbGxvd1VwPy5wYXJlbnROb2RlSWQgPz8gbnVsbCxcbiAgICAgICAgcmVsYXRpb25Tb3VyY2U6IGZvbGxvd1VwID8gXCJhZGFwdGVyXCIgOiBcInVua25vd25cIixcbiAgICAgICAgb3JkZXI6IGluZGV4ICsgMSxcbiAgICAgICAgY3JlYXRlZEF0OiBEYXRlLm5vdygpXG4gICAgICB9O1xuICAgICAgZGVidWcoXCJjYXB0dXJlIHBlbmRpbmcgdXNlciBtZXNzYWdlXCIsIHtcbiAgICAgICAgY29udmVyc2F0aW9uSWQsXG4gICAgICAgIHNvdXJjZU1lc3NhZ2VJZDogcGVuZGluZ1VzZXJNZXNzYWdlLnNvdXJjZU1lc3NhZ2VJZCxcbiAgICAgICAgdGV4dDogcGVuZGluZ1VzZXJNZXNzYWdlLnRleHQsXG4gICAgICAgIHBhcmVudElkOiBwZW5kaW5nVXNlck1lc3NhZ2UucGFyZW50SWQsXG4gICAgICAgIHJlbGF0aW9uU291cmNlOiBwZW5kaW5nVXNlck1lc3NhZ2UucmVsYXRpb25Tb3VyY2UsXG4gICAgICAgIG9yZGVyOiBwZW5kaW5nVXNlck1lc3NhZ2Uub3JkZXJcbiAgICAgIH0pO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgfVxuXG4gIC8qKiDlvZPliqnmiYvlm57nrZTlt7LnqLPlrprml7bvvIzmiormmoLlrZjnmoTnlKjmiLfmtojmga/mj5DkuqTkuLrnm67lvZXoioLngrnjgIIgKi9cbiAgYXN5bmMgZnVuY3Rpb24gY29tbWl0UGVuZGluZ01lc3NhZ2VJZlN0YWJsZShjb252ZXJzYXRpb25JZDogc3RyaW5nKSB7XG4gICAgaWYgKFxuICAgICAgIXBlbmRpbmdVc2VyTWVzc2FnZSB8fFxuICAgICAgcGVuZGluZ1VzZXJNZXNzYWdlLmNvbnZlcnNhdGlvbklkICE9PSBjb252ZXJzYXRpb25JZFxuICAgICkge1xuICAgICAgcmV0dXJuIGZhbHNlO1xuICAgIH1cblxuICAgIGlmICghcGVuZGluZ1VzZXJNZXNzYWdlLmVsZW1lbnQuaXNDb25uZWN0ZWQpIHtcbiAgICAgIGRlYnVnKFwiZGlzY2FyZCBwZW5kaW5nIHVzZXIgbWVzc2FnZSBiZWNhdXNlIGVsZW1lbnQgZGlzY29ubmVjdGVkXCIsIHtcbiAgICAgICAgc291cmNlTWVzc2FnZUlkOiBwZW5kaW5nVXNlck1lc3NhZ2Uuc291cmNlTWVzc2FnZUlkXG4gICAgICB9KTtcbiAgICAgIHBlbmRpbmdVc2VyTWVzc2FnZSA9IG51bGw7XG4gICAgICByZXR1cm4gZmFsc2U7XG4gICAgfVxuXG4gICAgaWYgKCFpc0Fzc2lzdGFudEFmdGVyVXNlclN0YWJsZShwZW5kaW5nVXNlck1lc3NhZ2UuZWxlbWVudCkpIHtcbiAgICAgIGRlYnVnKFwicGVuZGluZyB1c2VyIG1lc3NhZ2Ugd2FpdHMgZm9yIHN0YWJsZSBhc3Npc3RhbnRcIiwge1xuICAgICAgICBzb3VyY2VNZXNzYWdlSWQ6IHBlbmRpbmdVc2VyTWVzc2FnZS5zb3VyY2VNZXNzYWdlSWQsXG4gICAgICAgIHRleHQ6IHBlbmRpbmdVc2VyTWVzc2FnZS50ZXh0XG4gICAgICB9KTtcbiAgICAgIHJldHVybiBmYWxzZTtcbiAgICB9XG5cbiAgICBjb25zdCBub2RlOiBUcmVlTm9kZSA9IHtcbiAgICAgIGlkOiBjcmVhdGVOb2RlSWQoXG4gICAgICAgIGNvbnZlcnNhdGlvbklkLFxuICAgICAgICBwZW5kaW5nVXNlck1lc3NhZ2Uuc291cmNlTWVzc2FnZUlkLFxuICAgICAgICBwZW5kaW5nVXNlck1lc3NhZ2Uub3JkZXIsXG4gICAgICAgIHBlbmRpbmdVc2VyTWVzc2FnZS50ZXh0SGFzaFxuICAgICAgKSxcbiAgICAgIHBsYXRmb3JtOiBQTEFURk9STSxcbiAgICAgIGNvbnZlcnNhdGlvbklkLFxuICAgICAgdGV4dDogcGVuZGluZ1VzZXJNZXNzYWdlLnRleHQsXG4gICAgICB0ZXh0SGFzaDogcGVuZGluZ1VzZXJNZXNzYWdlLnRleHRIYXNoLFxuICAgICAgcGFyZW50SWQ6IHBlbmRpbmdVc2VyTWVzc2FnZS5wYXJlbnRJZCxcbiAgICAgIG9yZGVyOiBwZW5kaW5nVXNlck1lc3NhZ2Uub3JkZXIsXG4gICAgICByZWxhdGlvblNvdXJjZTogcGVuZGluZ1VzZXJNZXNzYWdlLnJlbGF0aW9uU291cmNlLFxuICAgICAgY29sbGFwc2VkOiBmYWxzZSxcbiAgICAgIGNyZWF0ZWRBdDogcGVuZGluZ1VzZXJNZXNzYWdlLmNyZWF0ZWRBdCxcbiAgICAgIHVwZGF0ZWRBdDogRGF0ZS5ub3coKSxcbiAgICAgIHNvdXJjZU1lc3NhZ2VJZDogcGVuZGluZ1VzZXJNZXNzYWdlLnNvdXJjZU1lc3NhZ2VJZCxcbiAgICAgIHNvdXJjZUlkVHlwZTogXCJkYXRhLW1lc3NhZ2UtaWRcIlxuICAgIH07XG5cbiAgICBjb25zdCBub2RlcyA9IGF3YWl0IHVwc2VydENvbnZlcnNhdGlvbk5vZGUobm9kZSk7XG4gICAgcGVuZGluZ0ZvbGxvd1VwID0gbnVsbDtcbiAgICBwZW5kaW5nVXNlck1lc3NhZ2UgPSBudWxsO1xuICAgIGRlYnVnKFwiY29tbWl0IHRyZWUgbm9kZVwiLCB7XG4gICAgICBpZDogbm9kZS5pZCxcbiAgICAgIHRleHQ6IG5vZGUudGV4dCxcbiAgICAgIHBhcmVudElkOiBub2RlLnBhcmVudElkLFxuICAgICAgbm9kZUNvdW50OiBub2Rlcy5sZW5ndGhcbiAgICB9KTtcbiAgICBvbk5vZGVzQ2hhbmdlKG5vZGVzKTtcbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIC8qKiDlj5blh7rku43lnKjmnInmlYjmnJ/lhoXnmoTov73pl67kuIrkuIvmlofvvIzlubbmuIXnqbrov5nmrKHlvoXmtojotLnnirbmgIHjgIIgKi9cbiAgZnVuY3Rpb24gY29uc3VtZVZhbGlkUGVuZGluZ0ZvbGxvd1VwKGNvbnZlcnNhdGlvbklkOiBzdHJpbmcpIHtcbiAgICBpZiAoIXBlbmRpbmdGb2xsb3dVcCkge1xuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuXG4gICAgY29uc3QgaXNWYWxpZCA9XG4gICAgICBwZW5kaW5nRm9sbG93VXAuY29udmVyc2F0aW9uSWQgPT09IGNvbnZlcnNhdGlvbklkICYmXG4gICAgICBEYXRlLm5vdygpIC0gcGVuZGluZ0ZvbGxvd1VwLmNyZWF0ZWRBdCA8PSBGT0xMT1dfVVBfVFRMX01TO1xuICAgIGNvbnN0IGZvbGxvd1VwID0gaXNWYWxpZCA/IHBlbmRpbmdGb2xsb3dVcCA6IG51bGw7XG5cbiAgICBwZW5kaW5nRm9sbG93VXAgPSBudWxsO1xuICAgIHJldHVybiBmb2xsb3dVcDtcbiAgfVxuXG4gIC8qKiDmuIXnkIbotoXml7bnmoTov73pl67kuIrkuIvmloflkozlvoXmj5DkuqTnlKjmiLfmtojmga/vvIzpgb/lhY3ml6fnirbmgIHmsaHmn5PmlrDmiavmj4/jgIIgKi9cbiAgZnVuY3Rpb24gZXhwaXJlUGVuZGluZ1N0YXRlKCkge1xuICAgIGNvbnN0IG5vdyA9IERhdGUubm93KCk7XG5cbiAgICBpZiAoXG4gICAgICBwZW5kaW5nRm9sbG93VXAgJiZcbiAgICAgIG5vdyAtIHBlbmRpbmdGb2xsb3dVcC5jcmVhdGVkQXQgPiBGT0xMT1dfVVBfVFRMX01TXG4gICAgKSB7XG4gICAgICBkZWJ1ZyhcImV4cGlyZSBwZW5kaW5nIGZvbGxvdy11cFwiLCB7XG4gICAgICAgIHBhcmVudE5vZGVJZDogcGVuZGluZ0ZvbGxvd1VwLnBhcmVudE5vZGVJZFxuICAgICAgfSk7XG4gICAgICBwZW5kaW5nRm9sbG93VXAgPSBudWxsO1xuICAgIH1cblxuICAgIGlmIChcbiAgICAgIHBlbmRpbmdVc2VyTWVzc2FnZSAmJlxuICAgICAgbm93IC0gcGVuZGluZ1VzZXJNZXNzYWdlLmNyZWF0ZWRBdCA+IFBFTkRJTkdfTUVTU0FHRV9UVExfTVNcbiAgICApIHtcbiAgICAgIGRlYnVnKFwiZXhwaXJlIHBlbmRpbmcgdXNlciBtZXNzYWdlXCIsIHtcbiAgICAgICAgc291cmNlTWVzc2FnZUlkOiBwZW5kaW5nVXNlck1lc3NhZ2Uuc291cmNlTWVzc2FnZUlkLFxuICAgICAgICB0ZXh0OiBwZW5kaW5nVXNlck1lc3NhZ2UudGV4dFxuICAgICAgfSk7XG4gICAgICBwZW5kaW5nVXNlck1lc3NhZ2UgPSBudWxsO1xuICAgIH1cbiAgfVxuXG4gIC8qKiDmuIXnqbrmiYDmnInot6jmiavmj4/mmoLlrZjnirbmgIHvvIzpgJrluLjnlKjkuo7liIfmjaLmiJbnprvlvIDkvJror53jgIIgKi9cbiAgZnVuY3Rpb24gcmVzZXRQZW5kaW5nU3RhdGUoKSB7XG4gICAgcGVuZGluZ0ZvbGxvd1VwID0gbnVsbDtcbiAgICBwZW5kaW5nVXNlck1lc3NhZ2UgPSBudWxsO1xuICB9XG5cbiAgcmV0dXJuIHsgc3RhcnQsIHN0b3AgfTtcbn1cblxuLyoqIOetieW+heS4gOWwj+auteaXtumXtOWQjuWGjeasoeivu+WPlua2iOaBr++8jOehruiupOa2iOaBryBpZCDlkozmlofmnKzmsqHmnInnu6fnu63lj5jljJbjgIIgKi9cbmFzeW5jIGZ1bmN0aW9uIGNvbGxlY3RTdGFibGVVc2VyTWVzc2FnZShlbGVtZW50OiBIVE1MRWxlbWVudCkge1xuICBjb25zdCBmaXJzdFRleHQgPSBleHRyYWN0RG91YmFvVXNlck1lc3NhZ2VUZXh0KGVsZW1lbnQpO1xuICBjb25zdCBmaXJzdElkID0gZWxlbWVudC5kYXRhc2V0Lm1lc3NhZ2VJZDtcblxuICBhd2FpdCB3YWl0KE1FU1NBR0VfU0VUVExFX01TKTtcblxuICBpZiAoIWVsZW1lbnQuaXNDb25uZWN0ZWQpIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuXG4gIGNvbnN0IHNlY29uZFRleHQgPSBleHRyYWN0RG91YmFvVXNlck1lc3NhZ2VUZXh0KGVsZW1lbnQpO1xuICBjb25zdCBzZWNvbmRJZCA9IGVsZW1lbnQuZGF0YXNldC5tZXNzYWdlSWQ7XG5cbiAgaWYgKCFzZWNvbmRJZCB8fCAhc2Vjb25kVGV4dC50cmltKCkpIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuXG4gIGlmIChmaXJzdElkICE9PSBzZWNvbmRJZCB8fCBmaXJzdFRleHQgIT09IHNlY29uZFRleHQpIHtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuXG4gIHJldHVybiB7XG4gICAgc291cmNlTWVzc2FnZUlkOiBzZWNvbmRJZCxcbiAgICB0ZXh0OiBzZWNvbmRUZXh0XG4gIH07XG59XG5cbi8qKiDliKTmlq3nlKjmiLfmtojmga/kuYvlkI7nmoTliqnmiYvmtojmga/mmK/lkKblt7Lnu4/lh7rnjrDlj6/mk43kvZzmjInpkq7vvIzooajnpLrlm57nrZTln7rmnKzlrozmiJDjgIIgKi9cbmZ1bmN0aW9uIGlzQXNzaXN0YW50QWZ0ZXJVc2VyU3RhYmxlKHVzZXJNZXNzYWdlOiBIVE1MRWxlbWVudCkge1xuICBjb25zdCBhc3Npc3RhbnRNZXNzYWdlID0gZmluZE5leHRNZXNzYWdlRWxlbWVudCh1c2VyTWVzc2FnZSk7XG5cbiAgaWYgKCFhc3Npc3RhbnRNZXNzYWdlKSB7XG4gICAgZGVidWcoXCJubyBhc3Npc3RhbnQgbWVzc2FnZSBhZnRlciBwZW5kaW5nIHVzZXIgbWVzc2FnZVwiKTtcbiAgICByZXR1cm4gZmFsc2U7XG4gIH1cblxuICByZXR1cm4gKFxuICAgIGhhc1JlZ2VuZXJhdGVCdXR0b24oYXNzaXN0YW50TWVzc2FnZSkgfHxcbiAgICBoYXNGb2xsb3dVcEJ1dHRvbihhc3Npc3RhbnRNZXNzYWdlKSB8fFxuICAgIGhhc0FjdGlvbkJ1dHRvbkNsdXN0ZXIoYXNzaXN0YW50TWVzc2FnZSkgfHxcbiAgICBoYXNTdGFibGVBY3Rpb25OZWFyTWVzc2FnZShhc3Npc3RhbnRNZXNzYWdlKVxuICApO1xufVxuXG4vKiog6I635Y+W5oyH5a6a5raI5oGv5LmL5ZCO55qE5LiL5LiA5p2h5raI5oGvIERPTeOAgiAqL1xuZnVuY3Rpb24gZmluZE5leHRNZXNzYWdlRWxlbWVudChtZXNzYWdlOiBIVE1MRWxlbWVudCkge1xuICBjb25zdCBtZXNzYWdlcyA9IGdldERvdWJhb01lc3NhZ2VFbGVtZW50cygpO1xuICBjb25zdCBtZXNzYWdlSW5kZXggPSBtZXNzYWdlcy5pbmRleE9mKG1lc3NhZ2UpO1xuXG4gIGlmIChtZXNzYWdlSW5kZXggPCAwKSB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cblxuICByZXR1cm4gbWVzc2FnZXNbbWVzc2FnZUluZGV4ICsgMV0gPz8gbnVsbDtcbn1cblxuLyoqIOS7jui/vemXruaMiemSruWQkeS4iuaIluaMieS9jee9ruafpeaJvuWvueW6lOeahOWKqeaJi+a2iOaBr+WuueWZqOOAgiAqL1xuZnVuY3Rpb24gZmluZEFzc2lzdGFudE1lc3NhZ2VGb3JGb2xsb3dVcEJ1dHRvbihidXR0b246IEhUTUxCdXR0b25FbGVtZW50KSB7XG4gIGNvbnN0IGNsb3Nlc3RNZXNzYWdlID0gYnV0dG9uLmNsb3Nlc3Q8SFRNTEVsZW1lbnQ+KFwiW2RhdGEtbWVzc2FnZS1pZF1cIik7XG5cbiAgaWYgKGNsb3Nlc3RNZXNzYWdlICYmICFpc0RvdWJhb1VzZXJNZXNzYWdlRWxlbWVudChjbG9zZXN0TWVzc2FnZSkpIHtcbiAgICByZXR1cm4gY2xvc2VzdE1lc3NhZ2U7XG4gIH1cblxuICByZXR1cm4gZmluZE5lYXJlc3RBc3Npc3RhbnRNZXNzYWdlQnlQb3NpdGlvbihidXR0b24pO1xufVxuXG4vKiog5Zyo5oyJ6ZKu6ZmE6L+R5oyJ6KeG6KeJ5L2N572u5p+l5om+5pyA6L+R55qE5Yqp5omL5raI5oGv44CCICovXG5mdW5jdGlvbiBmaW5kTmVhcmVzdEFzc2lzdGFudE1lc3NhZ2VCeVBvc2l0aW9uKGJ1dHRvbjogSFRNTEVsZW1lbnQpIHtcbiAgY29uc3QgYnV0dG9uUmVjdCA9IGJ1dHRvbi5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgY29uc3QgYnV0dG9uQ2VudGVyWSA9IGJ1dHRvblJlY3QudG9wICsgYnV0dG9uUmVjdC5oZWlnaHQgLyAyO1xuICBjb25zdCBidXR0b25DZW50ZXJYID0gYnV0dG9uUmVjdC5sZWZ0ICsgYnV0dG9uUmVjdC53aWR0aCAvIDI7XG5cbiAgY29uc3QgY2FuZGlkYXRlcyA9IGdldERvdWJhb01lc3NhZ2VFbGVtZW50cygpXG4gICAgLmZpbHRlcigobWVzc2FnZSkgPT4gIWlzRG91YmFvVXNlck1lc3NhZ2VFbGVtZW50KG1lc3NhZ2UpKVxuICAgIC5tYXAoKG1lc3NhZ2UpID0+IHtcbiAgICAgIGNvbnN0IHJlY3QgPSBtZXNzYWdlLmdldEJvdW5kaW5nQ2xpZW50UmVjdCgpO1xuICAgICAgY29uc3QgdmVydGljYWxEaXN0YW5jZSA9XG4gICAgICAgIGJ1dHRvbkNlbnRlclkgPj0gcmVjdC50b3AgJiYgYnV0dG9uQ2VudGVyWSA8PSByZWN0LmJvdHRvbVxuICAgICAgICAgID8gMFxuICAgICAgICAgIDogTWF0aC5taW4oXG4gICAgICAgICAgICAgIE1hdGguYWJzKGJ1dHRvbkNlbnRlclkgLSByZWN0LnRvcCksXG4gICAgICAgICAgICAgIE1hdGguYWJzKGJ1dHRvbkNlbnRlclkgLSByZWN0LmJvdHRvbSlcbiAgICAgICAgICAgICk7XG4gICAgICBjb25zdCBob3Jpem9udGFsT3ZlcmxhcCA9XG4gICAgICAgIGJ1dHRvbkNlbnRlclggPj0gcmVjdC5sZWZ0IC0gMjQwICYmIGJ1dHRvbkNlbnRlclggPD0gcmVjdC5yaWdodCArIDI0MDtcblxuICAgICAgcmV0dXJuIHtcbiAgICAgICAgbWVzc2FnZSxcbiAgICAgICAgdmVydGljYWxEaXN0YW5jZSxcbiAgICAgICAgaG9yaXpvbnRhbE92ZXJsYXBcbiAgICAgIH07XG4gICAgfSlcbiAgICAuZmlsdGVyKChjYW5kaWRhdGUpID0+IGNhbmRpZGF0ZS5ob3Jpem9udGFsT3ZlcmxhcClcbiAgICAuc29ydCgobGVmdCwgcmlnaHQpID0+IGxlZnQudmVydGljYWxEaXN0YW5jZSAtIHJpZ2h0LnZlcnRpY2FsRGlzdGFuY2UpO1xuXG4gIGNvbnN0IG5lYXJlc3QgPSBjYW5kaWRhdGVzWzBdO1xuXG4gIGlmICghbmVhcmVzdCB8fCBuZWFyZXN0LnZlcnRpY2FsRGlzdGFuY2UgPiAyNDApIHtcbiAgICBkZWJ1ZyhcIm5vIGFzc2lzdGFudCBtZXNzYWdlIG5lYXIgZm9sbG93LXVwIGJ1dHRvblwiLCB7XG4gICAgICBjYW5kaWRhdGVDb3VudDogY2FuZGlkYXRlcy5sZW5ndGgsXG4gICAgICBuZWFyZXN0RGlzdGFuY2U6IG5lYXJlc3Q/LnZlcnRpY2FsRGlzdGFuY2UgPz8gbnVsbFxuICAgIH0pO1xuICAgIHJldHVybiBudWxsO1xuICB9XG5cbiAgZGVidWcoXCJtYXRjaGVkIGFzc2lzdGFudCBtZXNzYWdlIGJ5IGZvbGxvdy11cCBidXR0b24gcG9zaXRpb25cIiwge1xuICAgIGFzc2lzdGFudFNvdXJjZU1lc3NhZ2VJZDogbmVhcmVzdC5tZXNzYWdlLmRhdGFzZXQubWVzc2FnZUlkID8/IG51bGwsXG4gICAgdmVydGljYWxEaXN0YW5jZTogbmVhcmVzdC52ZXJ0aWNhbERpc3RhbmNlXG4gIH0pO1xuICByZXR1cm4gbmVhcmVzdC5tZXNzYWdlO1xufVxuXG4vKiog5Yik5pat5Yqp5omL5raI5oGv5YaF5piv5ZCm5Ye6546w6YeN5paw55Sf5oiQ5oyJ6ZKu44CCICovXG5mdW5jdGlvbiBoYXNSZWdlbmVyYXRlQnV0dG9uKGVsZW1lbnQ6IEhUTUxFbGVtZW50KSB7XG4gIGNvbnN0IGRpZE1hdGNoID0gZ2V0QnV0dG9uQWNjZXNzaWJsZVRleHRzKGVsZW1lbnQpLnNvbWUoKHRleHQpID0+XG4gICAgdGV4dC5pbmNsdWRlcyhcIumHjeaWsOeUn+aIkFwiKVxuICApO1xuXG4gIGlmIChkaWRNYXRjaCkge1xuICAgIGRlYnVnKFwic3RhYmxlIGFzc2lzdGFudCBtYXRjaGVkIHJlZ2VuZXJhdGUgYnV0dG9uXCIpO1xuICB9XG5cbiAgcmV0dXJuIGRpZE1hdGNoO1xufVxuXG4vKiog5Yik5pat5Yqp5omL5raI5oGv5YaF5piv5ZCm5Ye6546w6L+96Zeu5oyJ6ZKu44CCICovXG5mdW5jdGlvbiBoYXNGb2xsb3dVcEJ1dHRvbihlbGVtZW50OiBIVE1MRWxlbWVudCkge1xuICBjb25zdCBkaWRNYXRjaCA9IGdldEJ1dHRvbkFjY2Vzc2libGVUZXh0cyhlbGVtZW50KS5zb21lKCh0ZXh0KSA9PiB0ZXh0ID09PSBcIui/vemXrlwiKTtcblxuICBpZiAoZGlkTWF0Y2gpIHtcbiAgICBkZWJ1ZyhcInN0YWJsZSBhc3Npc3RhbnQgbWF0Y2hlZCBmb2xsb3ctdXAgYnV0dG9uXCIpO1xuICB9XG5cbiAgcmV0dXJuIGRpZE1hdGNoO1xufVxuXG4vKiog5Yik5pat5Yqp5omL5raI5oGv5YaF5piv5ZCm5Ye6546w5LiA57uE56iz5a6a55qE5pON5L2c5oyJ6ZKu44CCICovXG5mdW5jdGlvbiBoYXNBY3Rpb25CdXR0b25DbHVzdGVyKGVsZW1lbnQ6IEhUTUxFbGVtZW50KSB7XG4gIGNvbnN0IGJ1dHRvbnMgPSBnZXRBY3Rpb25MaWtlQnV0dG9ucyhlbGVtZW50KTtcbiAgY29uc3QgZGlkTWF0Y2ggPSBidXR0b25zLmxlbmd0aCA+PSAzO1xuXG4gIGlmIChkaWRNYXRjaCkge1xuICAgIGRlYnVnKFwic3RhYmxlIGFzc2lzdGFudCBtYXRjaGVkIGFjdGlvbiBidXR0b24gY2x1c3RlclwiLCB7XG4gICAgICBidXR0b25Db3VudDogYnV0dG9ucy5sZW5ndGgsXG4gICAgICB0ZXh0czogYnV0dG9ucy5tYXAoZ2V0QnV0dG9uQWNjZXNzaWJsZVRleHQpXG4gICAgfSk7XG4gIH1cblxuICByZXR1cm4gZGlkTWF0Y2g7XG59XG5cbi8qKiDliKTmlq3liqnmiYvmtojmga/pmYTov5HmmK/lkKblh7rnjrDnqLPlrprmk43kvZzmjInpkq7vvIznlKjkuo7lhbzlrrnmjInpkq7kuI3lnKjmtojmga/lrrnlmajlhoXnmoTluIPlsYDjgIIgKi9cbmZ1bmN0aW9uIGhhc1N0YWJsZUFjdGlvbk5lYXJNZXNzYWdlKG1lc3NhZ2U6IEhUTUxFbGVtZW50KSB7XG4gIGNvbnN0IG1lc3NhZ2VSZWN0ID0gbWVzc2FnZS5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgY29uc3QgYnV0dG9ucyA9IGdldEFjdGlvbkxpa2VCdXR0b25zKGRvY3VtZW50KTtcbiAgY29uc3QgbmVhcmJ5QnV0dG9ucyA9IGJ1dHRvbnMuZmlsdGVyKChidXR0b24pID0+IHtcbiAgICBjb25zdCBidXR0b25SZWN0ID0gYnV0dG9uLmdldEJvdW5kaW5nQ2xpZW50UmVjdCgpO1xuICAgIGNvbnN0IHZlcnRpY2FsRGlzdGFuY2UgPSBNYXRoLm1heCgwLCBidXR0b25SZWN0LnRvcCAtIG1lc3NhZ2VSZWN0LmJvdHRvbSk7XG5cbiAgICByZXR1cm4gKFxuICAgICAgdmVydGljYWxEaXN0YW5jZSA8PSAxODAgJiZcbiAgICAgIGJ1dHRvblJlY3QuYm90dG9tID49IG1lc3NhZ2VSZWN0LnRvcCAmJlxuICAgICAgYnV0dG9uUmVjdC5sZWZ0IDw9IG1lc3NhZ2VSZWN0LnJpZ2h0ICYmXG4gICAgICBidXR0b25SZWN0LnJpZ2h0ID49IG1lc3NhZ2VSZWN0LmxlZnRcbiAgICApO1xuICB9KTtcblxuICBpZiAobmVhcmJ5QnV0dG9ucy5sZW5ndGggPj0gMykge1xuICAgIGRlYnVnKFwic3RhYmxlIGFzc2lzdGFudCBtYXRjaGVkIG5lYXJieSBhY3Rpb24gYnV0dG9uIGNsdXN0ZXJcIiwge1xuICAgICAgYnV0dG9uQ291bnQ6IG5lYXJieUJ1dHRvbnMubGVuZ3RoLFxuICAgICAgdGV4dHM6IG5lYXJieUJ1dHRvbnMubWFwKGdldEJ1dHRvbkFjY2Vzc2libGVUZXh0KVxuICAgIH0pO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcmV0dXJuIG5lYXJieUJ1dHRvbnMuc29tZSgoYnV0dG9uKSA9PiB7XG4gICAgY29uc3QgdGV4dCA9IGdldEJ1dHRvbkFjY2Vzc2libGVUZXh0KGJ1dHRvbik7XG5cbiAgICBpZiAodGV4dCAhPT0gXCLov73pl65cIiAmJiAhdGV4dC5pbmNsdWRlcyhcIumHjeaWsOeUn+aIkFwiKSkge1xuICAgICAgcmV0dXJuIGZhbHNlO1xuICAgIH1cblxuICAgIGNvbnN0IGJ1dHRvblJlY3QgPSBidXR0b24uZ2V0Qm91bmRpbmdDbGllbnRSZWN0KCk7XG4gICAgY29uc3QgdmVydGljYWxEaXN0YW5jZSA9IE1hdGgubWF4KDAsIGJ1dHRvblJlY3QudG9wIC0gbWVzc2FnZVJlY3QuYm90dG9tKTtcbiAgICBjb25zdCBpc05lYXJCZWxvd01lc3NhZ2UgPVxuICAgICAgdmVydGljYWxEaXN0YW5jZSA8PSAxNjAgJiZcbiAgICAgIGJ1dHRvblJlY3QuYm90dG9tID49IG1lc3NhZ2VSZWN0LnRvcCAmJlxuICAgICAgYnV0dG9uUmVjdC5sZWZ0IDw9IG1lc3NhZ2VSZWN0LnJpZ2h0ICYmXG4gICAgICBidXR0b25SZWN0LnJpZ2h0ID49IG1lc3NhZ2VSZWN0LmxlZnQ7XG5cbiAgICBpZiAoaXNOZWFyQmVsb3dNZXNzYWdlKSB7XG4gICAgICBkZWJ1ZyhcInN0YWJsZSBhc3Npc3RhbnQgbWF0Y2hlZCBuZWFyYnkgYWN0aW9uIGJ1dHRvblwiLCB7XG4gICAgICAgIHRleHQsXG4gICAgICAgIHZlcnRpY2FsRGlzdGFuY2VcbiAgICAgIH0pO1xuICAgIH1cblxuICAgIHJldHVybiBpc05lYXJCZWxvd01lc3NhZ2U7XG4gIH0pO1xufVxuXG4vKiog5pS26ZuG55yL6LW35p2l5YOP5raI5oGv5pON5L2c5Yy65oyJ6ZKu55qE5oyJ6ZKu5YWD57Sg77yM5bm25o6S6Zmk5o+S5Lu26Ieq5bex55qE5L6n6L655qCP5oyJ6ZKu44CCICovXG5mdW5jdGlvbiBnZXRBY3Rpb25MaWtlQnV0dG9ucyhyb290OiBQYXJlbnROb2RlKSB7XG4gIHJldHVybiBBcnJheS5mcm9tKHJvb3QucXVlcnlTZWxlY3RvckFsbDxIVE1MQnV0dG9uRWxlbWVudD4oXCJidXR0b25cIikpLmZpbHRlcihcbiAgICAoYnV0dG9uKSA9PiB7XG4gICAgICBpZiAoYnV0dG9uLmNsb3Nlc3QoYCNhaS1jYXRhbG9ndWUtc2lkZWJhci1ob3N0YCkpIHtcbiAgICAgICAgcmV0dXJuIGZhbHNlO1xuICAgICAgfVxuXG4gICAgICByZXR1cm4gKFxuICAgICAgICBidXR0b24uZGF0YXNldC5kYnhOYW1lID09PSBcImJ1dHRvblwiIHx8XG4gICAgICAgIGJ1dHRvbi5kYXRhc2V0LnRyaWdnZXJUeXBlID09PSBcImhvdmVyXCIgfHxcbiAgICAgICAgYnV0dG9uLmhhc0F0dHJpYnV0ZShcImRhdGEtZGlzYWJsZWRcIikgfHxcbiAgICAgICAgQm9vbGVhbihnZXRCdXR0b25BY2Nlc3NpYmxlVGV4dChidXR0b24pKVxuICAgICAgKTtcbiAgICB9XG4gICk7XG59XG5cbi8qKiDojrflj5bmjIflrprlhYPntKDlhoXmiYDmnInmjInpkq7nmoTlj6/orr/pl67mlofmnKzjgIIgKi9cbmZ1bmN0aW9uIGdldEJ1dHRvbkFjY2Vzc2libGVUZXh0cyhlbGVtZW50OiBIVE1MRWxlbWVudCkge1xuICByZXR1cm4gQXJyYXkuZnJvbShlbGVtZW50LnF1ZXJ5U2VsZWN0b3JBbGw8SFRNTEJ1dHRvbkVsZW1lbnQ+KFwiYnV0dG9uXCIpKS5tYXAoXG4gICAgZ2V0QnV0dG9uQWNjZXNzaWJsZVRleHRcbiAgKTtcbn1cblxuLyoqIOWQiOW5tuaMiemSrueahCBhcmlhLWxhYmVs44CBdGl0bGUg5ZKM5paH5pys5YaF5a6577yM5b6X5Yiw56iz5a6a55qE5Y+v6K6/6Zeu5paH5pys44CCICovXG5mdW5jdGlvbiBnZXRCdXR0b25BY2Nlc3NpYmxlVGV4dChidXR0b246IEhUTUxCdXR0b25FbGVtZW50KSB7XG4gIHJldHVybiBbXG4gICAgYnV0dG9uLmdldEF0dHJpYnV0ZShcImFyaWEtbGFiZWxcIiksXG4gICAgYnV0dG9uLmdldEF0dHJpYnV0ZShcInRpdGxlXCIpLFxuICAgIGJ1dHRvbi50ZXh0Q29udGVudFxuICBdXG4gICAgLmZpbHRlcigodmFsdWUpOiB2YWx1ZSBpcyBzdHJpbmcgPT4gQm9vbGVhbih2YWx1ZSkpXG4gICAgLmpvaW4oXCIgXCIpXG4gICAgLnRyaW0oKTtcbn1cblxuLyoqIOagueaNruW5s+WPsOS8muivneOAgeW5s+WPsOa2iOaBryBpZCDmiJbmlofmnKzmjIfnurnnlJ/miJDnm67lvZXoioLngrkgaWTjgIIgKi9cbmZ1bmN0aW9uIGNyZWF0ZU5vZGVJZChcbiAgY29udmVyc2F0aW9uSWQ6IHN0cmluZyxcbiAgc291cmNlTWVzc2FnZUlkOiBzdHJpbmcgfCBudWxsLFxuICBvcmRlcjogbnVtYmVyLFxuICB0ZXh0SGFzaDogc3RyaW5nXG4pIHtcbiAgaWYgKHNvdXJjZU1lc3NhZ2VJZCkge1xuICAgIHJldHVybiBgJHtQTEFURk9STX06JHtjb252ZXJzYXRpb25JZH06JHtzb3VyY2VNZXNzYWdlSWR9YDtcbiAgfVxuXG4gIHJldHVybiBgJHtQTEFURk9STX06JHtjb252ZXJzYXRpb25JZH06JHtvcmRlcn06JHt0ZXh0SGFzaC5zbGljZSgwLCA4KX1gO1xufVxuXG4vKiog5Yik5pat5b2T5YmN5Lya6K+dIGlkIOaYr+WQpuS7jeaYr+ixhuWMheeUn+aIkOato+W8jyBpZCDliY3nmoTmnKzlnLDkuLTml7YgaWTjgIIgKi9cbmZ1bmN0aW9uIGlzUHJvdmlzaW9uYWxDb252ZXJzYXRpb25JZChjb252ZXJzYXRpb25JZDogc3RyaW5nKSB7XG4gIHJldHVybiBjb252ZXJzYXRpb25JZCA9PT0gXCJsb2NhbF9pZFwiIHx8IGNvbnZlcnNhdGlvbklkLnN0YXJ0c1dpdGgoXCJsb2NhbF9cIik7XG59XG5cbi8qKiDnrYnlvoXmjIflrprmr6vnp5LmlbDvvIznlKjkuo7nu5npobXpnaLlvILmraXmuLLmn5PlkozomZrmi5/liJfooajnlZnlh7rnqLPlrprml7bpl7TjgIIgKi9cbmZ1bmN0aW9uIHdhaXQobXM6IG51bWJlcikge1xuICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUpID0+IHdpbmRvdy5zZXRUaW1lb3V0KHJlc29sdmUsIG1zKSk7XG59XG5cbi8qKiDovpPlh7rosYbljIXnm67lvZXmjZXojrfosIPor5Xml6Xlv5fvvIzlubbnu5/kuIDmt7vliqDmqKHlnZfliY3nvIDjgIIgKi9cbmZ1bmN0aW9uIGRlYnVnKG1lc3NhZ2U6IHN0cmluZywgZGF0YT86IHVua25vd24pIHtcbiAgaWYgKGRhdGEgPT09IHVuZGVmaW5lZCkge1xuICAgIGNvbnNvbGUubG9nKERFQlVHX1BSRUZJWCwgbWVzc2FnZSk7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc29sZS5sb2coREVCVUdfUFJFRklYLCBtZXNzYWdlLCBkYXRhKTtcbn1cbiIsImltcG9ydCB7IGJ1aWxkRGlyZWN0b3J5VHJlZSwgdHlwZSBEaXJlY3RvcnlUcmVlTm9kZSB9IGZyb20gXCIuLi9jb3JlL3RyZWVcIjtcbmltcG9ydCB0eXBlIHsgVHJlZU5vZGUgfSBmcm9tIFwiLi4vY29yZS90eXBlc1wiO1xuaW1wb3J0IHsgaXNEb3ViYW9QYWdlLCBzY3JvbGxEb3ViYW9Ub05vZGUgfSBmcm9tIFwiLi4vYWRhcHRlcnMvZG91YmFvXCI7XG5pbXBvcnQgeyBzdGFydERvdWJhb0NhdGFsb2d1ZSB9IGZyb20gXCIuLi9hZGFwdGVycy9kb3ViYW8tY2F0YWxvZ3VlXCI7XG5pbXBvcnQgc2lkZWJhclN0eWxlcyBmcm9tIFwiLi9zaWRlYmFyLmNzcz9yYXdcIjtcbmltcG9ydCBzaWRlYmFyVGVtcGxhdGUgZnJvbSBcIi4vc2lkZWJhci5odG1sP3Jhd1wiO1xuXG5jb25zdCBTSURFQkFSX0hPU1RfSUQgPSBcImFpLWNhdGFsb2d1ZS1zaWRlYmFyLWhvc3RcIjtcblxuLyoqIOWIm+W7uuebruW9leS+p+i+ueagj+eahCBTaGFkb3cgRE9N77yM5bm26K6i6ZiF5bmz5Y+w55uu5b2V5pWw5o2u5Y+Y5YyW44CCICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlU2lkZWJhcigpIHtcbiAgaWYgKGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKFNJREVCQVJfSE9TVF9JRCkpIHtcbiAgICByZXR1cm47XG4gIH1cblxuICBjb25zdCBob3N0ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcImRpdlwiKTtcbiAgaG9zdC5pZCA9IFNJREVCQVJfSE9TVF9JRDtcbiAgZG9jdW1lbnQuZG9jdW1lbnRFbGVtZW50LmFwcGVuZChob3N0KTtcblxuICBjb25zdCBzaGFkb3cgPSBob3N0LmF0dGFjaFNoYWRvdyh7IG1vZGU6IFwib3BlblwiIH0pO1xuICBzaGFkb3cuYXBwZW5kKGNyZWF0ZVN0eWxlKCksIGNyZWF0ZVNoZWxsKCkpO1xuICByZW5kZXJUcmVlKHNoYWRvdywgW10pO1xuXG4gIHN0YXJ0RG91YmFvQ2F0YWxvZ3VlKHtcbiAgICAvKiog5pS25Yiw55uu5b2V6IqC54K55Y+Y5YyW5ZCO5Yi35paw5L6n6L655qCP5qCR44CCICovXG4gICAgb25Ob2Rlc0NoYW5nZShub2Rlcykge1xuICAgICAgcmVuZGVyVHJlZShzaGFkb3csIG5vZGVzKTtcbiAgICB9XG4gIH0pO1xufVxuXG4vKiog5LuOIEhUTUwg5qih5p2/5Yib5bu65L6n6L655qCP55qEIERPTSDnu5PmnoTjgIIgKi9cbmZ1bmN0aW9uIGNyZWF0ZVNoZWxsKCkge1xuICBjb25zdCB0ZW1wbGF0ZSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJ0ZW1wbGF0ZVwiKTtcbiAgdGVtcGxhdGUuaW5uZXJIVE1MID0gc2lkZWJhclRlbXBsYXRlLnRyaW0oKTtcbiAgcmV0dXJuIHRlbXBsYXRlLmNvbnRlbnQuY2xvbmVOb2RlKHRydWUpO1xufVxuXG4vKiog5Yib5bu66ZqU56a75ZyoIFNoYWRvdyBET00g5YaF55qE5qC35byP5qCH562+44CCICovXG5mdW5jdGlvbiBjcmVhdGVTdHlsZSgpIHtcbiAgY29uc3Qgc3R5bGUgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3R5bGVcIik7XG4gIHN0eWxlLnRleHRDb250ZW50ID0gc2lkZWJhclN0eWxlcztcbiAgcmV0dXJuIHN0eWxlO1xufVxuXG4vKiog5qC55o2u55uu5b2V6IqC54K55pWw5o2u6YeN5paw5riy5p+T5pW05qO15L6n6L655qCP5qCR44CCICovXG5mdW5jdGlvbiByZW5kZXJUcmVlKHJvb3Q6IFNoYWRvd1Jvb3QsIG5vZGVzOiBUcmVlTm9kZVtdKSB7XG4gIGNvbnN0IHRyZWVDb250YWluZXIgPSByb290LnF1ZXJ5U2VsZWN0b3IoXCIudHJlZVwiKTtcblxuICBpZiAoISh0cmVlQ29udGFpbmVyIGluc3RhbmNlb2YgSFRNTEVsZW1lbnQpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgaWYgKG5vZGVzLmxlbmd0aCA9PT0gMCkge1xuICAgIGNvbnN0IGVtcHR5ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInBcIik7XG4gICAgZW1wdHkuY2xhc3NOYW1lID0gXCJlbXB0eVwiO1xuICAgIGVtcHR5LnRleHRDb250ZW50ID0gXCLmmoLml6Dov73pl65cIjtcbiAgICB0cmVlQ29udGFpbmVyLnJlcGxhY2VDaGlsZHJlbihlbXB0eSk7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgeyByb290cyB9ID0gYnVpbGREaXJlY3RvcnlUcmVlKG5vZGVzKTtcbiAgdHJlZUNvbnRhaW5lci5yZXBsYWNlQ2hpbGRyZW4oLi4ucm9vdHMubWFwKChub2RlKSA9PiByZW5kZXJUcmVlTm9kZShub2RlKSkpO1xufVxuXG4vKiog5riy5p+T5Y2V5Liq55uu5b2V6IqC54K55Y+K5YW25pyq5oqY5Y+g55qE5a2Q6IqC54K544CCICovXG5mdW5jdGlvbiByZW5kZXJUcmVlTm9kZShub2RlOiBEaXJlY3RvcnlUcmVlTm9kZSkge1xuICBjb25zdCBpdGVtID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInNlY3Rpb25cIik7XG4gIGl0ZW0uY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGVcIjtcbiAgaXRlbS5zdHlsZS5zZXRQcm9wZXJ0eShcIi0tZGVwdGhcIiwgU3RyaW5nKG5vZGUuZGVwdGgpKTtcblxuICBjb25zdCBidXR0b24gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiYnV0dG9uXCIpO1xuICBidXR0b24uY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGUtYnV0dG9uXCI7XG4gIGJ1dHRvbi50eXBlID0gXCJidXR0b25cIjtcbiAgYnV0dG9uLmRhdGFzZXQubm9kZUlkID0gbm9kZS5pZDtcbiAgYnV0dG9uLnRpdGxlID0gbm9kZS50ZXh0O1xuXG4gIGNvbnN0IG1hcmtlciA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJzcGFuXCIpO1xuICBtYXJrZXIuY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGUtbWFya2VyXCI7XG4gIG1hcmtlci50ZXh0Q29udGVudCA9IG5vZGUuY2hpbGRyZW4ubGVuZ3RoID4gMCA/IFwi4pa+XCIgOiBcIlwiO1xuXG4gIGNvbnN0IHRleHQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3BhblwiKTtcbiAgdGV4dC5jbGFzc05hbWUgPSBcInRyZWUtbm9kZS10ZXh0XCI7XG4gIHRleHQudGV4dENvbnRlbnQgPSBub2RlLnRleHQ7XG5cbiAgYnV0dG9uLmFwcGVuZChtYXJrZXIsIHRleHQpO1xuICBidXR0b24uYWRkRXZlbnRMaXN0ZW5lcihcImNsaWNrXCIsICgpID0+IHtcbiAgICBtYXJrQWN0aXZlTm9kZShidXR0b24pO1xuICAgIHZvaWQgc2Nyb2xsVG9Tb3VyY2VNZXNzYWdlKG5vZGUpO1xuICB9KTtcblxuICBpdGVtLmFwcGVuZChidXR0b24pO1xuXG4gIGlmICghbm9kZS5jb2xsYXBzZWQgJiYgbm9kZS5jaGlsZHJlbi5sZW5ndGggPiAwKSB7XG4gICAgY29uc3QgY2hpbGRyZW4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiZGl2XCIpO1xuICAgIGNoaWxkcmVuLmNsYXNzTmFtZSA9IFwidHJlZS1ub2RlLWNoaWxkcmVuXCI7XG4gICAgY2hpbGRyZW4uYXBwZW5kKC4uLm5vZGUuY2hpbGRyZW4ubWFwKChjaGlsZCkgPT4gcmVuZGVyVHJlZU5vZGUoY2hpbGQpKSk7XG4gICAgaXRlbS5hcHBlbmQoY2hpbGRyZW4pO1xuICB9XG5cbiAgcmV0dXJuIGl0ZW07XG59XG5cbi8qKiDmoLnmja7oioLngrnkv6Hmga/ot7Plm57ljp/lp4vlr7nor53mtojmga/vvIznm67liY3lj6rlnKjosYbljIXpobXpnaLnlJ/mlYjjgIIgKi9cbmFzeW5jIGZ1bmN0aW9uIHNjcm9sbFRvU291cmNlTWVzc2FnZShub2RlOiBEaXJlY3RvcnlUcmVlTm9kZSkge1xuICBpZiAoIWlzRG91YmFvUGFnZSgpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgZGlkU2Nyb2xsID0gYXdhaXQgc2Nyb2xsRG91YmFvVG9Ob2RlKG5vZGUpO1xuXG4gIGlmICghZGlkU2Nyb2xsKSB7XG4gICAgY29uc29sZS53YXJuKFwiW0FJIENhdGFsb2d1ZV0g5pyq6IO95a6a5L2N6LGG5YyF5raI5oGvXCIsIG5vZGUpO1xuICB9XG59XG5cbi8qKiDmm7TmlrDkvqfovrnmoI/kuK3lvZPliY3ooqvngrnlh7vnmoTnm67lvZXoioLngrnpq5jkuq7nirbmgIHjgIIgKi9cbmZ1bmN0aW9uIG1hcmtBY3RpdmVOb2RlKGJ1dHRvbjogSFRNTEJ1dHRvbkVsZW1lbnQpIHtcbiAgY29uc3Qgcm9vdCA9IGJ1dHRvbi5nZXRSb290Tm9kZSgpO1xuXG4gIGlmICghKHJvb3QgaW5zdGFuY2VvZiBTaGFkb3dSb290KSkge1xuICAgIHJldHVybjtcbiAgfVxuXG4gIHJvb3QucXVlcnlTZWxlY3RvckFsbChcIi50cmVlLW5vZGUtYnV0dG9uLmlzLWFjdGl2ZVwiKS5mb3JFYWNoKChhY3RpdmVCdXR0b24pID0+IHtcbiAgICBhY3RpdmVCdXR0b24uY2xhc3NMaXN0LnJlbW92ZShcImlzLWFjdGl2ZVwiKTtcbiAgfSk7XG4gIGJ1dHRvbi5jbGFzc0xpc3QuYWRkKFwiaXMtYWN0aXZlXCIpO1xufVxuIiwiaW1wb3J0IHsgY3JlYXRlU2lkZWJhciB9IGZyb20gXCIuLi9zcmMvdWkvc2lkZWJhclwiO1xuXG5leHBvcnQgZGVmYXVsdCBkZWZpbmVDb250ZW50U2NyaXB0KHtcbiAgbWF0Y2hlczogW1xuICAgIFwiaHR0cHM6Ly93d3cuZG91YmFvLmNvbS8qXCIsXG4gICAgXCJodHRwczovL2NoYXRncHQuY29tLypcIixcbiAgICBcImh0dHBzOi8vY2hhdC5vcGVuYWkuY29tLypcIlxuICBdLFxuICAvKiog5ZCv5Yqo5YaF5a656ISa5pys77yM5bm25oqK55uu5b2V5L6n6L655qCP5oyC6L295Yiw5b2T5YmN6aG16Z2i44CCICovXG4gIG1haW4oKSB7XG4gICAgY29uc29sZS5sb2coXCJbQUkgQ2F0YWxvZ3VlXSBjb250ZW50IHNjcmlwdCBib290XCIsIHtcbiAgICAgIGhyZWY6IHdpbmRvdy5sb2NhdGlvbi5ocmVmXG4gICAgfSk7XG4gICAgY3JlYXRlU2lkZWJhcigpO1xuICB9XG59KTtcbiIsIi8vI3JlZ2lvbiBzcmMvdXRpbHMvaW50ZXJuYWwvbG9nZ2VyLnRzXG5mdW5jdGlvbiBwcmludChtZXRob2QsIC4uLmFyZ3MpIHtcblx0aWYgKGltcG9ydC5tZXRhLmVudi5NT0RFID09PSBcInByb2R1Y3Rpb25cIikgcmV0dXJuO1xuXHRpZiAodHlwZW9mIGFyZ3NbMF0gPT09IFwic3RyaW5nXCIpIG1ldGhvZChgW3d4dF0gJHthcmdzLnNoaWZ0KCl9YCwgLi4uYXJncyk7XG5cdGVsc2UgbWV0aG9kKFwiW3d4dF1cIiwgLi4uYXJncyk7XG59XG4vKiogV3JhcHBlciBhcm91bmQgYGNvbnNvbGVgIHdpdGggYSBcIlt3eHRdXCIgcHJlZml4ICovXG5jb25zdCBsb2dnZXIgPSB7XG5cdGRlYnVnOiAoLi4uYXJncykgPT4gcHJpbnQoY29uc29sZS5kZWJ1ZywgLi4uYXJncyksXG5cdGxvZzogKC4uLmFyZ3MpID0+IHByaW50KGNvbnNvbGUubG9nLCAuLi5hcmdzKSxcblx0d2FybjogKC4uLmFyZ3MpID0+IHByaW50KGNvbnNvbGUud2FybiwgLi4uYXJncyksXG5cdGVycm9yOiAoLi4uYXJncykgPT4gcHJpbnQoY29uc29sZS5lcnJvciwgLi4uYXJncylcbn07XG4vLyNlbmRyZWdpb25cbmV4cG9ydCB7IGxvZ2dlciB9O1xuIiwiLy8gI3JlZ2lvbiBzbmlwcGV0XG5leHBvcnQgY29uc3QgYnJvd3NlciA9IGdsb2JhbFRoaXMuYnJvd3Nlcj8ucnVudGltZT8uaWRcbiAgPyBnbG9iYWxUaGlzLmJyb3dzZXJcbiAgOiBnbG9iYWxUaGlzLmNocm9tZTtcbi8vICNlbmRyZWdpb24gc25pcHBldFxuIiwiaW1wb3J0IHsgYnJvd3NlciBhcyBicm93c2VyJDEgfSBmcm9tIFwiQHd4dC1kZXYvYnJvd3NlclwiO1xuLy8jcmVnaW9uIHNyYy9icm93c2VyLnRzXG4vKipcbiogQ29udGFpbnMgdGhlIGBicm93c2VyYCBleHBvcnQgd2hpY2ggeW91IHNob3VsZCB1c2UgdG8gYWNjZXNzIHRoZSBleHRlbnNpb25cbiogQVBJcyBpbiB5b3VyIHByb2plY3Q6XG4qXG4qIGBgYHRzXG4qIGltcG9ydCB7IGJyb3dzZXIgfSBmcm9tICd3eHQvYnJvd3Nlcic7XG4qXG4qIGJyb3dzZXIucnVudGltZS5vbkluc3RhbGxlZC5hZGRMaXN0ZW5lcigoKSA9PiB7XG4qICAgLy8gLi4uXG4qIH0pO1xuKiBgYGBcbipcbiogQG1vZHVsZSB3eHQvYnJvd3NlclxuKi9cbmNvbnN0IGJyb3dzZXIgPSBicm93c2VyJDE7XG4vLyNlbmRyZWdpb25cbmV4cG9ydCB7IGJyb3dzZXIgfTtcbiIsImltcG9ydCB7IGJyb3dzZXIgfSBmcm9tIFwid3h0L2Jyb3dzZXJcIjtcbi8vI3JlZ2lvbiBzcmMvdXRpbHMvaW50ZXJuYWwvY3VzdG9tLWV2ZW50cy50c1xudmFyIFd4dExvY2F0aW9uQ2hhbmdlRXZlbnQgPSBjbGFzcyBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50IGV4dGVuZHMgRXZlbnQge1xuXHRzdGF0aWMgRVZFTlRfTkFNRSA9IGdldFVuaXF1ZUV2ZW50TmFtZShcInd4dDpsb2NhdGlvbmNoYW5nZVwiKTtcblx0Y29uc3RydWN0b3IobmV3VXJsLCBvbGRVcmwpIHtcblx0XHRzdXBlcihXeHRMb2NhdGlvbkNoYW5nZUV2ZW50LkVWRU5UX05BTUUsIHt9KTtcblx0XHR0aGlzLm5ld1VybCA9IG5ld1VybDtcblx0XHR0aGlzLm9sZFVybCA9IG9sZFVybDtcblx0fVxufTtcbi8qKlxuKiBSZXR1cm5zIGFuIGV2ZW50IG5hbWUgdW5pcXVlIHRvIHRoZSBleHRlbnNpb24gYW5kIGNvbnRlbnQgc2NyaXB0IHRoYXQnc1xuKiBydW5uaW5nLlxuKi9cbmZ1bmN0aW9uIGdldFVuaXF1ZUV2ZW50TmFtZShldmVudE5hbWUpIHtcblx0cmV0dXJuIGAke2Jyb3dzZXI/LnJ1bnRpbWU/LmlkfToke2ltcG9ydC5tZXRhLmVudi5FTlRSWVBPSU5UfToke2V2ZW50TmFtZX1gO1xufVxuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50LCBnZXRVbmlxdWVFdmVudE5hbWUgfTtcbiIsImltcG9ydCB7IFd4dExvY2F0aW9uQ2hhbmdlRXZlbnQgfSBmcm9tIFwiLi9jdXN0b20tZXZlbnRzLm1qc1wiO1xuLy8jcmVnaW9uIHNyYy91dGlscy9pbnRlcm5hbC9sb2NhdGlvbi13YXRjaGVyLnRzXG5jb25zdCBzdXBwb3J0c05hdmlnYXRpb25BcGkgPSB0eXBlb2YgZ2xvYmFsVGhpcy5uYXZpZ2F0aW9uPy5hZGRFdmVudExpc3RlbmVyID09PSBcImZ1bmN0aW9uXCI7XG4vKipcbiogQ3JlYXRlIGEgdXRpbCB0aGF0IHdhdGNoZXMgZm9yIFVSTCBjaGFuZ2VzLCBkaXNwYXRjaGluZyB0aGUgY3VzdG9tIGV2ZW50IHdoZW5cbiogZGV0ZWN0ZWQuIFN0b3BzIHdhdGNoaW5nIHdoZW4gY29udGVudCBzY3JpcHQgaXMgaW52YWxpZGF0ZWQuIFVzZXMgTmF2aWdhdGlvblxuKiBBUEkgd2hlbiBhdmFpbGFibGUsIG90aGVyd2lzZSBmYWxscyBiYWNrIHRvIHBvbGxpbmcuXG4qL1xuZnVuY3Rpb24gY3JlYXRlTG9jYXRpb25XYXRjaGVyKGN0eCkge1xuXHRsZXQgbGFzdFVybDtcblx0bGV0IHdhdGNoaW5nID0gZmFsc2U7XG5cdHJldHVybiB7IHJ1bigpIHtcblx0XHRpZiAod2F0Y2hpbmcpIHJldHVybjtcblx0XHR3YXRjaGluZyA9IHRydWU7XG5cdFx0bGFzdFVybCA9IG5ldyBVUkwobG9jYXRpb24uaHJlZik7XG5cdFx0aWYgKHN1cHBvcnRzTmF2aWdhdGlvbkFwaSkgZ2xvYmFsVGhpcy5uYXZpZ2F0aW9uLmFkZEV2ZW50TGlzdGVuZXIoXCJuYXZpZ2F0ZVwiLCAoZXZlbnQpID0+IHtcblx0XHRcdGNvbnN0IG5ld1VybCA9IG5ldyBVUkwoZXZlbnQuZGVzdGluYXRpb24udXJsKTtcblx0XHRcdGlmIChuZXdVcmwuaHJlZiA9PT0gbGFzdFVybC5ocmVmKSByZXR1cm47XG5cdFx0XHR3aW5kb3cuZGlzcGF0Y2hFdmVudChuZXcgV3h0TG9jYXRpb25DaGFuZ2VFdmVudChuZXdVcmwsIGxhc3RVcmwpKTtcblx0XHRcdGxhc3RVcmwgPSBuZXdVcmw7XG5cdFx0fSwgeyBzaWduYWw6IGN0eC5zaWduYWwgfSk7XG5cdFx0ZWxzZSBjdHguc2V0SW50ZXJ2YWwoKCkgPT4ge1xuXHRcdFx0Y29uc3QgbmV3VXJsID0gbmV3IFVSTChsb2NhdGlvbi5ocmVmKTtcblx0XHRcdGlmIChuZXdVcmwuaHJlZiAhPT0gbGFzdFVybC5ocmVmKSB7XG5cdFx0XHRcdHdpbmRvdy5kaXNwYXRjaEV2ZW50KG5ldyBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50KG5ld1VybCwgbGFzdFVybCkpO1xuXHRcdFx0XHRsYXN0VXJsID0gbmV3VXJsO1xuXHRcdFx0fVxuXHRcdH0sIDFlMyk7XG5cdH0gfTtcbn1cbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgY3JlYXRlTG9jYXRpb25XYXRjaGVyIH07XG4iLCJpbXBvcnQgeyBsb2dnZXIgfSBmcm9tIFwiLi9pbnRlcm5hbC9sb2dnZXIubWpzXCI7XG5pbXBvcnQgeyBnZXRVbmlxdWVFdmVudE5hbWUgfSBmcm9tIFwiLi9pbnRlcm5hbC9jdXN0b20tZXZlbnRzLm1qc1wiO1xuaW1wb3J0IHsgY3JlYXRlTG9jYXRpb25XYXRjaGVyIH0gZnJvbSBcIi4vaW50ZXJuYWwvbG9jYXRpb24td2F0Y2hlci5tanNcIjtcbmltcG9ydCB7IGJyb3dzZXIgfSBmcm9tIFwid3h0L2Jyb3dzZXJcIjtcbi8vI3JlZ2lvbiBzcmMvdXRpbHMvY29udGVudC1zY3JpcHQtY29udGV4dC50c1xuLyoqXG4qIEltcGxlbWVudHNcbiogW2BBYm9ydENvbnRyb2xsZXJgXShodHRwczovL2RldmVsb3Blci5tb3ppbGxhLm9yZy9lbi1VUy9kb2NzL1dlYi9BUEkvQWJvcnRDb250cm9sbGVyKS5cbiogVXNlZCB0byBkZXRlY3QgYW5kIHN0b3AgY29udGVudCBzY3JpcHQgY29kZSB3aGVuIHRoZSBzY3JpcHQgaXMgaW52YWxpZGF0ZWQuXG4qXG4qIEl0IGFsc28gcHJvdmlkZXMgc2V2ZXJhbCB1dGlsaXRpZXMgbGlrZSBgY3R4LnNldFRpbWVvdXRgIGFuZFxuKiBgY3R4LnNldEludGVydmFsYCB0aGF0IHNob3VsZCBiZSB1c2VkIGluIGNvbnRlbnQgc2NyaXB0cyBpbnN0ZWFkIG9mXG4qIGB3aW5kb3cuc2V0VGltZW91dGAgb3IgYHdpbmRvdy5zZXRJbnRlcnZhbGAuXG4qXG4qIFRvIGNyZWF0ZSBjb250ZXh0IGZvciB0ZXN0aW5nLCB5b3UgY2FuIHVzZSB0aGUgY2xhc3MncyBjb25zdHJ1Y3RvcjpcbipcbiogYGBgdHNcbiogaW1wb3J0IHsgQ29udGVudFNjcmlwdENvbnRleHQgfSBmcm9tICd3eHQvdXRpbHMvY29udGVudC1zY3JpcHRzLWNvbnRleHQnO1xuKlxuKiB0ZXN0KCdzdG9yYWdlIGxpc3RlbmVyIHNob3VsZCBiZSByZW1vdmVkIHdoZW4gY29udGV4dCBpcyBpbnZhbGlkYXRlZCcsICgpID0+IHtcbiogICBjb25zdCBjdHggPSBuZXcgQ29udGVudFNjcmlwdENvbnRleHQoJ3Rlc3QnKTtcbiogICBjb25zdCBpdGVtID0gc3RvcmFnZS5kZWZpbmVJdGVtKCdsb2NhbDpjb3VudCcsIHsgZGVmYXVsdFZhbHVlOiAwIH0pO1xuKiAgIGNvbnN0IHdhdGNoZXIgPSB2aS5mbigpO1xuKlxuKiAgIGNvbnN0IHVud2F0Y2ggPSBpdGVtLndhdGNoKHdhdGNoZXIpO1xuKiAgIGN0eC5vbkludmFsaWRhdGVkKHVud2F0Y2gpOyAvLyBMaXN0ZW4gZm9yIGludmFsaWRhdGUgaGVyZVxuKlxuKiAgIGF3YWl0IGl0ZW0uc2V0VmFsdWUoMSk7XG4qICAgZXhwZWN0KHdhdGNoZXIpLnRvQmVDYWxsZWRUaW1lcygxKTtcbiogICBleHBlY3Qod2F0Y2hlcikudG9CZUNhbGxlZFdpdGgoMSwgMCk7XG4qXG4qICAgY3R4Lm5vdGlmeUludmFsaWRhdGVkKCk7IC8vIFVzZSB0aGlzIGZ1bmN0aW9uIHRvIGludmFsaWRhdGUgdGhlIGNvbnRleHRcbiogICBhd2FpdCBpdGVtLnNldFZhbHVlKDIpO1xuKiAgIGV4cGVjdCh3YXRjaGVyKS50b0JlQ2FsbGVkVGltZXMoMSk7XG4qIH0pO1xuKiBgYGBcbiovXG52YXIgQ29udGVudFNjcmlwdENvbnRleHQgPSBjbGFzcyBDb250ZW50U2NyaXB0Q29udGV4dCB7XG5cdHN0YXRpYyBTQ1JJUFRfU1RBUlRFRF9NRVNTQUdFX1RZUEUgPSBnZXRVbmlxdWVFdmVudE5hbWUoXCJ3eHQ6Y29udGVudC1zY3JpcHQtc3RhcnRlZFwiKTtcblx0aWQ7XG5cdGFib3J0Q29udHJvbGxlcjtcblx0bG9jYXRpb25XYXRjaGVyID0gY3JlYXRlTG9jYXRpb25XYXRjaGVyKHRoaXMpO1xuXHRjb25zdHJ1Y3Rvcihjb250ZW50U2NyaXB0TmFtZSwgb3B0aW9ucykge1xuXHRcdHRoaXMuY29udGVudFNjcmlwdE5hbWUgPSBjb250ZW50U2NyaXB0TmFtZTtcblx0XHR0aGlzLm9wdGlvbnMgPSBvcHRpb25zO1xuXHRcdHRoaXMuaWQgPSBNYXRoLnJhbmRvbSgpLnRvU3RyaW5nKDM2KS5zbGljZSgyKTtcblx0XHR0aGlzLmFib3J0Q29udHJvbGxlciA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcblx0XHR0aGlzLnN0b3BPbGRTY3JpcHRzKCk7XG5cdFx0dGhpcy5saXN0ZW5Gb3JOZXdlclNjcmlwdHMoKTtcblx0fVxuXHRnZXQgc2lnbmFsKCkge1xuXHRcdHJldHVybiB0aGlzLmFib3J0Q29udHJvbGxlci5zaWduYWw7XG5cdH1cblx0YWJvcnQocmVhc29uKSB7XG5cdFx0cmV0dXJuIHRoaXMuYWJvcnRDb250cm9sbGVyLmFib3J0KHJlYXNvbik7XG5cdH1cblx0Z2V0IGlzSW52YWxpZCgpIHtcblx0XHRpZiAoYnJvd3Nlci5ydW50aW1lPy5pZCA9PSBudWxsKSB0aGlzLm5vdGlmeUludmFsaWRhdGVkKCk7XG5cdFx0cmV0dXJuIHRoaXMuc2lnbmFsLmFib3J0ZWQ7XG5cdH1cblx0Z2V0IGlzVmFsaWQoKSB7XG5cdFx0cmV0dXJuICF0aGlzLmlzSW52YWxpZDtcblx0fVxuXHQvKipcblx0KiBBZGQgYSBsaXN0ZW5lciB0aGF0IGlzIGNhbGxlZCB3aGVuIHRoZSBjb250ZW50IHNjcmlwdCdzIGNvbnRleHQgaXNcblx0KiBpbnZhbGlkYXRlZC5cblx0KlxuXHQqIEBleGFtcGxlXG5cdCogICBicm93c2VyLnJ1bnRpbWUub25NZXNzYWdlLmFkZExpc3RlbmVyKGNiKTtcblx0KiAgIGNvbnN0IHJlbW92ZUludmFsaWRhdGVkTGlzdGVuZXIgPSBjdHgub25JbnZhbGlkYXRlZCgoKSA9PiB7XG5cdCogICAgIGJyb3dzZXIucnVudGltZS5vbk1lc3NhZ2UucmVtb3ZlTGlzdGVuZXIoY2IpO1xuXHQqICAgfSk7XG5cdCogICAvLyAuLi5cblx0KiAgIHJlbW92ZUludmFsaWRhdGVkTGlzdGVuZXIoKTtcblx0KlxuXHQqIEByZXR1cm5zIEEgZnVuY3Rpb24gdG8gcmVtb3ZlIHRoZSBsaXN0ZW5lci5cblx0Ki9cblx0b25JbnZhbGlkYXRlZChjYikge1xuXHRcdHRoaXMuc2lnbmFsLmFkZEV2ZW50TGlzdGVuZXIoXCJhYm9ydFwiLCBjYik7XG5cdFx0cmV0dXJuICgpID0+IHRoaXMuc2lnbmFsLnJlbW92ZUV2ZW50TGlzdGVuZXIoXCJhYm9ydFwiLCBjYik7XG5cdH1cblx0LyoqXG5cdCogUmV0dXJuIGEgcHJvbWlzZSB0aGF0IG5ldmVyIHJlc29sdmVzLiBVc2VmdWwgaWYgeW91IGhhdmUgYW4gYXN5bmMgZnVuY3Rpb25cblx0KiB0aGF0IHNob3VsZG4ndCBydW4gYWZ0ZXIgdGhlIGNvbnRleHQgaXMgZXhwaXJlZC5cblx0KlxuXHQqIEBleGFtcGxlXG5cdCogICBjb25zdCBnZXRWYWx1ZUZyb21TdG9yYWdlID0gYXN5bmMgKCkgPT4ge1xuXHQqICAgICBpZiAoY3R4LmlzSW52YWxpZCkgcmV0dXJuIGN0eC5ibG9jaygpO1xuXHQqXG5cdCogICAgIC8vIC4uLlxuXHQqICAgfTtcblx0Ki9cblx0YmxvY2soKSB7XG5cdFx0cmV0dXJuIG5ldyBQcm9taXNlKCgpID0+IHt9KTtcblx0fVxuXHQvKipcblx0KiBXcmFwcGVyIGFyb3VuZCBgd2luZG93LnNldEludGVydmFsYCB0aGF0IGF1dG9tYXRpY2FsbHkgY2xlYXJzIHRoZSBpbnRlcnZhbFxuXHQqIHdoZW4gaW52YWxpZGF0ZWQuXG5cdCpcblx0KiBJbnRlcnZhbHMgY2FuIGJlIGNsZWFyZWQgYnkgY2FsbGluZyB0aGUgbm9ybWFsIGBjbGVhckludGVydmFsYCBmdW5jdGlvbi5cblx0Ki9cblx0c2V0SW50ZXJ2YWwoaGFuZGxlciwgdGltZW91dCkge1xuXHRcdGNvbnN0IGlkID0gc2V0SW50ZXJ2YWwoKCkgPT4ge1xuXHRcdFx0aWYgKHRoaXMuaXNWYWxpZCkgaGFuZGxlcigpO1xuXHRcdH0sIHRpbWVvdXQpO1xuXHRcdHRoaXMub25JbnZhbGlkYXRlZCgoKSA9PiBjbGVhckludGVydmFsKGlkKSk7XG5cdFx0cmV0dXJuIGlkO1xuXHR9XG5cdC8qKlxuXHQqIFdyYXBwZXIgYXJvdW5kIGB3aW5kb3cuc2V0VGltZW91dGAgdGhhdCBhdXRvbWF0aWNhbGx5IGNsZWFycyB0aGUgaW50ZXJ2YWxcblx0KiB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogVGltZW91dHMgY2FuIGJlIGNsZWFyZWQgYnkgY2FsbGluZyB0aGUgbm9ybWFsIGBzZXRUaW1lb3V0YCBmdW5jdGlvbi5cblx0Ki9cblx0c2V0VGltZW91dChoYW5kbGVyLCB0aW1lb3V0KSB7XG5cdFx0Y29uc3QgaWQgPSBzZXRUaW1lb3V0KCgpID0+IHtcblx0XHRcdGlmICh0aGlzLmlzVmFsaWQpIGhhbmRsZXIoKTtcblx0XHR9LCB0aW1lb3V0KTtcblx0XHR0aGlzLm9uSW52YWxpZGF0ZWQoKCkgPT4gY2xlYXJUaW1lb3V0KGlkKSk7XG5cdFx0cmV0dXJuIGlkO1xuXHR9XG5cdC8qKlxuXHQqIFdyYXBwZXIgYXJvdW5kIGB3aW5kb3cucmVxdWVzdEFuaW1hdGlvbkZyYW1lYCB0aGF0IGF1dG9tYXRpY2FsbHkgY2FuY2Vsc1xuXHQqIHRoZSByZXF1ZXN0IHdoZW4gaW52YWxpZGF0ZWQuXG5cdCpcblx0KiBDYWxsYmFja3MgY2FuIGJlIGNhbmNlbGVkIGJ5IGNhbGxpbmcgdGhlIG5vcm1hbCBgY2FuY2VsQW5pbWF0aW9uRnJhbWVgXG5cdCogZnVuY3Rpb24uXG5cdCovXG5cdHJlcXVlc3RBbmltYXRpb25GcmFtZShjYWxsYmFjaykge1xuXHRcdGNvbnN0IGlkID0gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKCguLi5hcmdzKSA9PiB7XG5cdFx0XHRpZiAodGhpcy5pc1ZhbGlkKSBjYWxsYmFjayguLi5hcmdzKTtcblx0XHR9KTtcblx0XHR0aGlzLm9uSW52YWxpZGF0ZWQoKCkgPT4gY2FuY2VsQW5pbWF0aW9uRnJhbWUoaWQpKTtcblx0XHRyZXR1cm4gaWQ7XG5cdH1cblx0LyoqXG5cdCogV3JhcHBlciBhcm91bmQgYHdpbmRvdy5yZXF1ZXN0SWRsZUNhbGxiYWNrYCB0aGF0IGF1dG9tYXRpY2FsbHkgY2FuY2VscyB0aGVcblx0KiByZXF1ZXN0IHdoZW4gaW52YWxpZGF0ZWQuXG5cdCpcblx0KiBDYWxsYmFja3MgY2FuIGJlIGNhbmNlbGVkIGJ5IGNhbGxpbmcgdGhlIG5vcm1hbCBgY2FuY2VsSWRsZUNhbGxiYWNrYFxuXHQqIGZ1bmN0aW9uLlxuXHQqL1xuXHRyZXF1ZXN0SWRsZUNhbGxiYWNrKGNhbGxiYWNrLCBvcHRpb25zKSB7XG5cdFx0Y29uc3QgaWQgPSByZXF1ZXN0SWRsZUNhbGxiYWNrKCguLi5hcmdzKSA9PiB7XG5cdFx0XHRpZiAoIXRoaXMuc2lnbmFsLmFib3J0ZWQpIGNhbGxiYWNrKC4uLmFyZ3MpO1xuXHRcdH0sIG9wdGlvbnMpO1xuXHRcdHRoaXMub25JbnZhbGlkYXRlZCgoKSA9PiBjYW5jZWxJZGxlQ2FsbGJhY2soaWQpKTtcblx0XHRyZXR1cm4gaWQ7XG5cdH1cblx0YWRkRXZlbnRMaXN0ZW5lcih0YXJnZXQsIHR5cGUsIGhhbmRsZXIsIG9wdGlvbnMpIHtcblx0XHRpZiAodHlwZSA9PT0gXCJ3eHQ6bG9jYXRpb25jaGFuZ2VcIikge1xuXHRcdFx0aWYgKHRoaXMuaXNWYWxpZCkgdGhpcy5sb2NhdGlvbldhdGNoZXIucnVuKCk7XG5cdFx0fVxuXHRcdHRhcmdldC5hZGRFdmVudExpc3RlbmVyPy4odHlwZS5zdGFydHNXaXRoKFwid3h0OlwiKSA/IGdldFVuaXF1ZUV2ZW50TmFtZSh0eXBlKSA6IHR5cGUsIGhhbmRsZXIsIHtcblx0XHRcdC4uLm9wdGlvbnMsXG5cdFx0XHRzaWduYWw6IHRoaXMuc2lnbmFsXG5cdFx0fSk7XG5cdH1cblx0LyoqXG5cdCogQGludGVybmFsXG5cdCogQWJvcnQgdGhlIGFib3J0IGNvbnRyb2xsZXIgYW5kIGV4ZWN1dGUgYWxsIGBvbkludmFsaWRhdGVkYCBsaXN0ZW5lcnMuXG5cdCovXG5cdG5vdGlmeUludmFsaWRhdGVkKCkge1xuXHRcdHRoaXMuYWJvcnQoXCJDb250ZW50IHNjcmlwdCBjb250ZXh0IGludmFsaWRhdGVkXCIpO1xuXHRcdGxvZ2dlci5kZWJ1ZyhgQ29udGVudCBzY3JpcHQgXCIke3RoaXMuY29udGVudFNjcmlwdE5hbWV9XCIgY29udGV4dCBpbnZhbGlkYXRlZGApO1xuXHR9XG5cdHN0b3BPbGRTY3JpcHRzKCkge1xuXHRcdGRvY3VtZW50LmRpc3BhdGNoRXZlbnQobmV3IEN1c3RvbUV2ZW50KENvbnRlbnRTY3JpcHRDb250ZXh0LlNDUklQVF9TVEFSVEVEX01FU1NBR0VfVFlQRSwgeyBkZXRhaWw6IHtcblx0XHRcdGNvbnRlbnRTY3JpcHROYW1lOiB0aGlzLmNvbnRlbnRTY3JpcHROYW1lLFxuXHRcdFx0bWVzc2FnZUlkOiB0aGlzLmlkXG5cdFx0fSB9KSk7XG5cdFx0aWYgKCF0aGlzLm9wdGlvbnM/Lm5vU2NyaXB0U3RhcnRlZFBvc3RNZXNzYWdlKSB3aW5kb3cucG9zdE1lc3NhZ2Uoe1xuXHRcdFx0dHlwZTogQ29udGVudFNjcmlwdENvbnRleHQuU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFLFxuXHRcdFx0Y29udGVudFNjcmlwdE5hbWU6IHRoaXMuY29udGVudFNjcmlwdE5hbWUsXG5cdFx0XHRtZXNzYWdlSWQ6IHRoaXMuaWRcblx0XHR9LCBcIipcIik7XG5cdH1cblx0dmVyaWZ5U2NyaXB0U3RhcnRlZEV2ZW50KGV2ZW50KSB7XG5cdFx0Y29uc3QgaXNTYW1lQ29udGVudFNjcmlwdCA9IGV2ZW50LmRldGFpbD8uY29udGVudFNjcmlwdE5hbWUgPT09IHRoaXMuY29udGVudFNjcmlwdE5hbWU7XG5cdFx0Y29uc3QgaXNGcm9tU2VsZiA9IGV2ZW50LmRldGFpbD8ubWVzc2FnZUlkID09PSB0aGlzLmlkO1xuXHRcdHJldHVybiBpc1NhbWVDb250ZW50U2NyaXB0ICYmICFpc0Zyb21TZWxmO1xuXHR9XG5cdGxpc3RlbkZvck5ld2VyU2NyaXB0cygpIHtcblx0XHRjb25zdCBjYiA9IChldmVudCkgPT4ge1xuXHRcdFx0aWYgKCEoZXZlbnQgaW5zdGFuY2VvZiBDdXN0b21FdmVudCkgfHwgIXRoaXMudmVyaWZ5U2NyaXB0U3RhcnRlZEV2ZW50KGV2ZW50KSkgcmV0dXJuO1xuXHRcdFx0dGhpcy5ub3RpZnlJbnZhbGlkYXRlZCgpO1xuXHRcdH07XG5cdFx0ZG9jdW1lbnQuYWRkRXZlbnRMaXN0ZW5lcihDb250ZW50U2NyaXB0Q29udGV4dC5TQ1JJUFRfU1RBUlRFRF9NRVNTQUdFX1RZUEUsIGNiKTtcblx0XHR0aGlzLm9uSW52YWxpZGF0ZWQoKCkgPT4gZG9jdW1lbnQucmVtb3ZlRXZlbnRMaXN0ZW5lcihDb250ZW50U2NyaXB0Q29udGV4dC5TQ1JJUFRfU1RBUlRFRF9NRVNTQUdFX1RZUEUsIGNiKSk7XG5cdH1cbn07XG4vLyNlbmRyZWdpb25cbmV4cG9ydCB7IENvbnRlbnRTY3JpcHRDb250ZXh0IH07XG4iXSwieF9nb29nbGVfaWdub3JlTGlzdCI6WzAsNiw3LDgsOSwxNCwxNSwxNiwxNywxOCwxOV0sIm1hcHBpbmdzIjoiOztDQUNBLFNBQVMsb0JBQW9CLFlBQVk7RUFDeEMsT0FBTztDQUNSOzs7O0NDV0EsU0FBZ0IsbUJBQW1CLE9BQTZDO0VBQzlFLE1BQU0sY0FBYyxDQUFDLEdBQUcsS0FBSyxDQUFDLENBQUMsS0FBSyxnQkFBZ0I7RUFDcEQsTUFBTSwyQkFBVyxJQUFJLElBQStCO0VBQ3BELE1BQU0scUNBQXFCLElBQUksSUFBd0M7RUFDdkUsTUFBTSxZQUFzQixDQUFDO0VBQzdCLE1BQU0sV0FBcUIsQ0FBQztFQUU1QixLQUFLLE1BQU0sUUFBUSxhQUNqQixTQUFTLElBQUksS0FBSyxJQUFJO0dBQ3BCLEdBQUc7R0FDSCxVQUFVLENBQUM7R0FDWCxPQUFPO0VBQ1QsQ0FBQztFQUdILEtBQUssTUFBTSxRQUFRLFNBQVMsT0FBTyxHQUFHO0dBQ3BDLElBQUksV0FBVyxLQUFLO0dBRXBCLElBQUksWUFBWSxDQUFDLFNBQVMsSUFBSSxRQUFRLEdBQUc7SUFDdkMsVUFBVSxLQUFLLEtBQUssRUFBRTtJQUN0QixXQUFXO0dBQ2I7R0FFQSxJQUFJLFlBQVksYUFBYSxLQUFLLElBQUksVUFBVSxRQUFRLEdBQUc7SUFDekQsU0FBUyxLQUFLLEtBQUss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