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
	async function upsertConversation(record) {
		const existing = await getConversation(record.platform, record.conversationId);
		await storage.setItem(getConversationKey(record.platform, record.conversationId), {
			...record,
			createdAt: existing?.createdAt ?? record.createdAt,
			updatedAt: record.updatedAt
		});
	}
	async function getConversation(platform, conversationId) {
		return storage.getItem(getConversationKey(platform, conversationId));
	}
	async function getConversationNodes(platform, conversationId) {
		return await storage.getItem(getNodesKey(platform, conversationId)) ?? [];
	}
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
	function getConversationKey(platform, conversationId) {
		return `local:conversation:${platform}:${conversationId}`;
	}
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
	function startDoubaoCatalogue({ onNodesChange }) {
		const state = createDoubaoCatalogueState(onNodesChange);
		state.start();
		return { disconnect() {
			state.stop();
		} };
	}
	function createDoubaoCatalogueState(onNodesChange) {
		let currentConversationId = null;
		let pendingFollowUp = null;
		let pendingUserMessage = null;
		let isScanning = false;
		const observer = new MutationObserver(() => {
			scan();
		});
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
		function stop() {
			debug("stop controller");
			document.removeEventListener("click", handleClick, true);
			observer.disconnect();
		}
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
		function handleClick(event) {
			const target = event.target;
			if (!(target instanceof HTMLElement)) return;
			const button = target.closest("button");
			if (!button || button.textContent?.trim() !== "追问") return;
			debug("follow-up button clicked", { text: button.textContent?.trim() });
			captureFollowUpFromButton(button);
		}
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
		function consumeValidPendingFollowUp(conversationId) {
			if (!pendingFollowUp) return null;
			const followUp = pendingFollowUp.conversationId === conversationId && Date.now() - pendingFollowUp.createdAt <= FOLLOW_UP_TTL_MS ? pendingFollowUp : null;
			pendingFollowUp = null;
			return followUp;
		}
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
		function resetPendingState() {
			pendingFollowUp = null;
			pendingUserMessage = null;
		}
		return {
			start,
			stop
		};
	}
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
	function isAssistantAfterUserStable(userMessage) {
		const assistantMessage = findNextMessageElement(userMessage);
		if (!assistantMessage) {
			debug("no assistant message after pending user message");
			return false;
		}
		return hasRegenerateButton(assistantMessage) || hasFollowUpButton(assistantMessage) || hasActionButtonCluster(assistantMessage) || hasStableActionNearMessage(assistantMessage);
	}
	function findNextMessageElement(message) {
		const messages = getDoubaoMessageElements();
		const messageIndex = messages.indexOf(message);
		if (messageIndex < 0) return null;
		return messages[messageIndex + 1] ?? null;
	}
	function findAssistantMessageForFollowUpButton(button) {
		const closestMessage = button.closest("[data-message-id]");
		if (closestMessage && !isDoubaoUserMessageElement(closestMessage)) return closestMessage;
		return findNearestAssistantMessageByPosition(button);
	}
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
	function hasRegenerateButton(element) {
		const didMatch = getButtonAccessibleTexts(element).some((text) => text.includes("重新生成"));
		if (didMatch) debug("stable assistant matched regenerate button");
		return didMatch;
	}
	function hasFollowUpButton(element) {
		const didMatch = getButtonAccessibleTexts(element).some((text) => text === "追问");
		if (didMatch) debug("stable assistant matched follow-up button");
		return didMatch;
	}
	function hasActionButtonCluster(element) {
		const buttons = getActionLikeButtons(element);
		const didMatch = buttons.length >= 3;
		if (didMatch) debug("stable assistant matched action button cluster", {
			buttonCount: buttons.length,
			texts: buttons.map(getButtonAccessibleText)
		});
		return didMatch;
	}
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
	function getActionLikeButtons(root) {
		return Array.from(root.querySelectorAll("button")).filter((button) => {
			if (button.closest(`#ai-catalogue-sidebar-host`)) return false;
			return button.dataset.dbxName === "button" || button.dataset.triggerType === "hover" || button.hasAttribute("data-disabled") || Boolean(getButtonAccessibleText(button));
		});
	}
	function getButtonAccessibleTexts(element) {
		return Array.from(element.querySelectorAll("button")).map(getButtonAccessibleText);
	}
	function getButtonAccessibleText(button) {
		return [
			button.getAttribute("aria-label"),
			button.getAttribute("title"),
			button.textContent
		].filter((value) => Boolean(value)).join(" ").trim();
	}
	function createNodeId(conversationId, sourceMessageId, order, textHash) {
		if (sourceMessageId) return `${PLATFORM}:${conversationId}:${sourceMessageId}`;
		return `${PLATFORM}:${conversationId}:${order}:${textHash.slice(0, 8)}`;
	}
	function isProvisionalConversationId(conversationId) {
		return conversationId === "local_id" || conversationId.startsWith("local_");
	}
	function wait(ms) {
		return new Promise((resolve) => window.setTimeout(resolve, ms));
	}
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
	function createSidebar() {
		if (document.getElementById(SIDEBAR_HOST_ID)) return;
		const host = document.createElement("div");
		host.id = SIDEBAR_HOST_ID;
		document.documentElement.append(host);
		const shadow = host.attachShadow({ mode: "open" });
		shadow.append(createStyle(), createShell());
		renderTree(shadow, []);
		startDoubaoCatalogue({ onNodesChange(nodes) {
			renderTree(shadow, nodes);
		} });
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
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJmaWxlIjoiY29udGVudC5qcyIsIm5hbWVzIjpbImJyb3dzZXIiLCJicm93c2VyIiwicHJpbnQiLCJsb2dnZXIiLCJicm93c2VyIl0sInNvdXJjZXMiOlsiLi4vLi4vLi4vbm9kZV9tb2R1bGVzL3d4dC9kaXN0L3V0aWxzL2RlZmluZS1jb250ZW50LXNjcmlwdC5tanMiLCIuLi8uLi8uLi9zcmMvY29yZS90cmVlLnRzIiwiLi4vLi4vLi4vc3JjL2NvcmUvYW5jaG9yLnRzIiwiLi4vLi4vLi4vc3JjL2NvcmUvdGV4dC50cyIsIi4uLy4uLy4uL3NyYy9jb3JlL2RvbS1sb2NhdG9yLnRzIiwiLi4vLi4vLi4vc3JjL2FkYXB0ZXJzL2RvdWJhby50cyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy9Ad3h0LWRldi9zdG9yYWdlL25vZGVfbW9kdWxlcy9Ad3h0LWRldi9icm93c2VyL3NyYy9pbmRleC5tanMiLCIuLi8uLi8uLi9ub2RlX21vZHVsZXMvYXN5bmMtbXV0ZXgvaW5kZXgubWpzIiwiLi4vLi4vLi4vbm9kZV9tb2R1bGVzL2RlcXVhbC9saXRlL2luZGV4Lm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy9Ad3h0LWRldi9zdG9yYWdlL2Rpc3QvaW5kZXgubWpzIiwiLi4vLi4vLi4vc3JjL2NvcmUvY2F0YWxvZ3VlLXN0b3JhZ2UudHMiLCIuLi8uLi8uLi9zcmMvYWRhcHRlcnMvZG91YmFvLWNhdGFsb2d1ZS50cyIsIi4uLy4uLy4uL3NyYy91aS9zaWRlYmFyLnRzIiwiLi4vLi4vLi4vZW50cnlwb2ludHMvY29udGVudC50cyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9pbnRlcm5hbC9sb2dnZXIubWpzIiwiLi4vLi4vLi4vbm9kZV9tb2R1bGVzL0B3eHQtZGV2L2Jyb3dzZXIvc3JjL2luZGV4Lm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC9icm93c2VyLm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9pbnRlcm5hbC9jdXN0b20tZXZlbnRzLm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9pbnRlcm5hbC9sb2NhdGlvbi13YXRjaGVyLm1qcyIsIi4uLy4uLy4uL25vZGVfbW9kdWxlcy93eHQvZGlzdC91dGlscy9jb250ZW50LXNjcmlwdC1jb250ZXh0Lm1qcyJdLCJzb3VyY2VzQ29udGVudCI6WyIvLyNyZWdpb24gc3JjL3V0aWxzL2RlZmluZS1jb250ZW50LXNjcmlwdC50c1xuZnVuY3Rpb24gZGVmaW5lQ29udGVudFNjcmlwdChkZWZpbml0aW9uKSB7XG5cdHJldHVybiBkZWZpbml0aW9uO1xufVxuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBkZWZpbmVDb250ZW50U2NyaXB0IH07XG4iLCJpbXBvcnQgdHlwZSB7IFRyZWVOb2RlIH0gZnJvbSBcIi4vdHlwZXNcIjtcblxuZXhwb3J0IGludGVyZmFjZSBEaXJlY3RvcnlUcmVlTm9kZSBleHRlbmRzIFRyZWVOb2RlIHtcbiAgY2hpbGRyZW46IERpcmVjdG9yeVRyZWVOb2RlW107XG4gIGRlcHRoOiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgQnVpbGREaXJlY3RvcnlUcmVlUmVzdWx0IHtcbiAgcm9vdHM6IERpcmVjdG9yeVRyZWVOb2RlW107XG4gIG9ycGhhbklkczogc3RyaW5nW107XG4gIGN5Y2xlSWRzOiBzdHJpbmdbXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGJ1aWxkRGlyZWN0b3J5VHJlZShub2RlczogVHJlZU5vZGVbXSk6IEJ1aWxkRGlyZWN0b3J5VHJlZVJlc3VsdCB7XG4gIGNvbnN0IHNvcnRlZE5vZGVzID0gWy4uLm5vZGVzXS5zb3J0KGNvbXBhcmVUcmVlTm9kZXMpO1xuICBjb25zdCBub2RlQnlJZCA9IG5ldyBNYXA8c3RyaW5nLCBEaXJlY3RvcnlUcmVlTm9kZT4oKTtcbiAgY29uc3QgY2hpbGRyZW5CeVBhcmVudElkID0gbmV3IE1hcDxzdHJpbmcgfCBudWxsLCBEaXJlY3RvcnlUcmVlTm9kZVtdPigpO1xuICBjb25zdCBvcnBoYW5JZHM6IHN0cmluZ1tdID0gW107XG4gIGNvbnN0IGN5Y2xlSWRzOiBzdHJpbmdbXSA9IFtdO1xuXG4gIGZvciAoY29uc3Qgbm9kZSBvZiBzb3J0ZWROb2Rlcykge1xuICAgIG5vZGVCeUlkLnNldChub2RlLmlkLCB7XG4gICAgICAuLi5ub2RlLFxuICAgICAgY2hpbGRyZW46IFtdLFxuICAgICAgZGVwdGg6IDBcbiAgICB9KTtcbiAgfVxuXG4gIGZvciAoY29uc3Qgbm9kZSBvZiBub2RlQnlJZC52YWx1ZXMoKSkge1xuICAgIGxldCBwYXJlbnRJZCA9IG5vZGUucGFyZW50SWQ7XG5cbiAgICBpZiAocGFyZW50SWQgJiYgIW5vZGVCeUlkLmhhcyhwYXJlbnRJZCkpIHtcbiAgICAgIG9ycGhhbklkcy5wdXNoKG5vZGUuaWQpO1xuICAgICAgcGFyZW50SWQgPSBudWxsO1xuICAgIH1cblxuICAgIGlmIChwYXJlbnRJZCAmJiBjcmVhdGVzQ3ljbGUobm9kZS5pZCwgcGFyZW50SWQsIG5vZGVCeUlkKSkge1xuICAgICAgY3ljbGVJZHMucHVzaChub2RlLmlkKTtcbiAgICAgIHBhcmVudElkID0gbnVsbDtcbiAgICB9XG5cbiAgICBjb25zdCBzaWJsaW5ncyA9IGNoaWxkcmVuQnlQYXJlbnRJZC5nZXQocGFyZW50SWQpID8/IFtdO1xuICAgIHNpYmxpbmdzLnB1c2gobm9kZSk7XG4gICAgY2hpbGRyZW5CeVBhcmVudElkLnNldChwYXJlbnRJZCwgc2libGluZ3MpO1xuICB9XG5cbiAgYXR0YWNoQ2hpbGRyZW4obnVsbCwgMCwgY2hpbGRyZW5CeVBhcmVudElkKTtcblxuICByZXR1cm4ge1xuICAgIHJvb3RzOiBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KG51bGwpID8/IFtdLFxuICAgIG9ycGhhbklkcyxcbiAgICBjeWNsZUlkc1xuICB9O1xufVxuXG5mdW5jdGlvbiBhdHRhY2hDaGlsZHJlbihcbiAgcGFyZW50SWQ6IHN0cmluZyB8IG51bGwsXG4gIGRlcHRoOiBudW1iZXIsXG4gIGNoaWxkcmVuQnlQYXJlbnRJZDogTWFwPHN0cmluZyB8IG51bGwsIERpcmVjdG9yeVRyZWVOb2RlW10+XG4pIHtcbiAgY29uc3QgY2hpbGRyZW4gPSBjaGlsZHJlbkJ5UGFyZW50SWQuZ2V0KHBhcmVudElkKSA/PyBbXTtcblxuICBmb3IgKGNvbnN0IGNoaWxkIG9mIGNoaWxkcmVuKSB7XG4gICAgY2hpbGQuZGVwdGggPSBkZXB0aDtcbiAgICBjaGlsZC5jaGlsZHJlbiA9IGNoaWxkcmVuQnlQYXJlbnRJZC5nZXQoY2hpbGQuaWQpID8/IFtdO1xuICAgIGF0dGFjaENoaWxkcmVuKGNoaWxkLmlkLCBkZXB0aCArIDEsIGNoaWxkcmVuQnlQYXJlbnRJZCk7XG4gIH1cbn1cblxuZnVuY3Rpb24gY3JlYXRlc0N5Y2xlKFxuICBub2RlSWQ6IHN0cmluZyxcbiAgcGFyZW50SWQ6IHN0cmluZyxcbiAgbm9kZUJ5SWQ6IE1hcDxzdHJpbmcsIERpcmVjdG9yeVRyZWVOb2RlPlxuKSB7XG4gIGxldCBjdXJyZW50UGFyZW50SWQ6IHN0cmluZyB8IG51bGwgPSBwYXJlbnRJZDtcbiAgY29uc3QgdmlzaXRlZCA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuXG4gIHdoaWxlIChjdXJyZW50UGFyZW50SWQpIHtcbiAgICBpZiAoY3VycmVudFBhcmVudElkID09PSBub2RlSWQpIHtcbiAgICAgIHJldHVybiB0cnVlO1xuICAgIH1cblxuICAgIGlmICh2aXNpdGVkLmhhcyhjdXJyZW50UGFyZW50SWQpKSB7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9XG5cbiAgICB2aXNpdGVkLmFkZChjdXJyZW50UGFyZW50SWQpO1xuICAgIGN1cnJlbnRQYXJlbnRJZCA9IG5vZGVCeUlkLmdldChjdXJyZW50UGFyZW50SWQpPy5wYXJlbnRJZCA/PyBudWxsO1xuICB9XG5cbiAgcmV0dXJuIGZhbHNlO1xufVxuXG5mdW5jdGlvbiBjb21wYXJlVHJlZU5vZGVzKGxlZnQ6IFRyZWVOb2RlLCByaWdodDogVHJlZU5vZGUpIHtcbiAgaWYgKGxlZnQub3JkZXIgIT09IHJpZ2h0Lm9yZGVyKSB7XG4gICAgcmV0dXJuIGxlZnQub3JkZXIgLSByaWdodC5vcmRlcjtcbiAgfVxuXG4gIHJldHVybiBsZWZ0LmNyZWF0ZWRBdCAtIHJpZ2h0LmNyZWF0ZWRBdDtcbn1cbiIsImNvbnN0IEFOQ0hPUl9BVFRSSUJVVEUgPSBcImRhdGEtYWktY2F0YWxvZ3VlLWFuY2hvclwiO1xuXG4vKiog5bCG6IqC54K5IGlkIOi9rOaIkOmAguWQiOaUvui/myBET00g5bGe5oCn5ZKMIENTUyDpgInmi6nlmajnmoTlronlhajlrZfnrKbkuLLjgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiB0b1NhZmVBbmNob3JQYXJ0KHZhbHVlOiBzdHJpbmcpIHtcbiAgcmV0dXJuIHZhbHVlLnJlcGxhY2UoL1teYS16QS1aMC05Xy1dL2csIFwiLVwiKTtcbn1cblxuLyoqIOagueaNruebruW9leiKgueCuSBpZCDmtL7nlJ/ov5DooYzml7bplJrngrkgaWTvvJvplJrngrnkuI3mjIHkuYXljJbvvIzlj6rlnKjpnIDopoHml7bph43mlrDorqHnrpfjgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiBnZXROb2RlQW5jaG9ySWQobm9kZUlkOiBzdHJpbmcpIHtcbiAgcmV0dXJuIGBhaS1jYXRhbG9ndWUtJHt0b1NhZmVBbmNob3JQYXJ0KG5vZGVJZCl9YDtcbn1cblxuLyoqIOe7mea2iOaBryBET00g5rOo5YWl6L+Q6KGM5pe26ZSa54K577yM5ZCO57ut54K55Ye755uu5b2V5pe25Y+v5Lul5LyY5YWI5b+r6YCf5a6a5L2N44CCICovXG5leHBvcnQgZnVuY3Rpb24gYXR0YWNoTm9kZUFuY2hvcihlbGVtZW50OiBIVE1MRWxlbWVudCwgbm9kZUlkOiBzdHJpbmcpIHtcbiAgZWxlbWVudC5zZXRBdHRyaWJ1dGUoQU5DSE9SX0FUVFJJQlVURSwgZ2V0Tm9kZUFuY2hvcklkKG5vZGVJZCkpO1xufVxuXG4vKiog5Zyo5oyH5a6aIERPTSDojIPlm7TlhoXmjInoioLngrkgaWQg5p+l5om+5bey57uP5rOo5YWl6L+H55qE6L+Q6KGM5pe26ZSa54K544CCICovXG5leHBvcnQgZnVuY3Rpb24gZmluZEVsZW1lbnRCeU5vZGVBbmNob3Iocm9vdDogUGFyZW50Tm9kZSwgbm9kZUlkOiBzdHJpbmcpIHtcbiAgY29uc3QgYW5jaG9ySWQgPSBnZXROb2RlQW5jaG9ySWQobm9kZUlkKTtcbiAgcmV0dXJuIHJvb3QucXVlcnlTZWxlY3RvcjxIVE1MRWxlbWVudD4oXG4gICAgYFske0FOQ0hPUl9BVFRSSUJVVEV9PVwiJHthbmNob3JJZH1cIl1gXG4gICk7XG59XG4iLCIvKiog5bCG5raI5oGv5paH5pys5qCH5YeG5YyW77yM6YG/5YWN5o2i6KGM44CB6L+e57ut56m655m944CB6Zu25a695a2X56ym5a+86Ie05ZCM5LiA6Zeu6aKY566X5Ye65LiN5ZCM5ZOI5biM44CCICovXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplTWVzc2FnZVRleHQodGV4dDogc3RyaW5nKSB7XG4gIHJldHVybiB0ZXh0XG4gICAgLnJlcGxhY2UoL1tcXHUyMDBiLVxcdTIwMGRcXHVmZWZmXS9nLCBcIlwiKVxuICAgIC5yZXBsYWNlKC9cXHMrL2csIFwiIFwiKVxuICAgIC50cmltKCk7XG59XG5cbi8qKiDmoLnmja7moIflh4bljJblkI7nmoTmtojmga/mlofmnKzorqHnrpcgU0hBLTI1NiDlk4jluIzvvIznlKjkvZzliLfmlrDlkI7mgaLlpI3lrprkvY3nmoTmlofmnKzmjIfnurnjgIIgKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBoYXNoVGV4dCh0ZXh0OiBzdHJpbmcpIHtcbiAgY29uc3Qgbm9ybWFsaXplZFRleHQgPSBub3JtYWxpemVNZXNzYWdlVGV4dCh0ZXh0KTtcbiAgY29uc3QgYnl0ZXMgPSBuZXcgVGV4dEVuY29kZXIoKS5lbmNvZGUobm9ybWFsaXplZFRleHQpO1xuICBjb25zdCBkaWdlc3QgPSBhd2FpdCBjcnlwdG8uc3VidGxlLmRpZ2VzdChcIlNIQS0yNTZcIiwgYnl0ZXMpO1xuXG4gIHJldHVybiBbLi4ubmV3IFVpbnQ4QXJyYXkoZGlnZXN0KV1cbiAgICAubWFwKChieXRlKSA9PiBieXRlLnRvU3RyaW5nKDE2KS5wYWRTdGFydCgyLCBcIjBcIikpXG4gICAgLmpvaW4oXCJcIik7XG59XG4iLCJpbXBvcnQgeyBoYXNoVGV4dCB9IGZyb20gXCIuL3RleHRcIjtcbmltcG9ydCB0eXBlIHsgVHJlZU5vZGUgfSBmcm9tIFwiLi90eXBlc1wiO1xuXG5leHBvcnQgaW50ZXJmYWNlIE1lc3NhZ2VFbGVtZW50Q2FuZGlkYXRlIHtcbiAgZWxlbWVudDogSFRNTEVsZW1lbnQ7XG4gIG9yZGVyOiBudW1iZXI7XG4gIHRleHRIYXNoOiBzdHJpbmc7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgRmluZEJlc3RNZXNzYWdlTWF0Y2hPcHRpb25zIHtcbiAgbm9kZTogVHJlZU5vZGU7XG4gIGVsZW1lbnRzOiBIVE1MRWxlbWVudFtdO1xuICBleHRyYWN0VGV4dChlbGVtZW50OiBIVE1MRWxlbWVudCk6IHN0cmluZztcbn1cblxuLyoqIOWwhuS4gOe7hOa2iOaBryBET00g6L2s5oiQ5Y+v5q+U6L6D55qE5YCZ6YCJ6aG577yM5YCZ6YCJ6aG65bqP5oyJ5b2T5YmNIERPTSDkuK3nmoTnlKjmiLfpl67popjpobrluo/ku44gMSDlvIDlp4vjgIIgKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjb2xsZWN0TWVzc2FnZUNhbmRpZGF0ZXMoe1xuICBlbGVtZW50cyxcbiAgZXh0cmFjdFRleHRcbn06IE9taXQ8RmluZEJlc3RNZXNzYWdlTWF0Y2hPcHRpb25zLCBcIm5vZGVcIj4pIHtcbiAgY29uc3QgY2FuZGlkYXRlczogTWVzc2FnZUVsZW1lbnRDYW5kaWRhdGVbXSA9IFtdO1xuXG4gIGZvciAoY29uc3QgW2luZGV4LCBlbGVtZW50XSBvZiBlbGVtZW50cy5lbnRyaWVzKCkpIHtcbiAgICBjYW5kaWRhdGVzLnB1c2goe1xuICAgICAgZWxlbWVudCxcbiAgICAgIG9yZGVyOiBpbmRleCArIDEsXG4gICAgICB0ZXh0SGFzaDogYXdhaXQgaGFzaFRleHQoZXh0cmFjdFRleHQoZWxlbWVudCkpXG4gICAgfSk7XG4gIH1cblxuICByZXR1cm4gY2FuZGlkYXRlcztcbn1cblxuLyoqIOWcqOW9k+WJjeW3suWKoOi9veeahOa2iOaBryBET00g5Lit5p+l5om+55uu5qCH6IqC54K577yb5aaC5p6c5paH5pys6YeN5aSN77yM5YiZ6YCJ5oupIG9yZGVyIOacgOaOpei/keeahOWAmemAieOAgiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZpbmRCZXN0TWVzc2FnZU1hdGNoKG9wdGlvbnM6IEZpbmRCZXN0TWVzc2FnZU1hdGNoT3B0aW9ucykge1xuICBjb25zdCBjYW5kaWRhdGVzID0gYXdhaXQgY29sbGVjdE1lc3NhZ2VDYW5kaWRhdGVzKG9wdGlvbnMpO1xuICByZXR1cm4gc2VsZWN0QmVzdE1lc3NhZ2VDYW5kaWRhdGUob3B0aW9ucy5ub2RlLCBjYW5kaWRhdGVzKT8uZWxlbWVudCA/PyBudWxsO1xufVxuXG4vKiog5LuO5bey57uP6K6h566X5aW955qE5YCZ6YCJ6aG56YeM6YCJ5oup5pyA5Yy56YWN55qE5raI5oGv77yM5L6/5LqO5rWL6K+V5ZKMIGFkYXB0ZXIg5aSN55So44CCICovXG5leHBvcnQgZnVuY3Rpb24gc2VsZWN0QmVzdE1lc3NhZ2VDYW5kaWRhdGUoXG4gIG5vZGU6IFBpY2s8VHJlZU5vZGUsIFwidGV4dEhhc2hcIiB8IFwib3JkZXJcIj4sXG4gIGNhbmRpZGF0ZXM6IE1lc3NhZ2VFbGVtZW50Q2FuZGlkYXRlW11cbikge1xuICBjb25zdCBtYXRjaGluZ0NhbmRpZGF0ZXMgPSBjYW5kaWRhdGVzLmZpbHRlcihcbiAgICAoY2FuZGlkYXRlKSA9PiBjYW5kaWRhdGUudGV4dEhhc2ggPT09IG5vZGUudGV4dEhhc2hcbiAgKTtcblxuICBpZiAobWF0Y2hpbmdDYW5kaWRhdGVzLmxlbmd0aCA8PSAxKSB7XG4gICAgcmV0dXJuIG1hdGNoaW5nQ2FuZGlkYXRlc1swXSA/PyBudWxsO1xuICB9XG5cbiAgcmV0dXJuIG1hdGNoaW5nQ2FuZGlkYXRlcy5zb3J0KFxuICAgIChsZWZ0LCByaWdodCkgPT5cbiAgICAgIE1hdGguYWJzKGxlZnQub3JkZXIgLSBub2RlLm9yZGVyKSAtIE1hdGguYWJzKHJpZ2h0Lm9yZGVyIC0gbm9kZS5vcmRlcilcbiAgKVswXSA/PyBudWxsO1xufVxuIiwiaW1wb3J0IHtcbiAgYXR0YWNoTm9kZUFuY2hvcixcbiAgZmluZEVsZW1lbnRCeU5vZGVBbmNob3Jcbn0gZnJvbSBcIi4uL2NvcmUvYW5jaG9yXCI7XG5pbXBvcnQgeyBmaW5kQmVzdE1lc3NhZ2VNYXRjaCB9IGZyb20gXCIuLi9jb3JlL2RvbS1sb2NhdG9yXCI7XG5pbXBvcnQgdHlwZSB7IFRyZWVOb2RlIH0gZnJvbSBcIi4uL2NvcmUvdHlwZXNcIjtcblxuY29uc3QgTUVTU0FHRV9JRF9TRUxFQ1RPUiA9IFwiW2RhdGEtbWVzc2FnZS1pZF1cIjtcbmNvbnN0IFVTRVJfQlVCQkxFX1NFTEVDVE9SID0gXCIuYmctZy1zZW5kLW1zZy1idWJibGUtYmdcIjtcbmNvbnN0IE1BWF9TQ1JPTExfQVRURU1QVFMgPSAyNDtcbmNvbnN0IFNDUk9MTF9TRVRUTEVfTVMgPSAyMjA7XG5cbi8qKiDliKTmlq3lvZPliY3pobXpnaLmmK/lkKbmmK/osYbljIXlr7nor53pobXjgIIgKi9cbmV4cG9ydCBmdW5jdGlvbiBpc0RvdWJhb1BhZ2UobG9jYXRpb246IExvY2F0aW9uID0gd2luZG93LmxvY2F0aW9uKSB7XG4gIHJldHVybiAoXG4gICAgbG9jYXRpb24uaG9zdG5hbWUgPT09IFwid3d3LmRvdWJhby5jb21cIiAmJlxuICAgIChsb2NhdGlvbi5wYXRobmFtZSA9PT0gXCIvY2hhdFwiIHx8IGxvY2F0aW9uLnBhdGhuYW1lLnN0YXJ0c1dpdGgoXCIvY2hhdC9cIikpXG4gICk7XG59XG5cbi8qKiDku47osYbljIXlr7nor53pobUgVVJMIOS4reaPkOWPliBjb252ZXJzYXRpb25JZOOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGdldERvdWJhb0NvbnZlcnNhdGlvbklkKGxvY2F0aW9uOiBMb2NhdGlvbiA9IHdpbmRvdy5sb2NhdGlvbikge1xuICBjb25zdCBtYXRjaCA9IGxvY2F0aW9uLnBhdGhuYW1lLm1hdGNoKC9eXFwvY2hhdFxcLyhbXi8/I10rKS8pO1xuICByZXR1cm4gbWF0Y2g/LlsxXSA/PyBudWxsO1xufVxuXG4vKiog5oyJ55uu5b2V6IqC54K56Lez6L2s5Yiw6LGG5YyF6aG16Z2i5Lit55qE55So5oi36Zeu6aKY5raI5oGv44CCICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2Nyb2xsRG91YmFvVG9Ob2RlKFxuICBub2RlOiBUcmVlTm9kZSxcbiAgcm9vdDogUGFyZW50Tm9kZSA9IGRvY3VtZW50XG4pIHtcbiAgY29uc3QgYW5jaG9yZWRFbGVtZW50ID0gZmluZEVsZW1lbnRCeU5vZGVBbmNob3Iocm9vdCwgbm9kZS5pZCk7XG5cbiAgaWYgKGFuY2hvcmVkRWxlbWVudCkge1xuICAgIHNjcm9sbE1lc3NhZ2VJbnRvVmlldyhhbmNob3JlZEVsZW1lbnQpO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgY29uc3QgbG9hZGVkRWxlbWVudCA9IGF3YWl0IGZpbmRMb2FkZWREb3ViYW9Vc2VyTWVzc2FnZShub2RlLCByb290KTtcblxuICBpZiAobG9hZGVkRWxlbWVudCkge1xuICAgIGF0dGFjaE5vZGVBbmNob3IobG9hZGVkRWxlbWVudCwgbm9kZS5pZCk7XG4gICAgc2Nyb2xsTWVzc2FnZUludG9WaWV3KGxvYWRlZEVsZW1lbnQpO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcmV0dXJuIHNjcm9sbEFuZEZpbmREb3ViYW9Vc2VyTWVzc2FnZShub2RlLCByb290KTtcbn1cblxuLyoqIOafpeaJvuixhuWMhemhtemdouW9k+WJjeWPr+ingS/lt7LliqDovb3nmoTnlKjmiLfmtojmga8gRE9N44CCICovXG5leHBvcnQgZnVuY3Rpb24gZ2V0RG91YmFvVXNlck1lc3NhZ2VFbGVtZW50cyhyb290OiBQYXJlbnROb2RlID0gZG9jdW1lbnQpIHtcbiAgcmV0dXJuIGdldERvdWJhb01lc3NhZ2VFbGVtZW50cyhyb290KS5maWx0ZXIoaXNEb3ViYW9Vc2VyTWVzc2FnZUVsZW1lbnQpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZ2V0RG91YmFvTWVzc2FnZUVsZW1lbnRzKHJvb3Q6IFBhcmVudE5vZGUgPSBkb2N1bWVudCkge1xuICByZXR1cm4gQXJyYXkuZnJvbShyb290LnF1ZXJ5U2VsZWN0b3JBbGw8SFRNTEVsZW1lbnQ+KE1FU1NBR0VfSURfU0VMRUNUT1IpKTtcbn1cblxuLyoqIOS7juixhuWMheeUqOaIt+a2iOaBryBET00g5Lit5o+Q5Y+W6Zeu6aKY5paH5pys44CCICovXG5leHBvcnQgZnVuY3Rpb24gZXh0cmFjdERvdWJhb1VzZXJNZXNzYWdlVGV4dChlbGVtZW50OiBIVE1MRWxlbWVudCkge1xuICBjb25zdCBidWJibGUgPSBlbGVtZW50LnF1ZXJ5U2VsZWN0b3I8SFRNTEVsZW1lbnQ+KFVTRVJfQlVCQkxFX1NFTEVDVE9SKTtcbiAgcmV0dXJuIChidWJibGUgPz8gZWxlbWVudCkuaW5uZXJUZXh0O1xufVxuXG4vKiog5p+l5om+6LGG5YyF6Jma5ouf5YiX6KGo55qE5rua5Yqo5a655Zmo44CCICovXG5leHBvcnQgZnVuY3Rpb24gZ2V0RG91YmFvTWVzc2FnZVNjcm9sbGVyKHJvb3Q6IFBhcmVudE5vZGUgPSBkb2N1bWVudCkge1xuICBjb25zdCBzY3JvbGxlcnMgPSBBcnJheS5mcm9tKHJvb3QucXVlcnlTZWxlY3RvckFsbDxIVE1MRWxlbWVudD4oXCIuc2Nyb2xsZXJcIikpO1xuXG4gIHJldHVybiBzY3JvbGxlcnMuZmluZCgoZWxlbWVudCkgPT4ge1xuICAgIHJldHVybiAoXG4gICAgICBlbGVtZW50LnNjcm9sbEhlaWdodCA+IGVsZW1lbnQuY2xpZW50SGVpZ2h0ICYmXG4gICAgICBlbGVtZW50LnF1ZXJ5U2VsZWN0b3IoTUVTU0FHRV9JRF9TRUxFQ1RPUilcbiAgICApO1xuICB9KSA/PyBudWxsO1xufVxuXG4vKiog5Yik5pat5LiA5Liq5bimIGRhdGEtbWVzc2FnZS1pZCDnmoTmtojmga8gRE9NIOaYr+WQpuaYr+eUqOaIt+WPkemAgeeahOmXrumimOOAgiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGlzRG91YmFvVXNlck1lc3NhZ2VFbGVtZW50KGVsZW1lbnQ6IEhUTUxFbGVtZW50KSB7XG4gIHJldHVybiAoXG4gICAgZWxlbWVudC5jbGFzc0xpc3QuY29udGFpbnMoXCJqdXN0aWZ5LWVuZFwiKSB8fFxuICAgIEJvb2xlYW4oZWxlbWVudC5xdWVyeVNlbGVjdG9yKFVTRVJfQlVCQkxFX1NFTEVDVE9SKSlcbiAgKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZpbmRQcmV2aW91c0RvdWJhb1VzZXJNZXNzYWdlKFxuICBtZXNzYWdlOiBIVE1MRWxlbWVudCxcbiAgcm9vdDogUGFyZW50Tm9kZSA9IGRvY3VtZW50XG4pIHtcbiAgY29uc3QgbWVzc2FnZXMgPSBnZXREb3ViYW9NZXNzYWdlRWxlbWVudHMocm9vdCk7XG4gIGNvbnN0IG1lc3NhZ2VJbmRleCA9IG1lc3NhZ2VzLmluZGV4T2YobWVzc2FnZSk7XG5cbiAgaWYgKG1lc3NhZ2VJbmRleCA8PSAwKSB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cblxuICBmb3IgKGxldCBpbmRleCA9IG1lc3NhZ2VJbmRleCAtIDE7IGluZGV4ID49IDA7IGluZGV4IC09IDEpIHtcbiAgICBjb25zdCBjYW5kaWRhdGUgPSBtZXNzYWdlc1tpbmRleF07XG5cbiAgICBpZiAoY2FuZGlkYXRlICYmIGlzRG91YmFvVXNlck1lc3NhZ2VFbGVtZW50KGNhbmRpZGF0ZSkpIHtcbiAgICAgIHJldHVybiBjYW5kaWRhdGU7XG4gICAgfVxuICB9XG5cbiAgcmV0dXJuIG51bGw7XG59XG5cbi8qKiDlnKjlvZPliY3lt7LliqDovb3nmoTosYbljIXnlKjmiLfmtojmga/ph4zmn6Xmib7nm67moIfoioLngrnjgIIgKi9cbmFzeW5jIGZ1bmN0aW9uIGZpbmRMb2FkZWREb3ViYW9Vc2VyTWVzc2FnZShcbiAgbm9kZTogVHJlZU5vZGUsXG4gIHJvb3Q6IFBhcmVudE5vZGVcbikge1xuICBjb25zdCBzb3VyY2VFbGVtZW50ID0gZmluZERvdWJhb01lc3NhZ2VCeVNvdXJjZUlkKG5vZGUsIHJvb3QpO1xuXG4gIGlmIChzb3VyY2VFbGVtZW50ICYmIGlzRG91YmFvVXNlck1lc3NhZ2VFbGVtZW50KHNvdXJjZUVsZW1lbnQpKSB7XG4gICAgcmV0dXJuIHNvdXJjZUVsZW1lbnQ7XG4gIH1cblxuICByZXR1cm4gZmluZEJlc3RNZXNzYWdlTWF0Y2goe1xuICAgIG5vZGUsXG4gICAgZWxlbWVudHM6IGdldERvdWJhb1VzZXJNZXNzYWdlRWxlbWVudHMocm9vdCksXG4gICAgZXh0cmFjdFRleHQ6IGV4dHJhY3REb3ViYW9Vc2VyTWVzc2FnZVRleHRcbiAgfSk7XG59XG5cbi8qKiDkvJjlhYjnlKjosYbljIXoh6rlt7HnmoQgZGF0YS1tZXNzYWdlLWlkIOafpeaJvua2iOaBryBET03jgIIgKi9cbmZ1bmN0aW9uIGZpbmREb3ViYW9NZXNzYWdlQnlTb3VyY2VJZChub2RlOiBUcmVlTm9kZSwgcm9vdDogUGFyZW50Tm9kZSkge1xuICBpZiAoIW5vZGUuc291cmNlTWVzc2FnZUlkKSB7XG4gICAgcmV0dXJuIG51bGw7XG4gIH1cblxuICByZXR1cm4gcm9vdC5xdWVyeVNlbGVjdG9yPEhUTUxFbGVtZW50PihcbiAgICBgW2RhdGEtbWVzc2FnZS1pZD1cIiR7bm9kZS5zb3VyY2VNZXNzYWdlSWR9XCJdYFxuICApO1xufVxuXG4vKiog5a+56LGG5YyF6Jma5ouf5YiX6KGo5ZCR5LiK5rua5Yqo5Yqg6L295pen5raI5oGv77yM5bm25Zyo5q+P5qyh5Yqg6L295ZCO6YeN6K+V5a6a5L2N44CCICovXG5hc3luYyBmdW5jdGlvbiBzY3JvbGxBbmRGaW5kRG91YmFvVXNlck1lc3NhZ2UoXG4gIG5vZGU6IFRyZWVOb2RlLFxuICByb290OiBQYXJlbnROb2RlXG4pIHtcbiAgY29uc3Qgc2Nyb2xsZXIgPSBnZXREb3ViYW9NZXNzYWdlU2Nyb2xsZXIocm9vdCk7XG5cbiAgaWYgKCFzY3JvbGxlcikge1xuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIGZvciAobGV0IGF0dGVtcHQgPSAwOyBhdHRlbXB0IDwgTUFYX1NDUk9MTF9BVFRFTVBUUzsgYXR0ZW1wdCArPSAxKSB7XG4gICAgY29uc3QgYmVmb3JlU2Nyb2xsVG9wID0gc2Nyb2xsZXIuc2Nyb2xsVG9wO1xuICAgIHNjcm9sbFRvd2FyZE9sZGVyTWVzc2FnZXMoc2Nyb2xsZXIpO1xuICAgIGF3YWl0IHdhaXQoU0NST0xMX1NFVFRMRV9NUyk7XG5cbiAgICBjb25zdCBlbGVtZW50ID0gYXdhaXQgZmluZExvYWRlZERvdWJhb1VzZXJNZXNzYWdlKG5vZGUsIHJvb3QpO1xuXG4gICAgaWYgKGVsZW1lbnQpIHtcbiAgICAgIGF0dGFjaE5vZGVBbmNob3IoZWxlbWVudCwgbm9kZS5pZCk7XG4gICAgICBzY3JvbGxNZXNzYWdlSW50b1ZpZXcoZWxlbWVudCk7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9XG5cbiAgICBpZiAoc2Nyb2xsZXIuc2Nyb2xsVG9wID09PSBiZWZvcmVTY3JvbGxUb3AgJiYgc2Nyb2xsZXIuc2Nyb2xsVG9wIDw9IDApIHtcbiAgICAgIGJyZWFrO1xuICAgIH1cbiAgfVxuXG4gIHJldHVybiBmYWxzZTtcbn1cblxuLyoqIOWwhuixhuWMhea7muWKqOWuueWZqOWQkeabtOaXqeeahOa2iOaBr+aWueWQkeenu+WKqOS4gOWxj+OAgiAqL1xuZnVuY3Rpb24gc2Nyb2xsVG93YXJkT2xkZXJNZXNzYWdlcyhzY3JvbGxlcjogSFRNTEVsZW1lbnQpIHtcbiAgc2Nyb2xsZXIuc2Nyb2xsQnkoe1xuICAgIHRvcDogLU1hdGgubWF4KHNjcm9sbGVyLmNsaWVudEhlaWdodCAqIDAuODUsIDQ4MCksXG4gICAgYmVoYXZpb3I6IFwiYXV0b1wiXG4gIH0pO1xufVxuXG4vKiog5bCG5Yy56YWN5Yiw55qE5raI5oGv5rua5Yqo5Yiw6KeG5Y+j5Lit6Ze077yM5pa55L6/55So5oi356Gu6K6k6Lez6L2s57uT5p6c44CCICovXG5mdW5jdGlvbiBzY3JvbGxNZXNzYWdlSW50b1ZpZXcoZWxlbWVudDogSFRNTEVsZW1lbnQpIHtcbiAgZWxlbWVudC5zY3JvbGxJbnRvVmlldyh7XG4gICAgYmxvY2s6IFwiY2VudGVyXCIsXG4gICAgaW5saW5lOiBcIm5lYXJlc3RcIixcbiAgICBiZWhhdmlvcjogXCJzbW9vdGhcIlxuICB9KTtcbn1cblxuLyoqIOetieW+heiZmuaLn+WIl+ihqOWujOaIkOS4gOi9riBET00g5pu05paw44CCICovXG5mdW5jdGlvbiB3YWl0KG1zOiBudW1iZXIpIHtcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlKSA9PiB3aW5kb3cuc2V0VGltZW91dChyZXNvbHZlLCBtcykpO1xufVxuIiwiLy8gI3JlZ2lvbiBzbmlwcGV0XG5leHBvcnQgY29uc3QgYnJvd3NlciA9IGdsb2JhbFRoaXMuYnJvd3Nlcj8ucnVudGltZT8uaWRcbiAgPyBnbG9iYWxUaGlzLmJyb3dzZXJcbiAgOiBnbG9iYWxUaGlzLmNocm9tZTtcbi8vICNlbmRyZWdpb24gc25pcHBldFxuIiwiY29uc3QgRV9USU1FT1VUID0gbmV3IEVycm9yKCd0aW1lb3V0IHdoaWxlIHdhaXRpbmcgZm9yIG11dGV4IHRvIGJlY29tZSBhdmFpbGFibGUnKTtcbmNvbnN0IEVfQUxSRUFEWV9MT0NLRUQgPSBuZXcgRXJyb3IoJ211dGV4IGFscmVhZHkgbG9ja2VkJyk7XG5jb25zdCBFX0NBTkNFTEVEID0gbmV3IEVycm9yKCdyZXF1ZXN0IGZvciBsb2NrIGNhbmNlbGVkJyk7XG5cbnZhciBfX2F3YWl0ZXIkMiA9ICh1bmRlZmluZWQgJiYgdW5kZWZpbmVkLl9fYXdhaXRlcikgfHwgZnVuY3Rpb24gKHRoaXNBcmcsIF9hcmd1bWVudHMsIFAsIGdlbmVyYXRvcikge1xuICAgIGZ1bmN0aW9uIGFkb3B0KHZhbHVlKSB7IHJldHVybiB2YWx1ZSBpbnN0YW5jZW9mIFAgPyB2YWx1ZSA6IG5ldyBQKGZ1bmN0aW9uIChyZXNvbHZlKSB7IHJlc29sdmUodmFsdWUpOyB9KTsgfVxuICAgIHJldHVybiBuZXcgKFAgfHwgKFAgPSBQcm9taXNlKSkoZnVuY3Rpb24gKHJlc29sdmUsIHJlamVjdCkge1xuICAgICAgICBmdW5jdGlvbiBmdWxmaWxsZWQodmFsdWUpIHsgdHJ5IHsgc3RlcChnZW5lcmF0b3IubmV4dCh2YWx1ZSkpOyB9IGNhdGNoIChlKSB7IHJlamVjdChlKTsgfSB9XG4gICAgICAgIGZ1bmN0aW9uIHJlamVjdGVkKHZhbHVlKSB7IHRyeSB7IHN0ZXAoZ2VuZXJhdG9yW1widGhyb3dcIl0odmFsdWUpKTsgfSBjYXRjaCAoZSkgeyByZWplY3QoZSk7IH0gfVxuICAgICAgICBmdW5jdGlvbiBzdGVwKHJlc3VsdCkgeyByZXN1bHQuZG9uZSA/IHJlc29sdmUocmVzdWx0LnZhbHVlKSA6IGFkb3B0KHJlc3VsdC52YWx1ZSkudGhlbihmdWxmaWxsZWQsIHJlamVjdGVkKTsgfVxuICAgICAgICBzdGVwKChnZW5lcmF0b3IgPSBnZW5lcmF0b3IuYXBwbHkodGhpc0FyZywgX2FyZ3VtZW50cyB8fCBbXSkpLm5leHQoKSk7XG4gICAgfSk7XG59O1xuY2xhc3MgU2VtYXBob3JlIHtcbiAgICBjb25zdHJ1Y3RvcihfdmFsdWUsIF9jYW5jZWxFcnJvciA9IEVfQ0FOQ0VMRUQpIHtcbiAgICAgICAgdGhpcy5fdmFsdWUgPSBfdmFsdWU7XG4gICAgICAgIHRoaXMuX2NhbmNlbEVycm9yID0gX2NhbmNlbEVycm9yO1xuICAgICAgICB0aGlzLl9xdWV1ZSA9IFtdO1xuICAgICAgICB0aGlzLl93ZWlnaHRlZFdhaXRlcnMgPSBbXTtcbiAgICB9XG4gICAgYWNxdWlyZSh3ZWlnaHQgPSAxLCBwcmlvcml0eSA9IDApIHtcbiAgICAgICAgaWYgKHdlaWdodCA8PSAwKVxuICAgICAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBpbnZhbGlkIHdlaWdodCAke3dlaWdodH06IG11c3QgYmUgcG9zaXRpdmVgKTtcbiAgICAgICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlLCByZWplY3QpID0+IHtcbiAgICAgICAgICAgIGNvbnN0IHRhc2sgPSB7IHJlc29sdmUsIHJlamVjdCwgd2VpZ2h0LCBwcmlvcml0eSB9O1xuICAgICAgICAgICAgY29uc3QgaSA9IGZpbmRJbmRleEZyb21FbmQodGhpcy5fcXVldWUsIChvdGhlcikgPT4gcHJpb3JpdHkgPD0gb3RoZXIucHJpb3JpdHkpO1xuICAgICAgICAgICAgaWYgKGkgPT09IC0xICYmIHdlaWdodCA8PSB0aGlzLl92YWx1ZSkge1xuICAgICAgICAgICAgICAgIC8vIE5lZWRzIGltbWVkaWF0ZSBkaXNwYXRjaCwgc2tpcCB0aGUgcXVldWVcbiAgICAgICAgICAgICAgICB0aGlzLl9kaXNwYXRjaEl0ZW0odGFzayk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBlbHNlIHtcbiAgICAgICAgICAgICAgICB0aGlzLl9xdWV1ZS5zcGxpY2UoaSArIDEsIDAsIHRhc2spO1xuICAgICAgICAgICAgfVxuICAgICAgICB9KTtcbiAgICB9XG4gICAgcnVuRXhjbHVzaXZlKGNhbGxiYWNrXzEpIHtcbiAgICAgICAgcmV0dXJuIF9fYXdhaXRlciQyKHRoaXMsIGFyZ3VtZW50cywgdm9pZCAwLCBmdW5jdGlvbiogKGNhbGxiYWNrLCB3ZWlnaHQgPSAxLCBwcmlvcml0eSA9IDApIHtcbiAgICAgICAgICAgIGNvbnN0IFt2YWx1ZSwgcmVsZWFzZV0gPSB5aWVsZCB0aGlzLmFjcXVpcmUod2VpZ2h0LCBwcmlvcml0eSk7XG4gICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgIHJldHVybiB5aWVsZCBjYWxsYmFjayh2YWx1ZSk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBmaW5hbGx5IHtcbiAgICAgICAgICAgICAgICByZWxlYXNlKCk7XG4gICAgICAgICAgICB9XG4gICAgICAgIH0pO1xuICAgIH1cbiAgICB3YWl0Rm9yVW5sb2NrKHdlaWdodCA9IDEsIHByaW9yaXR5ID0gMCkge1xuICAgICAgICBpZiAod2VpZ2h0IDw9IDApXG4gICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYGludmFsaWQgd2VpZ2h0ICR7d2VpZ2h0fTogbXVzdCBiZSBwb3NpdGl2ZWApO1xuICAgICAgICBpZiAodGhpcy5fY291bGRMb2NrSW1tZWRpYXRlbHkod2VpZ2h0LCBwcmlvcml0eSkpIHtcbiAgICAgICAgICAgIHJldHVybiBQcm9taXNlLnJlc29sdmUoKTtcbiAgICAgICAgfVxuICAgICAgICBlbHNlIHtcbiAgICAgICAgICAgIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4ge1xuICAgICAgICAgICAgICAgIGlmICghdGhpcy5fd2VpZ2h0ZWRXYWl0ZXJzW3dlaWdodCAtIDFdKVxuICAgICAgICAgICAgICAgICAgICB0aGlzLl93ZWlnaHRlZFdhaXRlcnNbd2VpZ2h0IC0gMV0gPSBbXTtcbiAgICAgICAgICAgICAgICBpbnNlcnRTb3J0ZWQodGhpcy5fd2VpZ2h0ZWRXYWl0ZXJzW3dlaWdodCAtIDFdLCB7IHJlc29sdmUsIHByaW9yaXR5IH0pO1xuICAgICAgICAgICAgfSk7XG4gICAgICAgIH1cbiAgICB9XG4gICAgaXNMb2NrZWQoKSB7XG4gICAgICAgIHJldHVybiB0aGlzLl92YWx1ZSA8PSAwO1xuICAgIH1cbiAgICBnZXRWYWx1ZSgpIHtcbiAgICAgICAgcmV0dXJuIHRoaXMuX3ZhbHVlO1xuICAgIH1cbiAgICBzZXRWYWx1ZSh2YWx1ZSkge1xuICAgICAgICB0aGlzLl92YWx1ZSA9IHZhbHVlO1xuICAgICAgICB0aGlzLl9kaXNwYXRjaFF1ZXVlKCk7XG4gICAgfVxuICAgIHJlbGVhc2Uod2VpZ2h0ID0gMSkge1xuICAgICAgICBpZiAod2VpZ2h0IDw9IDApXG4gICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYGludmFsaWQgd2VpZ2h0ICR7d2VpZ2h0fTogbXVzdCBiZSBwb3NpdGl2ZWApO1xuICAgICAgICB0aGlzLl92YWx1ZSArPSB3ZWlnaHQ7XG4gICAgICAgIHRoaXMuX2Rpc3BhdGNoUXVldWUoKTtcbiAgICB9XG4gICAgY2FuY2VsKCkge1xuICAgICAgICB0aGlzLl9xdWV1ZS5mb3JFYWNoKChlbnRyeSkgPT4gZW50cnkucmVqZWN0KHRoaXMuX2NhbmNlbEVycm9yKSk7XG4gICAgICAgIHRoaXMuX3F1ZXVlID0gW107XG4gICAgfVxuICAgIF9kaXNwYXRjaFF1ZXVlKCkge1xuICAgICAgICB0aGlzLl9kcmFpblVubG9ja1dhaXRlcnMoKTtcbiAgICAgICAgd2hpbGUgKHRoaXMuX3F1ZXVlLmxlbmd0aCA+IDAgJiYgdGhpcy5fcXVldWVbMF0ud2VpZ2h0IDw9IHRoaXMuX3ZhbHVlKSB7XG4gICAgICAgICAgICB0aGlzLl9kaXNwYXRjaEl0ZW0odGhpcy5fcXVldWUuc2hpZnQoKSk7XG4gICAgICAgICAgICB0aGlzLl9kcmFpblVubG9ja1dhaXRlcnMoKTtcbiAgICAgICAgfVxuICAgIH1cbiAgICBfZGlzcGF0Y2hJdGVtKGl0ZW0pIHtcbiAgICAgICAgY29uc3QgcHJldmlvdXNWYWx1ZSA9IHRoaXMuX3ZhbHVlO1xuICAgICAgICB0aGlzLl92YWx1ZSAtPSBpdGVtLndlaWdodDtcbiAgICAgICAgaXRlbS5yZXNvbHZlKFtwcmV2aW91c1ZhbHVlLCB0aGlzLl9uZXdSZWxlYXNlcihpdGVtLndlaWdodCldKTtcbiAgICB9XG4gICAgX25ld1JlbGVhc2VyKHdlaWdodCkge1xuICAgICAgICBsZXQgY2FsbGVkID0gZmFsc2U7XG4gICAgICAgIHJldHVybiAoKSA9PiB7XG4gICAgICAgICAgICBpZiAoY2FsbGVkKVxuICAgICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgIGNhbGxlZCA9IHRydWU7XG4gICAgICAgICAgICB0aGlzLnJlbGVhc2Uod2VpZ2h0KTtcbiAgICAgICAgfTtcbiAgICB9XG4gICAgX2RyYWluVW5sb2NrV2FpdGVycygpIHtcbiAgICAgICAgaWYgKHRoaXMuX3F1ZXVlLmxlbmd0aCA9PT0gMCkge1xuICAgICAgICAgICAgZm9yIChsZXQgd2VpZ2h0ID0gdGhpcy5fdmFsdWU7IHdlaWdodCA+IDA7IHdlaWdodC0tKSB7XG4gICAgICAgICAgICAgICAgY29uc3Qgd2FpdGVycyA9IHRoaXMuX3dlaWdodGVkV2FpdGVyc1t3ZWlnaHQgLSAxXTtcbiAgICAgICAgICAgICAgICBpZiAoIXdhaXRlcnMpXG4gICAgICAgICAgICAgICAgICAgIGNvbnRpbnVlO1xuICAgICAgICAgICAgICAgIHdhaXRlcnMuZm9yRWFjaCgod2FpdGVyKSA9PiB3YWl0ZXIucmVzb2x2ZSgpKTtcbiAgICAgICAgICAgICAgICB0aGlzLl93ZWlnaHRlZFdhaXRlcnNbd2VpZ2h0IC0gMV0gPSBbXTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgICBlbHNlIHtcbiAgICAgICAgICAgIGNvbnN0IHF1ZXVlZFByaW9yaXR5ID0gdGhpcy5fcXVldWVbMF0ucHJpb3JpdHk7XG4gICAgICAgICAgICBmb3IgKGxldCB3ZWlnaHQgPSB0aGlzLl92YWx1ZTsgd2VpZ2h0ID4gMDsgd2VpZ2h0LS0pIHtcbiAgICAgICAgICAgICAgICBjb25zdCB3YWl0ZXJzID0gdGhpcy5fd2VpZ2h0ZWRXYWl0ZXJzW3dlaWdodCAtIDFdO1xuICAgICAgICAgICAgICAgIGlmICghd2FpdGVycylcbiAgICAgICAgICAgICAgICAgICAgY29udGludWU7XG4gICAgICAgICAgICAgICAgY29uc3QgaSA9IHdhaXRlcnMuZmluZEluZGV4KCh3YWl0ZXIpID0+IHdhaXRlci5wcmlvcml0eSA8PSBxdWV1ZWRQcmlvcml0eSk7XG4gICAgICAgICAgICAgICAgKGkgPT09IC0xID8gd2FpdGVycyA6IHdhaXRlcnMuc3BsaWNlKDAsIGkpKVxuICAgICAgICAgICAgICAgICAgICAuZm9yRWFjaCgod2FpdGVyID0+IHdhaXRlci5yZXNvbHZlKCkpKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgIH1cbiAgICBfY291bGRMb2NrSW1tZWRpYXRlbHkod2VpZ2h0LCBwcmlvcml0eSkge1xuICAgICAgICByZXR1cm4gKHRoaXMuX3F1ZXVlLmxlbmd0aCA9PT0gMCB8fCB0aGlzLl9xdWV1ZVswXS5wcmlvcml0eSA8IHByaW9yaXR5KSAmJlxuICAgICAgICAgICAgd2VpZ2h0IDw9IHRoaXMuX3ZhbHVlO1xuICAgIH1cbn1cbmZ1bmN0aW9uIGluc2VydFNvcnRlZChhLCB2KSB7XG4gICAgY29uc3QgaSA9IGZpbmRJbmRleEZyb21FbmQoYSwgKG90aGVyKSA9PiB2LnByaW9yaXR5IDw9IG90aGVyLnByaW9yaXR5KTtcbiAgICBhLnNwbGljZShpICsgMSwgMCwgdik7XG59XG5mdW5jdGlvbiBmaW5kSW5kZXhGcm9tRW5kKGEsIHByZWRpY2F0ZSkge1xuICAgIGZvciAobGV0IGkgPSBhLmxlbmd0aCAtIDE7IGkgPj0gMDsgaS0tKSB7XG4gICAgICAgIGlmIChwcmVkaWNhdGUoYVtpXSkpIHtcbiAgICAgICAgICAgIHJldHVybiBpO1xuICAgICAgICB9XG4gICAgfVxuICAgIHJldHVybiAtMTtcbn1cblxudmFyIF9fYXdhaXRlciQxID0gKHVuZGVmaW5lZCAmJiB1bmRlZmluZWQuX19hd2FpdGVyKSB8fCBmdW5jdGlvbiAodGhpc0FyZywgX2FyZ3VtZW50cywgUCwgZ2VuZXJhdG9yKSB7XG4gICAgZnVuY3Rpb24gYWRvcHQodmFsdWUpIHsgcmV0dXJuIHZhbHVlIGluc3RhbmNlb2YgUCA/IHZhbHVlIDogbmV3IFAoZnVuY3Rpb24gKHJlc29sdmUpIHsgcmVzb2x2ZSh2YWx1ZSk7IH0pOyB9XG4gICAgcmV0dXJuIG5ldyAoUCB8fCAoUCA9IFByb21pc2UpKShmdW5jdGlvbiAocmVzb2x2ZSwgcmVqZWN0KSB7XG4gICAgICAgIGZ1bmN0aW9uIGZ1bGZpbGxlZCh2YWx1ZSkgeyB0cnkgeyBzdGVwKGdlbmVyYXRvci5uZXh0KHZhbHVlKSk7IH0gY2F0Y2ggKGUpIHsgcmVqZWN0KGUpOyB9IH1cbiAgICAgICAgZnVuY3Rpb24gcmVqZWN0ZWQodmFsdWUpIHsgdHJ5IHsgc3RlcChnZW5lcmF0b3JbXCJ0aHJvd1wiXSh2YWx1ZSkpOyB9IGNhdGNoIChlKSB7IHJlamVjdChlKTsgfSB9XG4gICAgICAgIGZ1bmN0aW9uIHN0ZXAocmVzdWx0KSB7IHJlc3VsdC5kb25lID8gcmVzb2x2ZShyZXN1bHQudmFsdWUpIDogYWRvcHQocmVzdWx0LnZhbHVlKS50aGVuKGZ1bGZpbGxlZCwgcmVqZWN0ZWQpOyB9XG4gICAgICAgIHN0ZXAoKGdlbmVyYXRvciA9IGdlbmVyYXRvci5hcHBseSh0aGlzQXJnLCBfYXJndW1lbnRzIHx8IFtdKSkubmV4dCgpKTtcbiAgICB9KTtcbn07XG5jbGFzcyBNdXRleCB7XG4gICAgY29uc3RydWN0b3IoY2FuY2VsRXJyb3IpIHtcbiAgICAgICAgdGhpcy5fc2VtYXBob3JlID0gbmV3IFNlbWFwaG9yZSgxLCBjYW5jZWxFcnJvcik7XG4gICAgfVxuICAgIGFjcXVpcmUoKSB7XG4gICAgICAgIHJldHVybiBfX2F3YWl0ZXIkMSh0aGlzLCBhcmd1bWVudHMsIHZvaWQgMCwgZnVuY3Rpb24qIChwcmlvcml0eSA9IDApIHtcbiAgICAgICAgICAgIGNvbnN0IFssIHJlbGVhc2VyXSA9IHlpZWxkIHRoaXMuX3NlbWFwaG9yZS5hY3F1aXJlKDEsIHByaW9yaXR5KTtcbiAgICAgICAgICAgIHJldHVybiByZWxlYXNlcjtcbiAgICAgICAgfSk7XG4gICAgfVxuICAgIHJ1bkV4Y2x1c2l2ZShjYWxsYmFjaywgcHJpb3JpdHkgPSAwKSB7XG4gICAgICAgIHJldHVybiB0aGlzLl9zZW1hcGhvcmUucnVuRXhjbHVzaXZlKCgpID0+IGNhbGxiYWNrKCksIDEsIHByaW9yaXR5KTtcbiAgICB9XG4gICAgaXNMb2NrZWQoKSB7XG4gICAgICAgIHJldHVybiB0aGlzLl9zZW1hcGhvcmUuaXNMb2NrZWQoKTtcbiAgICB9XG4gICAgd2FpdEZvclVubG9jayhwcmlvcml0eSA9IDApIHtcbiAgICAgICAgcmV0dXJuIHRoaXMuX3NlbWFwaG9yZS53YWl0Rm9yVW5sb2NrKDEsIHByaW9yaXR5KTtcbiAgICB9XG4gICAgcmVsZWFzZSgpIHtcbiAgICAgICAgaWYgKHRoaXMuX3NlbWFwaG9yZS5pc0xvY2tlZCgpKVxuICAgICAgICAgICAgdGhpcy5fc2VtYXBob3JlLnJlbGVhc2UoKTtcbiAgICB9XG4gICAgY2FuY2VsKCkge1xuICAgICAgICByZXR1cm4gdGhpcy5fc2VtYXBob3JlLmNhbmNlbCgpO1xuICAgIH1cbn1cblxudmFyIF9fYXdhaXRlciA9ICh1bmRlZmluZWQgJiYgdW5kZWZpbmVkLl9fYXdhaXRlcikgfHwgZnVuY3Rpb24gKHRoaXNBcmcsIF9hcmd1bWVudHMsIFAsIGdlbmVyYXRvcikge1xuICAgIGZ1bmN0aW9uIGFkb3B0KHZhbHVlKSB7IHJldHVybiB2YWx1ZSBpbnN0YW5jZW9mIFAgPyB2YWx1ZSA6IG5ldyBQKGZ1bmN0aW9uIChyZXNvbHZlKSB7IHJlc29sdmUodmFsdWUpOyB9KTsgfVxuICAgIHJldHVybiBuZXcgKFAgfHwgKFAgPSBQcm9taXNlKSkoZnVuY3Rpb24gKHJlc29sdmUsIHJlamVjdCkge1xuICAgICAgICBmdW5jdGlvbiBmdWxmaWxsZWQodmFsdWUpIHsgdHJ5IHsgc3RlcChnZW5lcmF0b3IubmV4dCh2YWx1ZSkpOyB9IGNhdGNoIChlKSB7IHJlamVjdChlKTsgfSB9XG4gICAgICAgIGZ1bmN0aW9uIHJlamVjdGVkKHZhbHVlKSB7IHRyeSB7IHN0ZXAoZ2VuZXJhdG9yW1widGhyb3dcIl0odmFsdWUpKTsgfSBjYXRjaCAoZSkgeyByZWplY3QoZSk7IH0gfVxuICAgICAgICBmdW5jdGlvbiBzdGVwKHJlc3VsdCkgeyByZXN1bHQuZG9uZSA/IHJlc29sdmUocmVzdWx0LnZhbHVlKSA6IGFkb3B0KHJlc3VsdC52YWx1ZSkudGhlbihmdWxmaWxsZWQsIHJlamVjdGVkKTsgfVxuICAgICAgICBzdGVwKChnZW5lcmF0b3IgPSBnZW5lcmF0b3IuYXBwbHkodGhpc0FyZywgX2FyZ3VtZW50cyB8fCBbXSkpLm5leHQoKSk7XG4gICAgfSk7XG59O1xuZnVuY3Rpb24gd2l0aFRpbWVvdXQoc3luYywgdGltZW91dCwgdGltZW91dEVycm9yID0gRV9USU1FT1VUKSB7XG4gICAgcmV0dXJuIHtcbiAgICAgICAgYWNxdWlyZTogKHdlaWdodE9yUHJpb3JpdHksIHByaW9yaXR5KSA9PiB7XG4gICAgICAgICAgICBsZXQgd2VpZ2h0O1xuICAgICAgICAgICAgaWYgKGlzU2VtYXBob3JlKHN5bmMpKSB7XG4gICAgICAgICAgICAgICAgd2VpZ2h0ID0gd2VpZ2h0T3JQcmlvcml0eTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGVsc2Uge1xuICAgICAgICAgICAgICAgIHdlaWdodCA9IHVuZGVmaW5lZDtcbiAgICAgICAgICAgICAgICBwcmlvcml0eSA9IHdlaWdodE9yUHJpb3JpdHk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBpZiAod2VpZ2h0ICE9PSB1bmRlZmluZWQgJiYgd2VpZ2h0IDw9IDApIHtcbiAgICAgICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYGludmFsaWQgd2VpZ2h0ICR7d2VpZ2h0fTogbXVzdCBiZSBwb3NpdGl2ZWApO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlLCByZWplY3QpID0+IF9fYXdhaXRlcih0aGlzLCB2b2lkIDAsIHZvaWQgMCwgZnVuY3Rpb24qICgpIHtcbiAgICAgICAgICAgICAgICBsZXQgaXNUaW1lb3V0ID0gZmFsc2U7XG4gICAgICAgICAgICAgICAgY29uc3QgaGFuZGxlID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICAgICAgICAgICAgICAgIGlzVGltZW91dCA9IHRydWU7XG4gICAgICAgICAgICAgICAgICAgIHJlamVjdCh0aW1lb3V0RXJyb3IpO1xuICAgICAgICAgICAgICAgIH0sIHRpbWVvdXQpO1xuICAgICAgICAgICAgICAgIHRyeSB7XG4gICAgICAgICAgICAgICAgICAgIGNvbnN0IHRpY2tldCA9IHlpZWxkIChpc1NlbWFwaG9yZShzeW5jKVxuICAgICAgICAgICAgICAgICAgICAgICAgPyBzeW5jLmFjcXVpcmUod2VpZ2h0LCBwcmlvcml0eSlcbiAgICAgICAgICAgICAgICAgICAgICAgIDogc3luYy5hY3F1aXJlKHByaW9yaXR5KSk7XG4gICAgICAgICAgICAgICAgICAgIGlmIChpc1RpbWVvdXQpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNvbnN0IHJlbGVhc2UgPSBBcnJheS5pc0FycmF5KHRpY2tldCkgPyB0aWNrZXRbMV0gOiB0aWNrZXQ7XG4gICAgICAgICAgICAgICAgICAgICAgICByZWxlYXNlKCk7XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAgICAgZWxzZSB7XG4gICAgICAgICAgICAgICAgICAgICAgICBjbGVhclRpbWVvdXQoaGFuZGxlKTtcbiAgICAgICAgICAgICAgICAgICAgICAgIHJlc29sdmUodGlja2V0KTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBjYXRjaCAoZSkge1xuICAgICAgICAgICAgICAgICAgICBpZiAoIWlzVGltZW91dCkge1xuICAgICAgICAgICAgICAgICAgICAgICAgY2xlYXJUaW1lb3V0KGhhbmRsZSk7XG4gICAgICAgICAgICAgICAgICAgICAgICByZWplY3QoZSk7XG4gICAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9KSk7XG4gICAgICAgIH0sXG4gICAgICAgIHJ1bkV4Y2x1c2l2ZShjYWxsYmFjaywgd2VpZ2h0LCBwcmlvcml0eSkge1xuICAgICAgICAgICAgcmV0dXJuIF9fYXdhaXRlcih0aGlzLCB2b2lkIDAsIHZvaWQgMCwgZnVuY3Rpb24qICgpIHtcbiAgICAgICAgICAgICAgICBsZXQgcmVsZWFzZSA9ICgpID0+IHVuZGVmaW5lZDtcbiAgICAgICAgICAgICAgICB0cnkge1xuICAgICAgICAgICAgICAgICAgICBjb25zdCB0aWNrZXQgPSB5aWVsZCB0aGlzLmFjcXVpcmUod2VpZ2h0LCBwcmlvcml0eSk7XG4gICAgICAgICAgICAgICAgICAgIGlmIChBcnJheS5pc0FycmF5KHRpY2tldCkpIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIHJlbGVhc2UgPSB0aWNrZXRbMV07XG4gICAgICAgICAgICAgICAgICAgICAgICByZXR1cm4geWllbGQgY2FsbGJhY2sodGlja2V0WzBdKTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgICAgICBlbHNlIHtcbiAgICAgICAgICAgICAgICAgICAgICAgIHJlbGVhc2UgPSB0aWNrZXQ7XG4gICAgICAgICAgICAgICAgICAgICAgICByZXR1cm4geWllbGQgY2FsbGJhY2soKTtcbiAgICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBmaW5hbGx5IHtcbiAgICAgICAgICAgICAgICAgICAgcmVsZWFzZSgpO1xuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH0pO1xuICAgICAgICB9LFxuICAgICAgICByZWxlYXNlKHdlaWdodCkge1xuICAgICAgICAgICAgc3luYy5yZWxlYXNlKHdlaWdodCk7XG4gICAgICAgIH0sXG4gICAgICAgIGNhbmNlbCgpIHtcbiAgICAgICAgICAgIHJldHVybiBzeW5jLmNhbmNlbCgpO1xuICAgICAgICB9LFxuICAgICAgICB3YWl0Rm9yVW5sb2NrOiAod2VpZ2h0T3JQcmlvcml0eSwgcHJpb3JpdHkpID0+IHtcbiAgICAgICAgICAgIGxldCB3ZWlnaHQ7XG4gICAgICAgICAgICBpZiAoaXNTZW1hcGhvcmUoc3luYykpIHtcbiAgICAgICAgICAgICAgICB3ZWlnaHQgPSB3ZWlnaHRPclByaW9yaXR5O1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgZWxzZSB7XG4gICAgICAgICAgICAgICAgd2VpZ2h0ID0gdW5kZWZpbmVkO1xuICAgICAgICAgICAgICAgIHByaW9yaXR5ID0gd2VpZ2h0T3JQcmlvcml0eTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGlmICh3ZWlnaHQgIT09IHVuZGVmaW5lZCAmJiB3ZWlnaHQgPD0gMCkge1xuICAgICAgICAgICAgICAgIHRocm93IG5ldyBFcnJvcihgaW52YWxpZCB3ZWlnaHQgJHt3ZWlnaHR9OiBtdXN0IGJlIHBvc2l0aXZlYCk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICByZXR1cm4gbmV3IFByb21pc2UoKHJlc29sdmUsIHJlamVjdCkgPT4ge1xuICAgICAgICAgICAgICAgIGNvbnN0IGhhbmRsZSA9IHNldFRpbWVvdXQoKCkgPT4gcmVqZWN0KHRpbWVvdXRFcnJvciksIHRpbWVvdXQpO1xuICAgICAgICAgICAgICAgIChpc1NlbWFwaG9yZShzeW5jKVxuICAgICAgICAgICAgICAgICAgICA/IHN5bmMud2FpdEZvclVubG9jayh3ZWlnaHQsIHByaW9yaXR5KVxuICAgICAgICAgICAgICAgICAgICA6IHN5bmMud2FpdEZvclVubG9jayhwcmlvcml0eSkpLnRoZW4oKCkgPT4ge1xuICAgICAgICAgICAgICAgICAgICBjbGVhclRpbWVvdXQoaGFuZGxlKTtcbiAgICAgICAgICAgICAgICAgICAgcmVzb2x2ZSgpO1xuICAgICAgICAgICAgICAgIH0pO1xuICAgICAgICAgICAgfSk7XG4gICAgICAgIH0sXG4gICAgICAgIGlzTG9ja2VkOiAoKSA9PiBzeW5jLmlzTG9ja2VkKCksXG4gICAgICAgIGdldFZhbHVlOiAoKSA9PiBzeW5jLmdldFZhbHVlKCksXG4gICAgICAgIHNldFZhbHVlOiAodmFsdWUpID0+IHN5bmMuc2V0VmFsdWUodmFsdWUpLFxuICAgIH07XG59XG5mdW5jdGlvbiBpc1NlbWFwaG9yZShzeW5jKSB7XG4gICAgcmV0dXJuIHN5bmMuZ2V0VmFsdWUgIT09IHVuZGVmaW5lZDtcbn1cblxuLy8gZXNsaW50LWRpc2FibGUtbmV4dC1saXNuZSBAdHlwZXNjcmlwdC1lc2xpbnQvZXhwbGljaXQtbW9kdWxlLWJvdW5kYXJ5LXR5cGVzXG5mdW5jdGlvbiB0cnlBY3F1aXJlKHN5bmMsIGFscmVhZHlBY3F1aXJlZEVycm9yID0gRV9BTFJFQURZX0xPQ0tFRCkge1xuICAgIC8vIGVzbGludC1kaXNhYmxlLW5leHQtbGluZSBAdHlwZXNjcmlwdC1lc2xpbnQvbm8tZXhwbGljaXQtYW55XG4gICAgcmV0dXJuIHdpdGhUaW1lb3V0KHN5bmMsIDAsIGFscmVhZHlBY3F1aXJlZEVycm9yKTtcbn1cblxuZXhwb3J0IHsgRV9BTFJFQURZX0xPQ0tFRCwgRV9DQU5DRUxFRCwgRV9USU1FT1VULCBNdXRleCwgU2VtYXBob3JlLCB0cnlBY3F1aXJlLCB3aXRoVGltZW91dCB9O1xuIiwidmFyIGhhcyA9IE9iamVjdC5wcm90b3R5cGUuaGFzT3duUHJvcGVydHk7XG5cbmV4cG9ydCBmdW5jdGlvbiBkZXF1YWwoZm9vLCBiYXIpIHtcblx0dmFyIGN0b3IsIGxlbjtcblx0aWYgKGZvbyA9PT0gYmFyKSByZXR1cm4gdHJ1ZTtcblxuXHRpZiAoZm9vICYmIGJhciAmJiAoY3Rvcj1mb28uY29uc3RydWN0b3IpID09PSBiYXIuY29uc3RydWN0b3IpIHtcblx0XHRpZiAoY3RvciA9PT0gRGF0ZSkgcmV0dXJuIGZvby5nZXRUaW1lKCkgPT09IGJhci5nZXRUaW1lKCk7XG5cdFx0aWYgKGN0b3IgPT09IFJlZ0V4cCkgcmV0dXJuIGZvby50b1N0cmluZygpID09PSBiYXIudG9TdHJpbmcoKTtcblxuXHRcdGlmIChjdG9yID09PSBBcnJheSkge1xuXHRcdFx0aWYgKChsZW49Zm9vLmxlbmd0aCkgPT09IGJhci5sZW5ndGgpIHtcblx0XHRcdFx0d2hpbGUgKGxlbi0tICYmIGRlcXVhbChmb29bbGVuXSwgYmFyW2xlbl0pKTtcblx0XHRcdH1cblx0XHRcdHJldHVybiBsZW4gPT09IC0xO1xuXHRcdH1cblxuXHRcdGlmICghY3RvciB8fCB0eXBlb2YgZm9vID09PSAnb2JqZWN0Jykge1xuXHRcdFx0bGVuID0gMDtcblx0XHRcdGZvciAoY3RvciBpbiBmb28pIHtcblx0XHRcdFx0aWYgKGhhcy5jYWxsKGZvbywgY3RvcikgJiYgKytsZW4gJiYgIWhhcy5jYWxsKGJhciwgY3RvcikpIHJldHVybiBmYWxzZTtcblx0XHRcdFx0aWYgKCEoY3RvciBpbiBiYXIpIHx8ICFkZXF1YWwoZm9vW2N0b3JdLCBiYXJbY3Rvcl0pKSByZXR1cm4gZmFsc2U7XG5cdFx0XHR9XG5cdFx0XHRyZXR1cm4gT2JqZWN0LmtleXMoYmFyKS5sZW5ndGggPT09IGxlbjtcblx0XHR9XG5cdH1cblxuXHRyZXR1cm4gZm9vICE9PSBmb28gJiYgYmFyICE9PSBiYXI7XG59XG4iLCJpbXBvcnQgeyBicm93c2VyIH0gZnJvbSBcIkB3eHQtZGV2L2Jyb3dzZXJcIjtcbmltcG9ydCB7IE11dGV4IH0gZnJvbSBcImFzeW5jLW11dGV4XCI7XG5pbXBvcnQgeyBkZXF1YWwgfSBmcm9tIFwiZGVxdWFsL2xpdGVcIjtcblxuLy8jcmVnaW9uIHNyYy9pbmRleC50c1xuLyoqXG4qIFNpbXBsaWZpZWQgc3RvcmFnZSBBUElzIHdpdGggc3VwcG9ydCBmb3IgdmVyc2lvbmVkIGZpZWxkcywgc25hcHNob3RzLCBtZXRhZGF0YSwgYW5kIGl0ZW0gZGVmaW5pdGlvbnMuXG4qXG4qIFNlZSBbdGhlIGd1aWRlXShodHRwczovL3d4dC5kZXYvc3RvcmFnZS5odG1sKSBmb3IgbW9yZSBpbmZvcm1hdGlvbi5cbiogQG1vZHVsZSBAd3h0LWRldi9zdG9yYWdlXG4qL1xuY29uc3Qgc3RvcmFnZSA9IGNyZWF0ZVN0b3JhZ2UoKTtcbmZ1bmN0aW9uIGNyZWF0ZVN0b3JhZ2UoKSB7XG5cdGNvbnN0IGRyaXZlcnMgPSB7XG5cdFx0bG9jYWw6IGNyZWF0ZURyaXZlcihcImxvY2FsXCIpLFxuXHRcdHNlc3Npb246IGNyZWF0ZURyaXZlcihcInNlc3Npb25cIiksXG5cdFx0c3luYzogY3JlYXRlRHJpdmVyKFwic3luY1wiKSxcblx0XHRtYW5hZ2VkOiBjcmVhdGVEcml2ZXIoXCJtYW5hZ2VkXCIpXG5cdH07XG5cdGNvbnN0IGdldERyaXZlciA9IChhcmVhKSA9PiB7XG5cdFx0Y29uc3QgZHJpdmVyID0gZHJpdmVyc1thcmVhXTtcblx0XHRpZiAoZHJpdmVyID09IG51bGwpIHtcblx0XHRcdGNvbnN0IGFyZWFOYW1lcyA9IE9iamVjdC5rZXlzKGRyaXZlcnMpLmpvaW4oXCIsIFwiKTtcblx0XHRcdHRocm93IEVycm9yKGBJbnZhbGlkIGFyZWEgXCIke2FyZWF9XCIuIE9wdGlvbnM6ICR7YXJlYU5hbWVzfWApO1xuXHRcdH1cblx0XHRyZXR1cm4gZHJpdmVyO1xuXHR9O1xuXHRjb25zdCByZXNvbHZlS2V5ID0gKGtleSkgPT4ge1xuXHRcdGNvbnN0IGRlbGltaW5hdG9ySW5kZXggPSBrZXkuaW5kZXhPZihcIjpcIik7XG5cdFx0Y29uc3QgZHJpdmVyQXJlYSA9IGtleS5zdWJzdHJpbmcoMCwgZGVsaW1pbmF0b3JJbmRleCk7XG5cdFx0Y29uc3QgZHJpdmVyS2V5ID0ga2V5LnN1YnN0cmluZyhkZWxpbWluYXRvckluZGV4ICsgMSk7XG5cdFx0aWYgKGRyaXZlcktleSA9PSBudWxsKSB0aHJvdyBFcnJvcihgU3RvcmFnZSBrZXkgc2hvdWxkIGJlIGluIHRoZSBmb3JtIG9mIFwiYXJlYTprZXlcIiwgYnV0IHJlY2VpdmVkIFwiJHtrZXl9XCJgKTtcblx0XHRyZXR1cm4ge1xuXHRcdFx0ZHJpdmVyQXJlYSxcblx0XHRcdGRyaXZlcktleSxcblx0XHRcdGRyaXZlcjogZ2V0RHJpdmVyKGRyaXZlckFyZWEpXG5cdFx0fTtcblx0fTtcblx0Y29uc3QgZ2V0TWV0YUtleSA9IChrZXkpID0+IGtleSArIFwiJFwiO1xuXHRjb25zdCBtZXJnZU1ldGEgPSAob2xkTWV0YSwgbmV3TWV0YSkgPT4ge1xuXHRcdGNvbnN0IG5ld0ZpZWxkcyA9IHsgLi4ub2xkTWV0YSB9O1xuXHRcdE9iamVjdC5lbnRyaWVzKG5ld01ldGEpLmZvckVhY2goKFtrZXksIHZhbHVlXSkgPT4ge1xuXHRcdFx0aWYgKHZhbHVlID09IG51bGwpIGRlbGV0ZSBuZXdGaWVsZHNba2V5XTtcblx0XHRcdGVsc2UgbmV3RmllbGRzW2tleV0gPSB2YWx1ZTtcblx0XHR9KTtcblx0XHRyZXR1cm4gbmV3RmllbGRzO1xuXHR9O1xuXHRjb25zdCBnZXRWYWx1ZU9yRmFsbGJhY2sgPSAodmFsdWUsIGZhbGxiYWNrKSA9PiB2YWx1ZSA/PyBmYWxsYmFjayA/PyBudWxsO1xuXHRjb25zdCBnZXRNZXRhVmFsdWUgPSAocHJvcGVydGllcykgPT4gdHlwZW9mIHByb3BlcnRpZXMgPT09IFwib2JqZWN0XCIgJiYgIUFycmF5LmlzQXJyYXkocHJvcGVydGllcykgPyBwcm9wZXJ0aWVzIDoge307XG5cdGNvbnN0IGdldEl0ZW0gPSBhc3luYyAoZHJpdmVyLCBkcml2ZXJLZXksIG9wdHMpID0+IHtcblx0XHRyZXR1cm4gZ2V0VmFsdWVPckZhbGxiYWNrKGF3YWl0IGRyaXZlci5nZXRJdGVtKGRyaXZlcktleSksIG9wdHM/LmZhbGxiYWNrID8/IG9wdHM/LmRlZmF1bHRWYWx1ZSk7XG5cdH07XG5cdGNvbnN0IGdldE1ldGEgPSBhc3luYyAoZHJpdmVyLCBkcml2ZXJLZXkpID0+IHtcblx0XHRjb25zdCBtZXRhS2V5ID0gZ2V0TWV0YUtleShkcml2ZXJLZXkpO1xuXHRcdHJldHVybiBnZXRNZXRhVmFsdWUoYXdhaXQgZHJpdmVyLmdldEl0ZW0obWV0YUtleSkpO1xuXHR9O1xuXHRjb25zdCBzZXRJdGVtID0gYXN5bmMgKGRyaXZlciwgZHJpdmVyS2V5LCB2YWx1ZSkgPT4ge1xuXHRcdGF3YWl0IGRyaXZlci5zZXRJdGVtKGRyaXZlcktleSwgdmFsdWUgPz8gbnVsbCk7XG5cdH07XG5cdGNvbnN0IHNldE1ldGEgPSBhc3luYyAoZHJpdmVyLCBkcml2ZXJLZXksIHByb3BlcnRpZXMpID0+IHtcblx0XHRjb25zdCBtZXRhS2V5ID0gZ2V0TWV0YUtleShkcml2ZXJLZXkpO1xuXHRcdGNvbnN0IGV4aXN0aW5nRmllbGRzID0gZ2V0TWV0YVZhbHVlKGF3YWl0IGRyaXZlci5nZXRJdGVtKG1ldGFLZXkpKTtcblx0XHRhd2FpdCBkcml2ZXIuc2V0SXRlbShtZXRhS2V5LCBtZXJnZU1ldGEoZXhpc3RpbmdGaWVsZHMsIHByb3BlcnRpZXMpKTtcblx0fTtcblx0Y29uc3QgcmVtb3ZlSXRlbSA9IGFzeW5jIChkcml2ZXIsIGRyaXZlcktleSwgb3B0cykgPT4ge1xuXHRcdGF3YWl0IGRyaXZlci5yZW1vdmVJdGVtKGRyaXZlcktleSk7XG5cdFx0aWYgKG9wdHM/LnJlbW92ZU1ldGEpIHtcblx0XHRcdGNvbnN0IG1ldGFLZXkgPSBnZXRNZXRhS2V5KGRyaXZlcktleSk7XG5cdFx0XHRhd2FpdCBkcml2ZXIucmVtb3ZlSXRlbShtZXRhS2V5KTtcblx0XHR9XG5cdH07XG5cdGNvbnN0IHJlbW92ZU1ldGEgPSBhc3luYyAoZHJpdmVyLCBkcml2ZXJLZXksIHByb3BlcnRpZXMpID0+IHtcblx0XHRjb25zdCBtZXRhS2V5ID0gZ2V0TWV0YUtleShkcml2ZXJLZXkpO1xuXHRcdGlmIChwcm9wZXJ0aWVzID09IG51bGwpIGF3YWl0IGRyaXZlci5yZW1vdmVJdGVtKG1ldGFLZXkpO1xuXHRcdGVsc2Uge1xuXHRcdFx0Y29uc3QgbmV3RmllbGRzID0gZ2V0TWV0YVZhbHVlKGF3YWl0IGRyaXZlci5nZXRJdGVtKG1ldGFLZXkpKTtcblx0XHRcdFtwcm9wZXJ0aWVzXS5mbGF0KCkuZm9yRWFjaCgoZmllbGQpID0+IGRlbGV0ZSBuZXdGaWVsZHNbZmllbGRdKTtcblx0XHRcdGF3YWl0IGRyaXZlci5zZXRJdGVtKG1ldGFLZXksIG5ld0ZpZWxkcyk7XG5cdFx0fVxuXHR9O1xuXHRjb25zdCB3YXRjaCA9IChkcml2ZXIsIGRyaXZlcktleSwgY2IpID0+IGRyaXZlci53YXRjaChkcml2ZXJLZXksIGNiKTtcblx0cmV0dXJuIHtcblx0XHRnZXRJdGVtOiBhc3luYyAoa2V5LCBvcHRzKSA9PiB7XG5cdFx0XHRjb25zdCB7IGRyaXZlciwgZHJpdmVyS2V5IH0gPSByZXNvbHZlS2V5KGtleSk7XG5cdFx0XHRyZXR1cm4gYXdhaXQgZ2V0SXRlbShkcml2ZXIsIGRyaXZlcktleSwgb3B0cyk7XG5cdFx0fSxcblx0XHRnZXRJdGVtczogYXN5bmMgKGtleXMpID0+IHtcblx0XHRcdGNvbnN0IGFyZWFUb0tleU1hcCA9IC8qIEBfX1BVUkVfXyAqLyBuZXcgTWFwKCk7XG5cdFx0XHRjb25zdCBrZXlUb09wdHNNYXAgPSAvKiBAX19QVVJFX18gKi8gbmV3IE1hcCgpO1xuXHRcdFx0Y29uc3Qgb3JkZXJlZEtleXMgPSBbXTtcblx0XHRcdGtleXMuZm9yRWFjaCgoa2V5KSA9PiB7XG5cdFx0XHRcdGxldCBrZXlTdHI7XG5cdFx0XHRcdGxldCBvcHRzO1xuXHRcdFx0XHRpZiAodHlwZW9mIGtleSA9PT0gXCJzdHJpbmdcIikga2V5U3RyID0ga2V5O1xuXHRcdFx0XHRlbHNlIGlmIChcImdldFZhbHVlXCIgaW4ga2V5KSB7XG5cdFx0XHRcdFx0a2V5U3RyID0ga2V5LmtleTtcblx0XHRcdFx0XHRvcHRzID0geyBmYWxsYmFjazoga2V5LmZhbGxiYWNrIH07XG5cdFx0XHRcdH0gZWxzZSB7XG5cdFx0XHRcdFx0a2V5U3RyID0ga2V5LmtleTtcblx0XHRcdFx0XHRvcHRzID0ga2V5Lm9wdGlvbnM7XG5cdFx0XHRcdH1cblx0XHRcdFx0b3JkZXJlZEtleXMucHVzaChrZXlTdHIpO1xuXHRcdFx0XHRjb25zdCB7IGRyaXZlckFyZWEsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShrZXlTdHIpO1xuXHRcdFx0XHRjb25zdCBhcmVhS2V5cyA9IGFyZWFUb0tleU1hcC5nZXQoZHJpdmVyQXJlYSkgPz8gW107XG5cdFx0XHRcdGFyZWFUb0tleU1hcC5zZXQoZHJpdmVyQXJlYSwgYXJlYUtleXMuY29uY2F0KGRyaXZlcktleSkpO1xuXHRcdFx0XHRrZXlUb09wdHNNYXAuc2V0KGtleVN0ciwgb3B0cyk7XG5cdFx0XHR9KTtcblx0XHRcdGNvbnN0IHJlc3VsdHNNYXAgPSAvKiBAX19QVVJFX18gKi8gbmV3IE1hcCgpO1xuXHRcdFx0YXdhaXQgUHJvbWlzZS5hbGwoQXJyYXkuZnJvbShhcmVhVG9LZXlNYXAuZW50cmllcygpKS5tYXAoYXN5bmMgKFtkcml2ZXJBcmVhLCBrZXlzXSkgPT4ge1xuXHRcdFx0XHQoYXdhaXQgZHJpdmVyc1tkcml2ZXJBcmVhXS5nZXRJdGVtcyhrZXlzKSkuZm9yRWFjaCgoZHJpdmVyUmVzdWx0KSA9PiB7XG5cdFx0XHRcdFx0Y29uc3Qga2V5ID0gYCR7ZHJpdmVyQXJlYX06JHtkcml2ZXJSZXN1bHQua2V5fWA7XG5cdFx0XHRcdFx0Y29uc3Qgb3B0cyA9IGtleVRvT3B0c01hcC5nZXQoa2V5KTtcblx0XHRcdFx0XHRjb25zdCB2YWx1ZSA9IGdldFZhbHVlT3JGYWxsYmFjayhkcml2ZXJSZXN1bHQudmFsdWUsIG9wdHM/LmZhbGxiYWNrID8/IG9wdHM/LmRlZmF1bHRWYWx1ZSk7XG5cdFx0XHRcdFx0cmVzdWx0c01hcC5zZXQoa2V5LCB2YWx1ZSk7XG5cdFx0XHRcdH0pO1xuXHRcdFx0fSkpO1xuXHRcdFx0cmV0dXJuIG9yZGVyZWRLZXlzLm1hcCgoa2V5KSA9PiAoe1xuXHRcdFx0XHRrZXksXG5cdFx0XHRcdHZhbHVlOiByZXN1bHRzTWFwLmdldChrZXkpXG5cdFx0XHR9KSk7XG5cdFx0fSxcblx0XHRnZXRNZXRhOiBhc3luYyAoa2V5KSA9PiB7XG5cdFx0XHRjb25zdCB7IGRyaXZlciwgZHJpdmVyS2V5IH0gPSByZXNvbHZlS2V5KGtleSk7XG5cdFx0XHRyZXR1cm4gYXdhaXQgZ2V0TWV0YShkcml2ZXIsIGRyaXZlcktleSk7XG5cdFx0fSxcblx0XHRnZXRNZXRhczogYXN5bmMgKGFyZ3MpID0+IHtcblx0XHRcdGNvbnN0IGtleXMgPSBhcmdzLm1hcCgoYXJnKSA9PiB7XG5cdFx0XHRcdGNvbnN0IGtleSA9IHR5cGVvZiBhcmcgPT09IFwic3RyaW5nXCIgPyBhcmcgOiBhcmcua2V5O1xuXHRcdFx0XHRjb25zdCB7IGRyaXZlckFyZWEsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShrZXkpO1xuXHRcdFx0XHRyZXR1cm4ge1xuXHRcdFx0XHRcdGtleSxcblx0XHRcdFx0XHRkcml2ZXJBcmVhLFxuXHRcdFx0XHRcdGRyaXZlcktleSxcblx0XHRcdFx0XHRkcml2ZXJNZXRhS2V5OiBnZXRNZXRhS2V5KGRyaXZlcktleSlcblx0XHRcdFx0fTtcblx0XHRcdH0pO1xuXHRcdFx0Y29uc3QgYXJlYVRvRHJpdmVyTWV0YUtleXNNYXAgPSBrZXlzLnJlZHVjZSgobWFwLCBrZXkpID0+IHtcblx0XHRcdFx0bWFwW2tleS5kcml2ZXJBcmVhXSA/Pz0gW107XG5cdFx0XHRcdG1hcFtrZXkuZHJpdmVyQXJlYV0ucHVzaChrZXkpO1xuXHRcdFx0XHRyZXR1cm4gbWFwO1xuXHRcdFx0fSwge30pO1xuXHRcdFx0Y29uc3QgcmVzdWx0c01hcCA9IHt9O1xuXHRcdFx0YXdhaXQgUHJvbWlzZS5hbGwoT2JqZWN0LmVudHJpZXMoYXJlYVRvRHJpdmVyTWV0YUtleXNNYXApLm1hcChhc3luYyAoW2FyZWEsIGtleXNdKSA9PiB7XG5cdFx0XHRcdGNvbnN0IGFyZWFSZXMgPSBhd2FpdCBicm93c2VyLnN0b3JhZ2VbYXJlYV0uZ2V0KGtleXMubWFwKChrZXkpID0+IGtleS5kcml2ZXJNZXRhS2V5KSk7XG5cdFx0XHRcdGtleXMuZm9yRWFjaCgoa2V5KSA9PiB7XG5cdFx0XHRcdFx0cmVzdWx0c01hcFtrZXkua2V5XSA9IGFyZWFSZXNba2V5LmRyaXZlck1ldGFLZXldID8/IHt9O1xuXHRcdFx0XHR9KTtcblx0XHRcdH0pKTtcblx0XHRcdHJldHVybiBrZXlzLm1hcCgoa2V5KSA9PiAoe1xuXHRcdFx0XHRrZXk6IGtleS5rZXksXG5cdFx0XHRcdG1ldGE6IHJlc3VsdHNNYXBba2V5LmtleV1cblx0XHRcdH0pKTtcblx0XHR9LFxuXHRcdHNldEl0ZW06IGFzeW5jIChrZXksIHZhbHVlKSA9PiB7XG5cdFx0XHRjb25zdCB7IGRyaXZlciwgZHJpdmVyS2V5IH0gPSByZXNvbHZlS2V5KGtleSk7XG5cdFx0XHRhd2FpdCBzZXRJdGVtKGRyaXZlciwgZHJpdmVyS2V5LCB2YWx1ZSk7XG5cdFx0fSxcblx0XHRzZXRJdGVtczogYXN5bmMgKGl0ZW1zKSA9PiB7XG5cdFx0XHRjb25zdCBhcmVhVG9LZXlWYWx1ZU1hcCA9IHt9O1xuXHRcdFx0aXRlbXMuZm9yRWFjaCgoaXRlbSkgPT4ge1xuXHRcdFx0XHRjb25zdCB7IGRyaXZlckFyZWEsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShcImtleVwiIGluIGl0ZW0gPyBpdGVtLmtleSA6IGl0ZW0uaXRlbS5rZXkpO1xuXHRcdFx0XHRhcmVhVG9LZXlWYWx1ZU1hcFtkcml2ZXJBcmVhXSA/Pz0gW107XG5cdFx0XHRcdGFyZWFUb0tleVZhbHVlTWFwW2RyaXZlckFyZWFdLnB1c2goe1xuXHRcdFx0XHRcdGtleTogZHJpdmVyS2V5LFxuXHRcdFx0XHRcdHZhbHVlOiBpdGVtLnZhbHVlXG5cdFx0XHRcdH0pO1xuXHRcdFx0fSk7XG5cdFx0XHRhd2FpdCBQcm9taXNlLmFsbChPYmplY3QuZW50cmllcyhhcmVhVG9LZXlWYWx1ZU1hcCkubWFwKGFzeW5jIChbZHJpdmVyQXJlYSwgdmFsdWVzXSkgPT4ge1xuXHRcdFx0XHRhd2FpdCBnZXREcml2ZXIoZHJpdmVyQXJlYSkuc2V0SXRlbXModmFsdWVzKTtcblx0XHRcdH0pKTtcblx0XHR9LFxuXHRcdHNldE1ldGE6IGFzeW5jIChrZXksIHByb3BlcnRpZXMpID0+IHtcblx0XHRcdGNvbnN0IHsgZHJpdmVyLCBkcml2ZXJLZXkgfSA9IHJlc29sdmVLZXkoa2V5KTtcblx0XHRcdGF3YWl0IHNldE1ldGEoZHJpdmVyLCBkcml2ZXJLZXksIHByb3BlcnRpZXMpO1xuXHRcdH0sXG5cdFx0c2V0TWV0YXM6IGFzeW5jIChpdGVtcykgPT4ge1xuXHRcdFx0Y29uc3QgYXJlYVRvTWV0YVVwZGF0ZXNNYXAgPSB7fTtcblx0XHRcdGl0ZW1zLmZvckVhY2goKGl0ZW0pID0+IHtcblx0XHRcdFx0Y29uc3QgeyBkcml2ZXJBcmVhLCBkcml2ZXJLZXkgfSA9IHJlc29sdmVLZXkoXCJrZXlcIiBpbiBpdGVtID8gaXRlbS5rZXkgOiBpdGVtLml0ZW0ua2V5KTtcblx0XHRcdFx0YXJlYVRvTWV0YVVwZGF0ZXNNYXBbZHJpdmVyQXJlYV0gPz89IFtdO1xuXHRcdFx0XHRhcmVhVG9NZXRhVXBkYXRlc01hcFtkcml2ZXJBcmVhXS5wdXNoKHtcblx0XHRcdFx0XHRrZXk6IGRyaXZlcktleSxcblx0XHRcdFx0XHRwcm9wZXJ0aWVzOiBpdGVtLm1ldGFcblx0XHRcdFx0fSk7XG5cdFx0XHR9KTtcblx0XHRcdGF3YWl0IFByb21pc2UuYWxsKE9iamVjdC5lbnRyaWVzKGFyZWFUb01ldGFVcGRhdGVzTWFwKS5tYXAoYXN5bmMgKFtzdG9yYWdlQXJlYSwgdXBkYXRlc10pID0+IHtcblx0XHRcdFx0Y29uc3QgZHJpdmVyID0gZ2V0RHJpdmVyKHN0b3JhZ2VBcmVhKTtcblx0XHRcdFx0Y29uc3QgbWV0YUtleXMgPSB1cGRhdGVzLm1hcCgoeyBrZXkgfSkgPT4gZ2V0TWV0YUtleShrZXkpKTtcblx0XHRcdFx0Y29uc3QgZXhpc3RpbmdNZXRhcyA9IGF3YWl0IGRyaXZlci5nZXRJdGVtcyhtZXRhS2V5cyk7XG5cdFx0XHRcdGNvbnN0IGV4aXN0aW5nTWV0YU1hcCA9IE9iamVjdC5mcm9tRW50cmllcyhleGlzdGluZ01ldGFzLm1hcCgoeyBrZXksIHZhbHVlIH0pID0+IFtrZXksIGdldE1ldGFWYWx1ZSh2YWx1ZSldKSk7XG5cdFx0XHRcdGNvbnN0IG1ldGFVcGRhdGVzID0gdXBkYXRlcy5tYXAoKHsga2V5LCBwcm9wZXJ0aWVzIH0pID0+IHtcblx0XHRcdFx0XHRjb25zdCBtZXRhS2V5ID0gZ2V0TWV0YUtleShrZXkpO1xuXHRcdFx0XHRcdHJldHVybiB7XG5cdFx0XHRcdFx0XHRrZXk6IG1ldGFLZXksXG5cdFx0XHRcdFx0XHR2YWx1ZTogbWVyZ2VNZXRhKGV4aXN0aW5nTWV0YU1hcFttZXRhS2V5XSA/PyB7fSwgcHJvcGVydGllcylcblx0XHRcdFx0XHR9O1xuXHRcdFx0XHR9KTtcblx0XHRcdFx0YXdhaXQgZHJpdmVyLnNldEl0ZW1zKG1ldGFVcGRhdGVzKTtcblx0XHRcdH0pKTtcblx0XHR9LFxuXHRcdHJlbW92ZUl0ZW06IGFzeW5jIChrZXksIG9wdHMpID0+IHtcblx0XHRcdGNvbnN0IHsgZHJpdmVyLCBkcml2ZXJLZXkgfSA9IHJlc29sdmVLZXkoa2V5KTtcblx0XHRcdGF3YWl0IHJlbW92ZUl0ZW0oZHJpdmVyLCBkcml2ZXJLZXksIG9wdHMpO1xuXHRcdH0sXG5cdFx0cmVtb3ZlSXRlbXM6IGFzeW5jIChrZXlzKSA9PiB7XG5cdFx0XHRjb25zdCBhcmVhVG9LZXlzTWFwID0ge307XG5cdFx0XHRrZXlzLmZvckVhY2goKGtleSkgPT4ge1xuXHRcdFx0XHRsZXQga2V5U3RyO1xuXHRcdFx0XHRsZXQgb3B0cztcblx0XHRcdFx0aWYgKHR5cGVvZiBrZXkgPT09IFwic3RyaW5nXCIpIGtleVN0ciA9IGtleTtcblx0XHRcdFx0ZWxzZSBpZiAoXCJnZXRWYWx1ZVwiIGluIGtleSkga2V5U3RyID0ga2V5LmtleTtcblx0XHRcdFx0ZWxzZSBpZiAoXCJpdGVtXCIgaW4ga2V5KSB7XG5cdFx0XHRcdFx0a2V5U3RyID0ga2V5Lml0ZW0ua2V5O1xuXHRcdFx0XHRcdG9wdHMgPSBrZXkub3B0aW9ucztcblx0XHRcdFx0fSBlbHNlIHtcblx0XHRcdFx0XHRrZXlTdHIgPSBrZXkua2V5O1xuXHRcdFx0XHRcdG9wdHMgPSBrZXkub3B0aW9ucztcblx0XHRcdFx0fVxuXHRcdFx0XHRjb25zdCB7IGRyaXZlckFyZWEsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShrZXlTdHIpO1xuXHRcdFx0XHRhcmVhVG9LZXlzTWFwW2RyaXZlckFyZWFdID8/PSBbXTtcblx0XHRcdFx0YXJlYVRvS2V5c01hcFtkcml2ZXJBcmVhXS5wdXNoKGRyaXZlcktleSk7XG5cdFx0XHRcdGlmIChvcHRzPy5yZW1vdmVNZXRhKSBhcmVhVG9LZXlzTWFwW2RyaXZlckFyZWFdLnB1c2goZ2V0TWV0YUtleShkcml2ZXJLZXkpKTtcblx0XHRcdH0pO1xuXHRcdFx0YXdhaXQgUHJvbWlzZS5hbGwoT2JqZWN0LmVudHJpZXMoYXJlYVRvS2V5c01hcCkubWFwKGFzeW5jIChbZHJpdmVyQXJlYSwga2V5c10pID0+IHtcblx0XHRcdFx0YXdhaXQgZ2V0RHJpdmVyKGRyaXZlckFyZWEpLnJlbW92ZUl0ZW1zKGtleXMpO1xuXHRcdFx0fSkpO1xuXHRcdH0sXG5cdFx0Y2xlYXI6IGFzeW5jIChiYXNlKSA9PiB7XG5cdFx0XHRhd2FpdCBnZXREcml2ZXIoYmFzZSkuY2xlYXIoKTtcblx0XHR9LFxuXHRcdHJlbW92ZU1ldGE6IGFzeW5jIChrZXksIHByb3BlcnRpZXMpID0+IHtcblx0XHRcdGNvbnN0IHsgZHJpdmVyLCBkcml2ZXJLZXkgfSA9IHJlc29sdmVLZXkoa2V5KTtcblx0XHRcdGF3YWl0IHJlbW92ZU1ldGEoZHJpdmVyLCBkcml2ZXJLZXksIHByb3BlcnRpZXMpO1xuXHRcdH0sXG5cdFx0c25hcHNob3Q6IGFzeW5jIChiYXNlLCBvcHRzKSA9PiB7XG5cdFx0XHRjb25zdCBkYXRhID0gYXdhaXQgZ2V0RHJpdmVyKGJhc2UpLnNuYXBzaG90KCk7XG5cdFx0XHRvcHRzPy5leGNsdWRlS2V5cz8uZm9yRWFjaCgoa2V5KSA9PiB7XG5cdFx0XHRcdGRlbGV0ZSBkYXRhW2tleV07XG5cdFx0XHRcdGRlbGV0ZSBkYXRhW2dldE1ldGFLZXkoa2V5KV07XG5cdFx0XHR9KTtcblx0XHRcdHJldHVybiBkYXRhO1xuXHRcdH0sXG5cdFx0cmVzdG9yZVNuYXBzaG90OiBhc3luYyAoYmFzZSwgZGF0YSkgPT4ge1xuXHRcdFx0YXdhaXQgZ2V0RHJpdmVyKGJhc2UpLnJlc3RvcmVTbmFwc2hvdChkYXRhKTtcblx0XHR9LFxuXHRcdHdhdGNoOiAoa2V5LCBjYikgPT4ge1xuXHRcdFx0Y29uc3QgeyBkcml2ZXIsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShrZXkpO1xuXHRcdFx0cmV0dXJuIHdhdGNoKGRyaXZlciwgZHJpdmVyS2V5LCBjYik7XG5cdFx0fSxcblx0XHR1bndhdGNoKCkge1xuXHRcdFx0T2JqZWN0LnZhbHVlcyhkcml2ZXJzKS5mb3JFYWNoKChkcml2ZXIpID0+IHtcblx0XHRcdFx0ZHJpdmVyLnVud2F0Y2goKTtcblx0XHRcdH0pO1xuXHRcdH0sXG5cdFx0ZGVmaW5lSXRlbTogKGtleSwgb3B0cykgPT4ge1xuXHRcdFx0Y29uc3QgeyBkcml2ZXIsIGRyaXZlcktleSB9ID0gcmVzb2x2ZUtleShrZXkpO1xuXHRcdFx0Y29uc3QgeyB2ZXJzaW9uOiB0YXJnZXRWZXJzaW9uID0gMSwgbWlncmF0aW9ucyA9IHt9LCBvbk1pZ3JhdGlvbkNvbXBsZXRlLCBkZWJ1ZyA9IGZhbHNlIH0gPSBvcHRzID8/IHt9O1xuXHRcdFx0aWYgKHRhcmdldFZlcnNpb24gPCAxKSB0aHJvdyBFcnJvcihcIlN0b3JhZ2UgaXRlbSB2ZXJzaW9uIGNhbm5vdCBiZSBsZXNzIHRoYW4gMS4gSW5pdGlhbCB2ZXJzaW9ucyBzaG91bGQgYmUgc2V0IHRvIDEsIG5vdCAwLlwiKTtcblx0XHRcdGxldCBuZWVkc1ZlcnNpb25TZXQgPSBmYWxzZTtcblx0XHRcdGNvbnN0IG1pZ3JhdGUgPSBhc3luYyAoKSA9PiB7XG5cdFx0XHRcdGNvbnN0IGRyaXZlck1ldGFLZXkgPSBnZXRNZXRhS2V5KGRyaXZlcktleSk7XG5cdFx0XHRcdGNvbnN0IFt7IHZhbHVlIH0sIHsgdmFsdWU6IG1ldGEgfV0gPSBhd2FpdCBkcml2ZXIuZ2V0SXRlbXMoW2RyaXZlcktleSwgZHJpdmVyTWV0YUtleV0pO1xuXHRcdFx0XHRuZWVkc1ZlcnNpb25TZXQgPSB2YWx1ZSA9PSBudWxsICYmIG1ldGE/LnYgPT0gbnVsbCAmJiAhIXRhcmdldFZlcnNpb247XG5cdFx0XHRcdGlmICh2YWx1ZSA9PSBudWxsKSByZXR1cm47XG5cdFx0XHRcdGNvbnN0IGN1cnJlbnRWZXJzaW9uID0gbWV0YT8udiA/PyAxO1xuXHRcdFx0XHRpZiAoY3VycmVudFZlcnNpb24gPiB0YXJnZXRWZXJzaW9uKSB0aHJvdyBFcnJvcihgVmVyc2lvbiBkb3duZ3JhZGUgZGV0ZWN0ZWQgKHYke2N1cnJlbnRWZXJzaW9ufSAtPiB2JHt0YXJnZXRWZXJzaW9ufSkgZm9yIFwiJHtrZXl9XCJgKTtcblx0XHRcdFx0aWYgKGN1cnJlbnRWZXJzaW9uID09PSB0YXJnZXRWZXJzaW9uKSByZXR1cm47XG5cdFx0XHRcdGlmIChkZWJ1ZykgY29uc29sZS5kZWJ1ZyhgW0B3eHQtZGV2L3N0b3JhZ2VdIFJ1bm5pbmcgc3RvcmFnZSBtaWdyYXRpb24gZm9yICR7a2V5fTogdiR7Y3VycmVudFZlcnNpb259IC0+IHYke3RhcmdldFZlcnNpb259YCk7XG5cdFx0XHRcdGNvbnN0IG1pZ3JhdGlvbnNUb1J1biA9IEFycmF5LmZyb20oeyBsZW5ndGg6IHRhcmdldFZlcnNpb24gLSBjdXJyZW50VmVyc2lvbiB9LCAoXywgaSkgPT4gY3VycmVudFZlcnNpb24gKyBpICsgMSk7XG5cdFx0XHRcdGxldCBtaWdyYXRlZFZhbHVlID0gdmFsdWU7XG5cdFx0XHRcdGZvciAoY29uc3QgbWlncmF0ZVRvVmVyc2lvbiBvZiBtaWdyYXRpb25zVG9SdW4pIHRyeSB7XG5cdFx0XHRcdFx0bWlncmF0ZWRWYWx1ZSA9IGF3YWl0IG1pZ3JhdGlvbnM/LlttaWdyYXRlVG9WZXJzaW9uXT8uKG1pZ3JhdGVkVmFsdWUpID8/IG1pZ3JhdGVkVmFsdWU7XG5cdFx0XHRcdFx0aWYgKGRlYnVnKSBjb25zb2xlLmRlYnVnKGBbQHd4dC1kZXYvc3RvcmFnZV0gU3RvcmFnZSBtaWdyYXRpb24gcHJvY2Vzc2VkIGZvciB2ZXJzaW9uOiB2JHttaWdyYXRlVG9WZXJzaW9ufWApO1xuXHRcdFx0XHR9IGNhdGNoIChlcnIpIHtcblx0XHRcdFx0XHR0aHJvdyBuZXcgTWlncmF0aW9uRXJyb3Ioa2V5LCBtaWdyYXRlVG9WZXJzaW9uLCB7IGNhdXNlOiBlcnIgfSk7XG5cdFx0XHRcdH1cblx0XHRcdFx0YXdhaXQgZHJpdmVyLnNldEl0ZW1zKFt7XG5cdFx0XHRcdFx0a2V5OiBkcml2ZXJLZXksXG5cdFx0XHRcdFx0dmFsdWU6IG1pZ3JhdGVkVmFsdWVcblx0XHRcdFx0fSwge1xuXHRcdFx0XHRcdGtleTogZHJpdmVyTWV0YUtleSxcblx0XHRcdFx0XHR2YWx1ZToge1xuXHRcdFx0XHRcdFx0Li4ubWV0YSxcblx0XHRcdFx0XHRcdHY6IHRhcmdldFZlcnNpb25cblx0XHRcdFx0XHR9XG5cdFx0XHRcdH1dKTtcblx0XHRcdFx0aWYgKGRlYnVnKSBjb25zb2xlLmRlYnVnKGBbQHd4dC1kZXYvc3RvcmFnZV0gU3RvcmFnZSBtaWdyYXRpb24gY29tcGxldGVkIGZvciAke2tleX0gdiR7dGFyZ2V0VmVyc2lvbn1gLCB7IG1pZ3JhdGVkVmFsdWUgfSk7XG5cdFx0XHRcdG9uTWlncmF0aW9uQ29tcGxldGU/LihtaWdyYXRlZFZhbHVlLCB0YXJnZXRWZXJzaW9uKTtcblx0XHRcdH07XG5cdFx0XHRjb25zdCBtaWdyYXRpb25zRG9uZSA9IG9wdHM/Lm1pZ3JhdGlvbnMgPT0gbnVsbCA/IFByb21pc2UucmVzb2x2ZSgpIDogbWlncmF0ZSgpLmNhdGNoKChlcnIpID0+IHtcblx0XHRcdFx0Y29uc29sZS5lcnJvcihgW0B3eHQtZGV2L3N0b3JhZ2VdIE1pZ3JhdGlvbiBmYWlsZWQgZm9yICR7a2V5fWAsIGVycik7XG5cdFx0XHR9KTtcblx0XHRcdGNvbnN0IGluaXRNdXRleCA9IG5ldyBNdXRleCgpO1xuXHRcdFx0Y29uc3QgZ2V0RmFsbGJhY2sgPSAoKSA9PiBvcHRzPy5mYWxsYmFjayA/PyBvcHRzPy5kZWZhdWx0VmFsdWUgPz8gbnVsbDtcblx0XHRcdGNvbnN0IGdldE9ySW5pdFZhbHVlID0gKCkgPT4gaW5pdE11dGV4LnJ1bkV4Y2x1c2l2ZShhc3luYyAoKSA9PiB7XG5cdFx0XHRcdGNvbnN0IHZhbHVlID0gYXdhaXQgZHJpdmVyLmdldEl0ZW0oZHJpdmVyS2V5KTtcblx0XHRcdFx0aWYgKHZhbHVlICE9IG51bGwgfHwgb3B0cz8uaW5pdCA9PSBudWxsKSByZXR1cm4gdmFsdWU7XG5cdFx0XHRcdGNvbnN0IG5ld1ZhbHVlID0gYXdhaXQgb3B0cy5pbml0KCk7XG5cdFx0XHRcdGF3YWl0IGRyaXZlci5zZXRJdGVtKGRyaXZlcktleSwgbmV3VmFsdWUpO1xuXHRcdFx0XHRpZiAodmFsdWUgPT0gbnVsbCAmJiB0YXJnZXRWZXJzaW9uID4gMSkgYXdhaXQgc2V0TWV0YShkcml2ZXIsIGRyaXZlcktleSwgeyB2OiB0YXJnZXRWZXJzaW9uIH0pO1xuXHRcdFx0XHRyZXR1cm4gbmV3VmFsdWU7XG5cdFx0XHR9KTtcblx0XHRcdG1pZ3JhdGlvbnNEb25lLnRoZW4oZ2V0T3JJbml0VmFsdWUpO1xuXHRcdFx0cmV0dXJuIHtcblx0XHRcdFx0a2V5LFxuXHRcdFx0XHRnZXQgZGVmYXVsdFZhbHVlKCkge1xuXHRcdFx0XHRcdHJldHVybiBnZXRGYWxsYmFjaygpO1xuXHRcdFx0XHR9LFxuXHRcdFx0XHRnZXQgZmFsbGJhY2soKSB7XG5cdFx0XHRcdFx0cmV0dXJuIGdldEZhbGxiYWNrKCk7XG5cdFx0XHRcdH0sXG5cdFx0XHRcdGdldFZhbHVlOiBhc3luYyAoKSA9PiB7XG5cdFx0XHRcdFx0YXdhaXQgbWlncmF0aW9uc0RvbmU7XG5cdFx0XHRcdFx0aWYgKG9wdHM/LmluaXQpIHJldHVybiBhd2FpdCBnZXRPckluaXRWYWx1ZSgpO1xuXHRcdFx0XHRcdGVsc2UgcmV0dXJuIGF3YWl0IGdldEl0ZW0oZHJpdmVyLCBkcml2ZXJLZXksIG9wdHMpO1xuXHRcdFx0XHR9LFxuXHRcdFx0XHRnZXRNZXRhOiBhc3luYyAoKSA9PiB7XG5cdFx0XHRcdFx0YXdhaXQgbWlncmF0aW9uc0RvbmU7XG5cdFx0XHRcdFx0cmV0dXJuIGF3YWl0IGdldE1ldGEoZHJpdmVyLCBkcml2ZXJLZXkpO1xuXHRcdFx0XHR9LFxuXHRcdFx0XHRzZXRWYWx1ZTogYXN5bmMgKHZhbHVlKSA9PiB7XG5cdFx0XHRcdFx0YXdhaXQgbWlncmF0aW9uc0RvbmU7XG5cdFx0XHRcdFx0aWYgKG5lZWRzVmVyc2lvblNldCkge1xuXHRcdFx0XHRcdFx0bmVlZHNWZXJzaW9uU2V0ID0gZmFsc2U7XG5cdFx0XHRcdFx0XHRhd2FpdCBQcm9taXNlLmFsbChbc2V0SXRlbShkcml2ZXIsIGRyaXZlcktleSwgdmFsdWUpLCBzZXRNZXRhKGRyaXZlciwgZHJpdmVyS2V5LCB7IHY6IHRhcmdldFZlcnNpb24gfSldKTtcblx0XHRcdFx0XHR9IGVsc2UgYXdhaXQgc2V0SXRlbShkcml2ZXIsIGRyaXZlcktleSwgdmFsdWUpO1xuXHRcdFx0XHR9LFxuXHRcdFx0XHRzZXRNZXRhOiBhc3luYyAocHJvcGVydGllcykgPT4ge1xuXHRcdFx0XHRcdGF3YWl0IG1pZ3JhdGlvbnNEb25lO1xuXHRcdFx0XHRcdHJldHVybiBhd2FpdCBzZXRNZXRhKGRyaXZlciwgZHJpdmVyS2V5LCBwcm9wZXJ0aWVzKTtcblx0XHRcdFx0fSxcblx0XHRcdFx0cmVtb3ZlVmFsdWU6IGFzeW5jIChvcHRzKSA9PiB7XG5cdFx0XHRcdFx0YXdhaXQgbWlncmF0aW9uc0RvbmU7XG5cdFx0XHRcdFx0cmV0dXJuIGF3YWl0IHJlbW92ZUl0ZW0oZHJpdmVyLCBkcml2ZXJLZXksIG9wdHMpO1xuXHRcdFx0XHR9LFxuXHRcdFx0XHRyZW1vdmVNZXRhOiBhc3luYyAocHJvcGVydGllcykgPT4ge1xuXHRcdFx0XHRcdGF3YWl0IG1pZ3JhdGlvbnNEb25lO1xuXHRcdFx0XHRcdHJldHVybiBhd2FpdCByZW1vdmVNZXRhKGRyaXZlciwgZHJpdmVyS2V5LCBwcm9wZXJ0aWVzKTtcblx0XHRcdFx0fSxcblx0XHRcdFx0d2F0Y2g6IChjYikgPT4gd2F0Y2goZHJpdmVyLCBkcml2ZXJLZXksIChuZXdWYWx1ZSwgb2xkVmFsdWUpID0+IGNiKG5ld1ZhbHVlID8/IGdldEZhbGxiYWNrKCksIG9sZFZhbHVlID8/IGdldEZhbGxiYWNrKCkpKSxcblx0XHRcdFx0bWlncmF0ZVxuXHRcdFx0fTtcblx0XHR9XG5cdH07XG59XG5mdW5jdGlvbiBjcmVhdGVEcml2ZXIoc3RvcmFnZUFyZWEpIHtcblx0Y29uc3QgZ2V0U3RvcmFnZUFyZWEgPSAoKSA9PiB7XG5cdFx0aWYgKGJyb3dzZXIucnVudGltZSA9PSBudWxsKSB0aHJvdyBFcnJvcihgJ3d4dC9zdG9yYWdlJyBtdXN0IGJlIGxvYWRlZCBpbiBhIHdlYiBleHRlbnNpb24gZW52aXJvbm1lbnRcblxuIC0gSWYgdGhyb3duIGR1cmluZyBhIGJ1aWxkLCBzZWUgaHR0cHM6Ly9naXRodWIuY29tL3d4dC1kZXYvd3h0L2lzc3Vlcy8zNzFcbiAtIElmIHRocm93biBkdXJpbmcgdGVzdHMsIG1vY2sgJ3d4dC9icm93c2VyJyBjb3JyZWN0bHkuIFNlZSBodHRwczovL3d4dC5kZXYvZ3VpZGUvZ28tZnVydGhlci90ZXN0aW5nLmh0bWxcbmApO1xuXHRcdGlmIChicm93c2VyLnN0b3JhZ2UgPT0gbnVsbCkgdGhyb3cgRXJyb3IoXCJZb3UgbXVzdCBhZGQgdGhlICdzdG9yYWdlJyBwZXJtaXNzaW9uIHRvIHlvdXIgbWFuaWZlc3QgdG8gdXNlICd3eHQvc3RvcmFnZSdcIik7XG5cdFx0Y29uc3QgYXJlYSA9IGJyb3dzZXIuc3RvcmFnZVtzdG9yYWdlQXJlYV07XG5cdFx0aWYgKGFyZWEgPT0gbnVsbCkgdGhyb3cgRXJyb3IoYFwiYnJvd3Nlci5zdG9yYWdlLiR7c3RvcmFnZUFyZWF9XCIgaXMgdW5kZWZpbmVkYCk7XG5cdFx0cmV0dXJuIGFyZWE7XG5cdH07XG5cdGNvbnN0IHdhdGNoTGlzdGVuZXJzID0gLyogQF9fUFVSRV9fICovIG5ldyBTZXQoKTtcblx0cmV0dXJuIHtcblx0XHRnZXRJdGVtOiBhc3luYyAoa2V5KSA9PiB7XG5cdFx0XHRyZXR1cm4gKGF3YWl0IGdldFN0b3JhZ2VBcmVhKCkuZ2V0KGtleSkpW2tleV07XG5cdFx0fSxcblx0XHRnZXRJdGVtczogYXN5bmMgKGtleXMpID0+IHtcblx0XHRcdGNvbnN0IHJlc3VsdCA9IGF3YWl0IGdldFN0b3JhZ2VBcmVhKCkuZ2V0KGtleXMpO1xuXHRcdFx0cmV0dXJuIGtleXMubWFwKChrZXkpID0+ICh7XG5cdFx0XHRcdGtleSxcblx0XHRcdFx0dmFsdWU6IHJlc3VsdFtrZXldID8/IG51bGxcblx0XHRcdH0pKTtcblx0XHR9LFxuXHRcdHNldEl0ZW06IGFzeW5jIChrZXksIHZhbHVlKSA9PiB7XG5cdFx0XHRpZiAodmFsdWUgPT0gbnVsbCkgYXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5yZW1vdmUoa2V5KTtcblx0XHRcdGVsc2UgYXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5zZXQoeyBba2V5XTogdmFsdWUgfSk7XG5cdFx0fSxcblx0XHRzZXRJdGVtczogYXN5bmMgKHZhbHVlcykgPT4ge1xuXHRcdFx0Y29uc3QgbWFwID0gdmFsdWVzLnJlZHVjZSgobWFwLCB7IGtleSwgdmFsdWUgfSkgPT4ge1xuXHRcdFx0XHRtYXBba2V5XSA9IHZhbHVlO1xuXHRcdFx0XHRyZXR1cm4gbWFwO1xuXHRcdFx0fSwge30pO1xuXHRcdFx0YXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5zZXQobWFwKTtcblx0XHR9LFxuXHRcdHJlbW92ZUl0ZW06IGFzeW5jIChrZXkpID0+IHtcblx0XHRcdGF3YWl0IGdldFN0b3JhZ2VBcmVhKCkucmVtb3ZlKGtleSk7XG5cdFx0fSxcblx0XHRyZW1vdmVJdGVtczogYXN5bmMgKGtleXMpID0+IHtcblx0XHRcdGF3YWl0IGdldFN0b3JhZ2VBcmVhKCkucmVtb3ZlKGtleXMpO1xuXHRcdH0sXG5cdFx0Y2xlYXI6IGFzeW5jICgpID0+IHtcblx0XHRcdGF3YWl0IGdldFN0b3JhZ2VBcmVhKCkuY2xlYXIoKTtcblx0XHR9LFxuXHRcdHNuYXBzaG90OiBhc3luYyAoKSA9PiB7XG5cdFx0XHRyZXR1cm4gYXdhaXQgZ2V0U3RvcmFnZUFyZWEoKS5nZXQoKTtcblx0XHR9LFxuXHRcdHJlc3RvcmVTbmFwc2hvdDogYXN5bmMgKGRhdGEpID0+IHtcblx0XHRcdGF3YWl0IGdldFN0b3JhZ2VBcmVhKCkuc2V0KGRhdGEpO1xuXHRcdH0sXG5cdFx0d2F0Y2goa2V5LCBjYikge1xuXHRcdFx0Y29uc3QgbGlzdGVuZXIgPSAoY2hhbmdlcykgPT4ge1xuXHRcdFx0XHRjb25zdCBjaGFuZ2UgPSBjaGFuZ2VzW2tleV07XG5cdFx0XHRcdGlmIChjaGFuZ2UgPT0gbnVsbCB8fCBkZXF1YWwoY2hhbmdlLm5ld1ZhbHVlLCBjaGFuZ2Uub2xkVmFsdWUpKSByZXR1cm47XG5cdFx0XHRcdGNiKGNoYW5nZS5uZXdWYWx1ZSA/PyBudWxsLCBjaGFuZ2Uub2xkVmFsdWUgPz8gbnVsbCk7XG5cdFx0XHR9O1xuXHRcdFx0Z2V0U3RvcmFnZUFyZWEoKS5vbkNoYW5nZWQuYWRkTGlzdGVuZXIobGlzdGVuZXIpO1xuXHRcdFx0d2F0Y2hMaXN0ZW5lcnMuYWRkKGxpc3RlbmVyKTtcblx0XHRcdHJldHVybiAoKSA9PiB7XG5cdFx0XHRcdGdldFN0b3JhZ2VBcmVhKCkub25DaGFuZ2VkLnJlbW92ZUxpc3RlbmVyKGxpc3RlbmVyKTtcblx0XHRcdFx0d2F0Y2hMaXN0ZW5lcnMuZGVsZXRlKGxpc3RlbmVyKTtcblx0XHRcdH07XG5cdFx0fSxcblx0XHR1bndhdGNoKCkge1xuXHRcdFx0d2F0Y2hMaXN0ZW5lcnMuZm9yRWFjaCgobGlzdGVuZXIpID0+IHtcblx0XHRcdFx0Z2V0U3RvcmFnZUFyZWEoKS5vbkNoYW5nZWQucmVtb3ZlTGlzdGVuZXIobGlzdGVuZXIpO1xuXHRcdFx0fSk7XG5cdFx0XHR3YXRjaExpc3RlbmVycy5jbGVhcigpO1xuXHRcdH1cblx0fTtcbn1cbnZhciBNaWdyYXRpb25FcnJvciA9IGNsYXNzIGV4dGVuZHMgRXJyb3Ige1xuXHRjb25zdHJ1Y3RvcihrZXksIHZlcnNpb24sIG9wdGlvbnMpIHtcblx0XHRzdXBlcihgdiR7dmVyc2lvbn0gbWlncmF0aW9uIGZhaWxlZCBmb3IgXCIke2tleX1cImAsIG9wdGlvbnMpO1xuXHRcdHRoaXMua2V5ID0ga2V5O1xuXHRcdHRoaXMudmVyc2lvbiA9IHZlcnNpb247XG5cdH1cbn07XG5cbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgTWlncmF0aW9uRXJyb3IsIHN0b3JhZ2UgfTsiLCJpbXBvcnQgdHlwZSB7IFBsYXRmb3JtSWQsIFRyZWVOb2RlIH0gZnJvbSBcIi4vdHlwZXNcIjtcblxuZXhwb3J0IGludGVyZmFjZSBDb252ZXJzYXRpb25SZWNvcmQge1xuICBwbGF0Zm9ybTogUGxhdGZvcm1JZDtcbiAgY29udmVyc2F0aW9uSWQ6IHN0cmluZztcbiAgdXJsOiBzdHJpbmc7XG4gIGNyZWF0ZWRBdDogbnVtYmVyO1xuICB1cGRhdGVkQXQ6IG51bWJlcjtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHVwc2VydENvbnZlcnNhdGlvbihyZWNvcmQ6IENvbnZlcnNhdGlvblJlY29yZCkge1xuICBjb25zdCBleGlzdGluZyA9IGF3YWl0IGdldENvbnZlcnNhdGlvbihyZWNvcmQucGxhdGZvcm0sIHJlY29yZC5jb252ZXJzYXRpb25JZCk7XG5cbiAgYXdhaXQgc3RvcmFnZS5zZXRJdGVtKGdldENvbnZlcnNhdGlvbktleShyZWNvcmQucGxhdGZvcm0sIHJlY29yZC5jb252ZXJzYXRpb25JZCksIHtcbiAgICAuLi5yZWNvcmQsXG4gICAgY3JlYXRlZEF0OiBleGlzdGluZz8uY3JlYXRlZEF0ID8/IHJlY29yZC5jcmVhdGVkQXQsXG4gICAgdXBkYXRlZEF0OiByZWNvcmQudXBkYXRlZEF0XG4gIH0pO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2V0Q29udmVyc2F0aW9uKFxuICBwbGF0Zm9ybTogUGxhdGZvcm1JZCxcbiAgY29udmVyc2F0aW9uSWQ6IHN0cmluZ1xuKSB7XG4gIHJldHVybiBzdG9yYWdlLmdldEl0ZW08Q29udmVyc2F0aW9uUmVjb3JkPihcbiAgICBnZXRDb252ZXJzYXRpb25LZXkocGxhdGZvcm0sIGNvbnZlcnNhdGlvbklkKVxuICApO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZ2V0Q29udmVyc2F0aW9uTm9kZXMoXG4gIHBsYXRmb3JtOiBQbGF0Zm9ybUlkLFxuICBjb252ZXJzYXRpb25JZDogc3RyaW5nXG4pIHtcbiAgcmV0dXJuIChcbiAgICAoYXdhaXQgc3RvcmFnZS5nZXRJdGVtPFRyZWVOb2RlW10+KGdldE5vZGVzS2V5KHBsYXRmb3JtLCBjb252ZXJzYXRpb25JZCkpKSA/P1xuICAgIFtdXG4gICk7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiB1cHNlcnRDb252ZXJzYXRpb25Ob2RlKG5vZGU6IFRyZWVOb2RlKSB7XG4gIGNvbnN0IG5vZGVzID0gYXdhaXQgZ2V0Q29udmVyc2F0aW9uTm9kZXMobm9kZS5wbGF0Zm9ybSwgbm9kZS5jb252ZXJzYXRpb25JZCk7XG4gIGNvbnN0IGV4aXN0aW5nSW5kZXggPSBub2Rlcy5maW5kSW5kZXgoKGNhbmRpZGF0ZSkgPT4ge1xuICAgIGlmIChjYW5kaWRhdGUuaWQgPT09IG5vZGUuaWQpIHtcbiAgICAgIHJldHVybiB0cnVlO1xuICAgIH1cblxuICAgIHJldHVybiBCb29sZWFuKFxuICAgICAgbm9kZS5zb3VyY2VNZXNzYWdlSWQgJiZcbiAgICAgICAgY2FuZGlkYXRlLnNvdXJjZU1lc3NhZ2VJZCAmJlxuICAgICAgICBub2RlLnNvdXJjZU1lc3NhZ2VJZCA9PT0gY2FuZGlkYXRlLnNvdXJjZU1lc3NhZ2VJZFxuICAgICk7XG4gIH0pO1xuXG4gIGNvbnN0IG5leHROb2RlcyA9XG4gICAgZXhpc3RpbmdJbmRleCA+PSAwXG4gICAgICA/IG5vZGVzLm1hcCgoY2FuZGlkYXRlLCBpbmRleCkgPT5cbiAgICAgICAgICBpbmRleCA9PT0gZXhpc3RpbmdJbmRleFxuICAgICAgICAgICAgPyB7IC4uLmNhbmRpZGF0ZSwgLi4ubm9kZSwgY3JlYXRlZEF0OiBjYW5kaWRhdGUuY3JlYXRlZEF0IH1cbiAgICAgICAgICAgIDogY2FuZGlkYXRlXG4gICAgICAgIClcbiAgICAgIDogWy4uLm5vZGVzLCBub2RlXTtcblxuICBuZXh0Tm9kZXMuc29ydCgobGVmdCwgcmlnaHQpID0+IHtcbiAgICBpZiAobGVmdC5vcmRlciAhPT0gcmlnaHQub3JkZXIpIHtcbiAgICAgIHJldHVybiBsZWZ0Lm9yZGVyIC0gcmlnaHQub3JkZXI7XG4gICAgfVxuXG4gICAgcmV0dXJuIGxlZnQuY3JlYXRlZEF0IC0gcmlnaHQuY3JlYXRlZEF0O1xuICB9KTtcblxuICBhd2FpdCBzdG9yYWdlLnNldEl0ZW0oZ2V0Tm9kZXNLZXkobm9kZS5wbGF0Zm9ybSwgbm9kZS5jb252ZXJzYXRpb25JZCksIG5leHROb2Rlcyk7XG4gIHJldHVybiBuZXh0Tm9kZXM7XG59XG5cbmZ1bmN0aW9uIGdldENvbnZlcnNhdGlvbktleShcbiAgcGxhdGZvcm06IFBsYXRmb3JtSWQsXG4gIGNvbnZlcnNhdGlvbklkOiBzdHJpbmdcbik6IGBsb2NhbDoke3N0cmluZ31gIHtcbiAgcmV0dXJuIGBsb2NhbDpjb252ZXJzYXRpb246JHtwbGF0Zm9ybX06JHtjb252ZXJzYXRpb25JZH1gO1xufVxuXG5mdW5jdGlvbiBnZXROb2Rlc0tleShcbiAgcGxhdGZvcm06IFBsYXRmb3JtSWQsXG4gIGNvbnZlcnNhdGlvbklkOiBzdHJpbmdcbik6IGBsb2NhbDoke3N0cmluZ31gIHtcbiAgcmV0dXJuIGBsb2NhbDpub2Rlczoke3BsYXRmb3JtfToke2NvbnZlcnNhdGlvbklkfWA7XG59XG4iLCJpbXBvcnQge1xuICBleHRyYWN0RG91YmFvVXNlck1lc3NhZ2VUZXh0LFxuICBmaW5kUHJldmlvdXNEb3ViYW9Vc2VyTWVzc2FnZSxcbiAgZ2V0RG91YmFvQ29udmVyc2F0aW9uSWQsXG4gIGdldERvdWJhb01lc3NhZ2VFbGVtZW50cyxcbiAgZ2V0RG91YmFvVXNlck1lc3NhZ2VFbGVtZW50cyxcbiAgaXNEb3ViYW9Vc2VyTWVzc2FnZUVsZW1lbnQsXG4gIGlzRG91YmFvUGFnZVxufSBmcm9tIFwiLi9kb3ViYW9cIjtcbmltcG9ydCB7XG4gIGdldENvbnZlcnNhdGlvbk5vZGVzLFxuICB1cHNlcnRDb252ZXJzYXRpb24sXG4gIHVwc2VydENvbnZlcnNhdGlvbk5vZGVcbn0gZnJvbSBcIi4uL2NvcmUvY2F0YWxvZ3VlLXN0b3JhZ2VcIjtcbmltcG9ydCB7IGhhc2hUZXh0IH0gZnJvbSBcIi4uL2NvcmUvdGV4dFwiO1xuaW1wb3J0IHR5cGUgeyBSZWxhdGlvblNvdXJjZSwgVHJlZU5vZGUgfSBmcm9tIFwiLi4vY29yZS90eXBlc1wiO1xuXG5jb25zdCBQTEFURk9STSA9IFwiZG91YmFvXCI7XG5jb25zdCBGT0xMT1dfVVBfVFRMX01TID0gNSAqIDYwICogMTAwMDtcbmNvbnN0IFBFTkRJTkdfTUVTU0FHRV9UVExfTVMgPSAyICogNjAgKiAxMDAwO1xuY29uc3QgTUVTU0FHRV9TRVRUTEVfTVMgPSA1MDA7XG5jb25zdCBERUJVR19QUkVGSVggPSBcIltBSSBDYXRhbG9ndWVdW0RvdWJhb11cIjtcblxuaW50ZXJmYWNlIFBlbmRpbmdGb2xsb3dVcCB7XG4gIHBhcmVudE5vZGVJZDogc3RyaW5nO1xuICBjb252ZXJzYXRpb25JZDogc3RyaW5nO1xuICBjcmVhdGVkQXQ6IG51bWJlcjtcbn1cblxuaW50ZXJmYWNlIFBlbmRpbmdVc2VyTWVzc2FnZSB7XG4gIGNvbnZlcnNhdGlvbklkOiBzdHJpbmc7XG4gIGVsZW1lbnQ6IEhUTUxFbGVtZW50O1xuICBzb3VyY2VNZXNzYWdlSWQ6IHN0cmluZztcbiAgdGV4dDogc3RyaW5nO1xuICB0ZXh0SGFzaDogc3RyaW5nO1xuICBwYXJlbnRJZDogc3RyaW5nIHwgbnVsbDtcbiAgcmVsYXRpb25Tb3VyY2U6IFJlbGF0aW9uU291cmNlO1xuICBvcmRlcjogbnVtYmVyO1xuICBjcmVhdGVkQXQ6IG51bWJlcjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBEb3ViYW9DYXRhbG9ndWVDb250cm9sbGVyIHtcbiAgZGlzY29ubmVjdCgpOiB2b2lkO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIFN0YXJ0RG91YmFvQ2F0YWxvZ3VlT3B0aW9ucyB7XG4gIG9uTm9kZXNDaGFuZ2Uobm9kZXM6IFRyZWVOb2RlW10pOiB2b2lkO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gc3RhcnREb3ViYW9DYXRhbG9ndWUoe1xuICBvbk5vZGVzQ2hhbmdlXG59OiBTdGFydERvdWJhb0NhdGFsb2d1ZU9wdGlvbnMpOiBEb3ViYW9DYXRhbG9ndWVDb250cm9sbGVyIHwgbnVsbCB7XG4gIGNvbnN0IHN0YXRlID0gY3JlYXRlRG91YmFvQ2F0YWxvZ3VlU3RhdGUob25Ob2Rlc0NoYW5nZSk7XG4gIHN0YXRlLnN0YXJ0KCk7XG5cbiAgcmV0dXJuIHtcbiAgICBkaXNjb25uZWN0KCkge1xuICAgICAgc3RhdGUuc3RvcCgpO1xuICAgIH1cbiAgfTtcbn1cblxuZnVuY3Rpb24gY3JlYXRlRG91YmFvQ2F0YWxvZ3VlU3RhdGUob25Ob2Rlc0NoYW5nZTogKG5vZGVzOiBUcmVlTm9kZVtdKSA9PiB2b2lkKSB7XG4gIGxldCBjdXJyZW50Q29udmVyc2F0aW9uSWQ6IHN0cmluZyB8IG51bGwgPSBudWxsO1xuICBsZXQgcGVuZGluZ0ZvbGxvd1VwOiBQZW5kaW5nRm9sbG93VXAgfCBudWxsID0gbnVsbDtcbiAgbGV0IHBlbmRpbmdVc2VyTWVzc2FnZTogUGVuZGluZ1VzZXJNZXNzYWdlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBpc1NjYW5uaW5nID0gZmFsc2U7XG5cbiAgY29uc3Qgb2JzZXJ2ZXIgPSBuZXcgTXV0YXRpb25PYnNlcnZlcigoKSA9PiB7XG4gICAgdm9pZCBzY2FuKCk7XG4gIH0pO1xuXG4gIGZ1bmN0aW9uIHN0YXJ0KCkge1xuICAgIGRlYnVnKFwic3RhcnQgY29udHJvbGxlclwiLCB7XG4gICAgICBocmVmOiB3aW5kb3cubG9jYXRpb24uaHJlZixcbiAgICAgIGlzRG91YmFvUGFnZTogaXNEb3ViYW9QYWdlKClcbiAgICB9KTtcbiAgICBkb2N1bWVudC5hZGRFdmVudExpc3RlbmVyKFwiY2xpY2tcIiwgaGFuZGxlQ2xpY2ssIHRydWUpO1xuICAgIG9ic2VydmVyLm9ic2VydmUoZG9jdW1lbnQuZG9jdW1lbnRFbGVtZW50LCB7XG4gICAgICBjaGlsZExpc3Q6IHRydWUsXG4gICAgICBzdWJ0cmVlOiB0cnVlLFxuICAgICAgYXR0cmlidXRlczogdHJ1ZSxcbiAgICAgIGF0dHJpYnV0ZUZpbHRlcjogW1wiYXJpYS1sYWJlbFwiLCBcInRpdGxlXCIsIFwiZGF0YS1sb2FkaW5nXCIsIFwiZGF0YS1zdGF0ZVwiXVxuICAgIH0pO1xuICAgIHZvaWQgc2NhbigpO1xuICB9XG5cbiAgZnVuY3Rpb24gc3RvcCgpIHtcbiAgICBkZWJ1ZyhcInN0b3AgY29udHJvbGxlclwiKTtcbiAgICBkb2N1bWVudC5yZW1vdmVFdmVudExpc3RlbmVyKFwiY2xpY2tcIiwgaGFuZGxlQ2xpY2ssIHRydWUpO1xuICAgIG9ic2VydmVyLmRpc2Nvbm5lY3QoKTtcbiAgfVxuXG4gIGFzeW5jIGZ1bmN0aW9uIHNjYW4oKSB7XG4gICAgaWYgKGlzU2Nhbm5pbmcgfHwgIWlzRG91YmFvUGFnZSgpKSB7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgaXNTY2FubmluZyA9IHRydWU7XG5cbiAgICB0cnkge1xuICAgICAgY29uc3QgY29udmVyc2F0aW9uSWQgPSBnZXREb3ViYW9Db252ZXJzYXRpb25JZCgpO1xuXG4gICAgICBpZiAoIWNvbnZlcnNhdGlvbklkIHx8IGlzUHJvdmlzaW9uYWxDb252ZXJzYXRpb25JZChjb252ZXJzYXRpb25JZCkpIHtcbiAgICAgICAgZGVidWcoXCJza2lwIHNjYW4gd2l0aG91dCBmaW5hbCBjb252ZXJzYXRpb24gaWRcIiwge1xuICAgICAgICAgIGhyZWY6IHdpbmRvdy5sb2NhdGlvbi5ocmVmLFxuICAgICAgICAgIGNvbnZlcnNhdGlvbklkXG4gICAgICAgIH0pO1xuICAgICAgICByZXNldFBlbmRpbmdTdGF0ZSgpO1xuICAgICAgICBvbk5vZGVzQ2hhbmdlKFtdKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuXG4gICAgICBpZiAoY29udmVyc2F0aW9uSWQgIT09IGN1cnJlbnRDb252ZXJzYXRpb25JZCkge1xuICAgICAgICBkZWJ1ZyhcImNvbnZlcnNhdGlvbiBjaGFuZ2VkXCIsIHtcbiAgICAgICAgICBwcmV2aW91c0NvbnZlcnNhdGlvbklkOiBjdXJyZW50Q29udmVyc2F0aW9uSWQsXG4gICAgICAgICAgY29udmVyc2F0aW9uSWRcbiAgICAgICAgfSk7XG4gICAgICAgIGN1cnJlbnRDb252ZXJzYXRpb25JZCA9IGNvbnZlcnNhdGlvbklkO1xuICAgICAgICByZXNldFBlbmRpbmdTdGF0ZSgpO1xuICAgICAgICBvbk5vZGVzQ2hhbmdlKGF3YWl0IGdldENvbnZlcnNhdGlvbk5vZGVzKFBMQVRGT1JNLCBjb252ZXJzYXRpb25JZCkpO1xuICAgICAgfVxuXG4gICAgICBhd2FpdCB1cHNlcnRDb252ZXJzYXRpb24oe1xuICAgICAgICBwbGF0Zm9ybTogUExBVEZPUk0sXG4gICAgICAgIGNvbnZlcnNhdGlvbklkLFxuICAgICAgICB1cmw6IHdpbmRvdy5sb2NhdGlvbi5ocmVmLFxuICAgICAgICBjcmVhdGVkQXQ6IERhdGUubm93KCksXG4gICAgICAgIHVwZGF0ZWRBdDogRGF0ZS5ub3coKVxuICAgICAgfSk7XG5cbiAgICAgIGxldCBkaWRDb21taXQgPSBmYWxzZTtcblxuICAgICAgZG8ge1xuICAgICAgICBleHBpcmVQZW5kaW5nU3RhdGUoKTtcbiAgICAgICAgYXdhaXQgY2FwdHVyZU5leHRVc2VyTWVzc2FnZShjb252ZXJzYXRpb25JZCk7XG4gICAgICAgIGRpZENvbW1pdCA9IGF3YWl0IGNvbW1pdFBlbmRpbmdNZXNzYWdlSWZTdGFibGUoY29udmVyc2F0aW9uSWQpO1xuICAgICAgfSB3aGlsZSAoZGlkQ29tbWl0KTtcbiAgICB9IGZpbmFsbHkge1xuICAgICAgaXNTY2FubmluZyA9IGZhbHNlO1xuICAgIH1cbiAgfVxuXG4gIGZ1bmN0aW9uIGhhbmRsZUNsaWNrKGV2ZW50OiBNb3VzZUV2ZW50KSB7XG4gICAgY29uc3QgdGFyZ2V0ID0gZXZlbnQudGFyZ2V0O1xuXG4gICAgaWYgKCEodGFyZ2V0IGluc3RhbmNlb2YgSFRNTEVsZW1lbnQpKSB7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgYnV0dG9uID0gdGFyZ2V0LmNsb3Nlc3QoXCJidXR0b25cIik7XG5cbiAgICBpZiAoIWJ1dHRvbiB8fCBidXR0b24udGV4dENvbnRlbnQ/LnRyaW0oKSAhPT0gXCLov73pl65cIikge1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGRlYnVnKFwiZm9sbG93LXVwIGJ1dHRvbiBjbGlja2VkXCIsIHtcbiAgICAgIHRleHQ6IGJ1dHRvbi50ZXh0Q29udGVudD8udHJpbSgpXG4gICAgfSk7XG4gICAgdm9pZCBjYXB0dXJlRm9sbG93VXBGcm9tQnV0dG9uKGJ1dHRvbik7XG4gIH1cblxuICBhc3luYyBmdW5jdGlvbiBjYXB0dXJlRm9sbG93VXBGcm9tQnV0dG9uKGJ1dHRvbjogSFRNTEJ1dHRvbkVsZW1lbnQpIHtcbiAgICBjb25zdCBjb252ZXJzYXRpb25JZCA9IGdldERvdWJhb0NvbnZlcnNhdGlvbklkKCk7XG5cbiAgICBpZiAoIWNvbnZlcnNhdGlvbklkKSB7XG4gICAgICBkZWJ1ZyhcImlnbm9yZSBmb2xsb3ctdXAgY2xpY2sgd2l0aG91dCBjb252ZXJzYXRpb24gaWRcIik7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgYXNzaXN0YW50TWVzc2FnZSA9IGZpbmRBc3Npc3RhbnRNZXNzYWdlRm9yRm9sbG93VXBCdXR0b24oYnV0dG9uKTtcblxuICAgIGlmICghYXNzaXN0YW50TWVzc2FnZSkge1xuICAgICAgZGVidWcoXCJmb2xsb3ctdXAgY2xpY2sgaGFzIG5vIGFzc2lzdGFudCBtZXNzYWdlIGNvbnRhaW5lclwiKTtcbiAgICAgIHBlbmRpbmdGb2xsb3dVcCA9IG51bGw7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3QgdXNlck1lc3NhZ2UgPSBmaW5kUHJldmlvdXNEb3ViYW9Vc2VyTWVzc2FnZShhc3Npc3RhbnRNZXNzYWdlKTtcbiAgICBjb25zdCB1c2VyU291cmNlTWVzc2FnZUlkID0gdXNlck1lc3NhZ2U/LmRhdGFzZXQubWVzc2FnZUlkO1xuXG4gICAgaWYgKCF1c2VyU291cmNlTWVzc2FnZUlkKSB7XG4gICAgICBkZWJ1ZyhcImZvbGxvdy11cCBjbGljayBoYXMgbm8gcHJldmlvdXMgdXNlciBtZXNzYWdlXCIsIHtcbiAgICAgICAgYXNzaXN0YW50U291cmNlTWVzc2FnZUlkOiBhc3Npc3RhbnRNZXNzYWdlLmRhdGFzZXQubWVzc2FnZUlkID8/IG51bGxcbiAgICAgIH0pO1xuICAgICAgcGVuZGluZ0ZvbGxvd1VwID0gbnVsbDtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCBwYXJlbnROb2RlID0gKGF3YWl0IGdldENvbnZlcnNhdGlvbk5vZGVzKFBMQVRGT1JNLCBjb252ZXJzYXRpb25JZCkpLmZpbmQoXG4gICAgICAobm9kZSkgPT4gbm9kZS5zb3VyY2VNZXNzYWdlSWQgPT09IHVzZXJTb3VyY2VNZXNzYWdlSWRcbiAgICApO1xuICAgIGNvbnN0IHBhcmVudE5vZGVJZCA9XG4gICAgICBwYXJlbnROb2RlPy5pZCA/PyBjcmVhdGVOb2RlSWQoY29udmVyc2F0aW9uSWQsIHVzZXJTb3VyY2VNZXNzYWdlSWQsIDAsIFwiXCIpO1xuXG4gICAgcGVuZGluZ0ZvbGxvd1VwID0ge1xuICAgICAgcGFyZW50Tm9kZUlkLFxuICAgICAgY29udmVyc2F0aW9uSWQsXG4gICAgICBjcmVhdGVkQXQ6IERhdGUubm93KClcbiAgICB9O1xuXG4gICAgZGVidWcoXCJjYXB0dXJlIGZvbGxvdy11cCBjb250ZXh0XCIsIHtcbiAgICAgIGNvbnZlcnNhdGlvbklkLFxuICAgICAgcGFyZW50Tm9kZUlkLFxuICAgICAgcGFyZW50Tm9kZUZvdW5kOiBCb29sZWFuKHBhcmVudE5vZGUpLFxuICAgICAgdXNlclNvdXJjZU1lc3NhZ2VJZCxcbiAgICAgIGFzc2lzdGFudFNvdXJjZU1lc3NhZ2VJZDogYXNzaXN0YW50TWVzc2FnZS5kYXRhc2V0Lm1lc3NhZ2VJZCA/PyBudWxsXG4gICAgfSk7XG4gIH1cblxuICBhc3luYyBmdW5jdGlvbiBjYXB0dXJlTmV4dFVzZXJNZXNzYWdlKGNvbnZlcnNhdGlvbklkOiBzdHJpbmcpIHtcbiAgICBpZiAocGVuZGluZ1VzZXJNZXNzYWdlKSB7XG4gICAgICBkZWJ1ZyhcInBlbmRpbmcgdXNlciBtZXNzYWdlIGFscmVhZHkgZXhpc3RzXCIsIHtcbiAgICAgICAgc291cmNlTWVzc2FnZUlkOiBwZW5kaW5nVXNlck1lc3NhZ2Uuc291cmNlTWVzc2FnZUlkLFxuICAgICAgICB0ZXh0OiBwZW5kaW5nVXNlck1lc3NhZ2UudGV4dFxuICAgICAgfSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgY29uc3Qgbm9kZXMgPSBhd2FpdCBnZXRDb252ZXJzYXRpb25Ob2RlcyhQTEFURk9STSwgY29udmVyc2F0aW9uSWQpO1xuICAgIGNvbnN0IGtub3duU291cmNlTWVzc2FnZUlkcyA9IG5ldyBTZXQoXG4gICAgICBub2Rlc1xuICAgICAgICAubWFwKChub2RlKSA9PiBub2RlLnNvdXJjZU1lc3NhZ2VJZClcbiAgICAgICAgLmZpbHRlcigoc291cmNlTWVzc2FnZUlkKTogc291cmNlTWVzc2FnZUlkIGlzIHN0cmluZyA9PlxuICAgICAgICAgIEJvb2xlYW4oc291cmNlTWVzc2FnZUlkKVxuICAgICAgICApXG4gICAgKTtcbiAgICBjb25zdCB1c2VyRWxlbWVudHMgPSBnZXREb3ViYW9Vc2VyTWVzc2FnZUVsZW1lbnRzKCk7XG5cbiAgICBkZWJ1ZyhcInNjYW4gdXNlciBtZXNzYWdlc1wiLCB7XG4gICAgICBjb252ZXJzYXRpb25JZCxcbiAgICAgIHRvdGFsVXNlck1lc3NhZ2VzOiB1c2VyRWxlbWVudHMubGVuZ3RoLFxuICAgICAga25vd25Vc2VyTWVzc2FnZXM6IGtub3duU291cmNlTWVzc2FnZUlkcy5zaXplXG4gICAgfSk7XG5cbiAgICBmb3IgKGNvbnN0IFtpbmRleCwgZWxlbWVudF0gb2YgdXNlckVsZW1lbnRzLmVudHJpZXMoKSkge1xuICAgICAgY29uc3Qgc291cmNlTWVzc2FnZUlkID0gZWxlbWVudC5kYXRhc2V0Lm1lc3NhZ2VJZDtcblxuICAgICAgaWYgKCFzb3VyY2VNZXNzYWdlSWQgfHwga25vd25Tb3VyY2VNZXNzYWdlSWRzLmhhcyhzb3VyY2VNZXNzYWdlSWQpKSB7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuXG4gICAgICBjb25zdCBzdGFibGVNZXNzYWdlID0gYXdhaXQgY29sbGVjdFN0YWJsZVVzZXJNZXNzYWdlKGVsZW1lbnQpO1xuXG4gICAgICBpZiAoIXN0YWJsZU1lc3NhZ2UpIHtcbiAgICAgICAgZGVidWcoXCJza2lwIHVuc3RhYmxlIHVzZXIgbWVzc2FnZVwiLCB7XG4gICAgICAgICAgc291cmNlTWVzc2FnZUlkXG4gICAgICAgIH0pO1xuICAgICAgICBjb250aW51ZTtcbiAgICAgIH1cblxuICAgICAgY29uc3QgZm9sbG93VXAgPSBjb25zdW1lVmFsaWRQZW5kaW5nRm9sbG93VXAoY29udmVyc2F0aW9uSWQpO1xuXG4gICAgICBwZW5kaW5nVXNlck1lc3NhZ2UgPSB7XG4gICAgICAgIGNvbnZlcnNhdGlvbklkLFxuICAgICAgICBlbGVtZW50LFxuICAgICAgICBzb3VyY2VNZXNzYWdlSWQ6IHN0YWJsZU1lc3NhZ2Uuc291cmNlTWVzc2FnZUlkLFxuICAgICAgICB0ZXh0OiBzdGFibGVNZXNzYWdlLnRleHQsXG4gICAgICAgIHRleHRIYXNoOiBhd2FpdCBoYXNoVGV4dChzdGFibGVNZXNzYWdlLnRleHQpLFxuICAgICAgICBwYXJlbnRJZDogZm9sbG93VXA/LnBhcmVudE5vZGVJZCA/PyBudWxsLFxuICAgICAgICByZWxhdGlvblNvdXJjZTogZm9sbG93VXAgPyBcImFkYXB0ZXJcIiA6IFwidW5rbm93blwiLFxuICAgICAgICBvcmRlcjogaW5kZXggKyAxLFxuICAgICAgICBjcmVhdGVkQXQ6IERhdGUubm93KClcbiAgICAgIH07XG4gICAgICBkZWJ1ZyhcImNhcHR1cmUgcGVuZGluZyB1c2VyIG1lc3NhZ2VcIiwge1xuICAgICAgICBjb252ZXJzYXRpb25JZCxcbiAgICAgICAgc291cmNlTWVzc2FnZUlkOiBwZW5kaW5nVXNlck1lc3NhZ2Uuc291cmNlTWVzc2FnZUlkLFxuICAgICAgICB0ZXh0OiBwZW5kaW5nVXNlck1lc3NhZ2UudGV4dCxcbiAgICAgICAgcGFyZW50SWQ6IHBlbmRpbmdVc2VyTWVzc2FnZS5wYXJlbnRJZCxcbiAgICAgICAgcmVsYXRpb25Tb3VyY2U6IHBlbmRpbmdVc2VyTWVzc2FnZS5yZWxhdGlvblNvdXJjZSxcbiAgICAgICAgb3JkZXI6IHBlbmRpbmdVc2VyTWVzc2FnZS5vcmRlclxuICAgICAgfSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gY29tbWl0UGVuZGluZ01lc3NhZ2VJZlN0YWJsZShjb252ZXJzYXRpb25JZDogc3RyaW5nKSB7XG4gICAgaWYgKFxuICAgICAgIXBlbmRpbmdVc2VyTWVzc2FnZSB8fFxuICAgICAgcGVuZGluZ1VzZXJNZXNzYWdlLmNvbnZlcnNhdGlvbklkICE9PSBjb252ZXJzYXRpb25JZFxuICAgICkge1xuICAgICAgcmV0dXJuIGZhbHNlO1xuICAgIH1cblxuICAgIGlmICghcGVuZGluZ1VzZXJNZXNzYWdlLmVsZW1lbnQuaXNDb25uZWN0ZWQpIHtcbiAgICAgIGRlYnVnKFwiZGlzY2FyZCBwZW5kaW5nIHVzZXIgbWVzc2FnZSBiZWNhdXNlIGVsZW1lbnQgZGlzY29ubmVjdGVkXCIsIHtcbiAgICAgICAgc291cmNlTWVzc2FnZUlkOiBwZW5kaW5nVXNlck1lc3NhZ2Uuc291cmNlTWVzc2FnZUlkXG4gICAgICB9KTtcbiAgICAgIHBlbmRpbmdVc2VyTWVzc2FnZSA9IG51bGw7XG4gICAgICByZXR1cm4gZmFsc2U7XG4gICAgfVxuXG4gICAgaWYgKCFpc0Fzc2lzdGFudEFmdGVyVXNlclN0YWJsZShwZW5kaW5nVXNlck1lc3NhZ2UuZWxlbWVudCkpIHtcbiAgICAgIGRlYnVnKFwicGVuZGluZyB1c2VyIG1lc3NhZ2Ugd2FpdHMgZm9yIHN0YWJsZSBhc3Npc3RhbnRcIiwge1xuICAgICAgICBzb3VyY2VNZXNzYWdlSWQ6IHBlbmRpbmdVc2VyTWVzc2FnZS5zb3VyY2VNZXNzYWdlSWQsXG4gICAgICAgIHRleHQ6IHBlbmRpbmdVc2VyTWVzc2FnZS50ZXh0XG4gICAgICB9KTtcbiAgICAgIHJldHVybiBmYWxzZTtcbiAgICB9XG5cbiAgICBjb25zdCBub2RlOiBUcmVlTm9kZSA9IHtcbiAgICAgIGlkOiBjcmVhdGVOb2RlSWQoXG4gICAgICAgIGNvbnZlcnNhdGlvbklkLFxuICAgICAgICBwZW5kaW5nVXNlck1lc3NhZ2Uuc291cmNlTWVzc2FnZUlkLFxuICAgICAgICBwZW5kaW5nVXNlck1lc3NhZ2Uub3JkZXIsXG4gICAgICAgIHBlbmRpbmdVc2VyTWVzc2FnZS50ZXh0SGFzaFxuICAgICAgKSxcbiAgICAgIHBsYXRmb3JtOiBQTEFURk9STSxcbiAgICAgIGNvbnZlcnNhdGlvbklkLFxuICAgICAgdGV4dDogcGVuZGluZ1VzZXJNZXNzYWdlLnRleHQsXG4gICAgICB0ZXh0SGFzaDogcGVuZGluZ1VzZXJNZXNzYWdlLnRleHRIYXNoLFxuICAgICAgcGFyZW50SWQ6IHBlbmRpbmdVc2VyTWVzc2FnZS5wYXJlbnRJZCxcbiAgICAgIG9yZGVyOiBwZW5kaW5nVXNlck1lc3NhZ2Uub3JkZXIsXG4gICAgICByZWxhdGlvblNvdXJjZTogcGVuZGluZ1VzZXJNZXNzYWdlLnJlbGF0aW9uU291cmNlLFxuICAgICAgY29sbGFwc2VkOiBmYWxzZSxcbiAgICAgIGNyZWF0ZWRBdDogcGVuZGluZ1VzZXJNZXNzYWdlLmNyZWF0ZWRBdCxcbiAgICAgIHVwZGF0ZWRBdDogRGF0ZS5ub3coKSxcbiAgICAgIHNvdXJjZU1lc3NhZ2VJZDogcGVuZGluZ1VzZXJNZXNzYWdlLnNvdXJjZU1lc3NhZ2VJZCxcbiAgICAgIHNvdXJjZUlkVHlwZTogXCJkYXRhLW1lc3NhZ2UtaWRcIlxuICAgIH07XG5cbiAgICBjb25zdCBub2RlcyA9IGF3YWl0IHVwc2VydENvbnZlcnNhdGlvbk5vZGUobm9kZSk7XG4gICAgcGVuZGluZ0ZvbGxvd1VwID0gbnVsbDtcbiAgICBwZW5kaW5nVXNlck1lc3NhZ2UgPSBudWxsO1xuICAgIGRlYnVnKFwiY29tbWl0IHRyZWUgbm9kZVwiLCB7XG4gICAgICBpZDogbm9kZS5pZCxcbiAgICAgIHRleHQ6IG5vZGUudGV4dCxcbiAgICAgIHBhcmVudElkOiBub2RlLnBhcmVudElkLFxuICAgICAgbm9kZUNvdW50OiBub2Rlcy5sZW5ndGhcbiAgICB9KTtcbiAgICBvbk5vZGVzQ2hhbmdlKG5vZGVzKTtcbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIGZ1bmN0aW9uIGNvbnN1bWVWYWxpZFBlbmRpbmdGb2xsb3dVcChjb252ZXJzYXRpb25JZDogc3RyaW5nKSB7XG4gICAgaWYgKCFwZW5kaW5nRm9sbG93VXApIHtcbiAgICAgIHJldHVybiBudWxsO1xuICAgIH1cblxuICAgIGNvbnN0IGlzVmFsaWQgPVxuICAgICAgcGVuZGluZ0ZvbGxvd1VwLmNvbnZlcnNhdGlvbklkID09PSBjb252ZXJzYXRpb25JZCAmJlxuICAgICAgRGF0ZS5ub3coKSAtIHBlbmRpbmdGb2xsb3dVcC5jcmVhdGVkQXQgPD0gRk9MTE9XX1VQX1RUTF9NUztcbiAgICBjb25zdCBmb2xsb3dVcCA9IGlzVmFsaWQgPyBwZW5kaW5nRm9sbG93VXAgOiBudWxsO1xuXG4gICAgcGVuZGluZ0ZvbGxvd1VwID0gbnVsbDtcbiAgICByZXR1cm4gZm9sbG93VXA7XG4gIH1cblxuICBmdW5jdGlvbiBleHBpcmVQZW5kaW5nU3RhdGUoKSB7XG4gICAgY29uc3Qgbm93ID0gRGF0ZS5ub3coKTtcblxuICAgIGlmIChcbiAgICAgIHBlbmRpbmdGb2xsb3dVcCAmJlxuICAgICAgbm93IC0gcGVuZGluZ0ZvbGxvd1VwLmNyZWF0ZWRBdCA+IEZPTExPV19VUF9UVExfTVNcbiAgICApIHtcbiAgICAgIGRlYnVnKFwiZXhwaXJlIHBlbmRpbmcgZm9sbG93LXVwXCIsIHtcbiAgICAgICAgcGFyZW50Tm9kZUlkOiBwZW5kaW5nRm9sbG93VXAucGFyZW50Tm9kZUlkXG4gICAgICB9KTtcbiAgICAgIHBlbmRpbmdGb2xsb3dVcCA9IG51bGw7XG4gICAgfVxuXG4gICAgaWYgKFxuICAgICAgcGVuZGluZ1VzZXJNZXNzYWdlICYmXG4gICAgICBub3cgLSBwZW5kaW5nVXNlck1lc3NhZ2UuY3JlYXRlZEF0ID4gUEVORElOR19NRVNTQUdFX1RUTF9NU1xuICAgICkge1xuICAgICAgZGVidWcoXCJleHBpcmUgcGVuZGluZyB1c2VyIG1lc3NhZ2VcIiwge1xuICAgICAgICBzb3VyY2VNZXNzYWdlSWQ6IHBlbmRpbmdVc2VyTWVzc2FnZS5zb3VyY2VNZXNzYWdlSWQsXG4gICAgICAgIHRleHQ6IHBlbmRpbmdVc2VyTWVzc2FnZS50ZXh0XG4gICAgICB9KTtcbiAgICAgIHBlbmRpbmdVc2VyTWVzc2FnZSA9IG51bGw7XG4gICAgfVxuICB9XG5cbiAgZnVuY3Rpb24gcmVzZXRQZW5kaW5nU3RhdGUoKSB7XG4gICAgcGVuZGluZ0ZvbGxvd1VwID0gbnVsbDtcbiAgICBwZW5kaW5nVXNlck1lc3NhZ2UgPSBudWxsO1xuICB9XG5cbiAgcmV0dXJuIHsgc3RhcnQsIHN0b3AgfTtcbn1cblxuYXN5bmMgZnVuY3Rpb24gY29sbGVjdFN0YWJsZVVzZXJNZXNzYWdlKGVsZW1lbnQ6IEhUTUxFbGVtZW50KSB7XG4gIGNvbnN0IGZpcnN0VGV4dCA9IGV4dHJhY3REb3ViYW9Vc2VyTWVzc2FnZVRleHQoZWxlbWVudCk7XG4gIGNvbnN0IGZpcnN0SWQgPSBlbGVtZW50LmRhdGFzZXQubWVzc2FnZUlkO1xuXG4gIGF3YWl0IHdhaXQoTUVTU0FHRV9TRVRUTEVfTVMpO1xuXG4gIGlmICghZWxlbWVudC5pc0Nvbm5lY3RlZCkge1xuICAgIHJldHVybiBudWxsO1xuICB9XG5cbiAgY29uc3Qgc2Vjb25kVGV4dCA9IGV4dHJhY3REb3ViYW9Vc2VyTWVzc2FnZVRleHQoZWxlbWVudCk7XG4gIGNvbnN0IHNlY29uZElkID0gZWxlbWVudC5kYXRhc2V0Lm1lc3NhZ2VJZDtcblxuICBpZiAoIXNlY29uZElkIHx8ICFzZWNvbmRUZXh0LnRyaW0oKSkge1xuICAgIHJldHVybiBudWxsO1xuICB9XG5cbiAgaWYgKGZpcnN0SWQgIT09IHNlY29uZElkIHx8IGZpcnN0VGV4dCAhPT0gc2Vjb25kVGV4dCkge1xuICAgIHJldHVybiBudWxsO1xuICB9XG5cbiAgcmV0dXJuIHtcbiAgICBzb3VyY2VNZXNzYWdlSWQ6IHNlY29uZElkLFxuICAgIHRleHQ6IHNlY29uZFRleHRcbiAgfTtcbn1cblxuZnVuY3Rpb24gaXNBc3Npc3RhbnRBZnRlclVzZXJTdGFibGUodXNlck1lc3NhZ2U6IEhUTUxFbGVtZW50KSB7XG4gIGNvbnN0IGFzc2lzdGFudE1lc3NhZ2UgPSBmaW5kTmV4dE1lc3NhZ2VFbGVtZW50KHVzZXJNZXNzYWdlKTtcblxuICBpZiAoIWFzc2lzdGFudE1lc3NhZ2UpIHtcbiAgICBkZWJ1ZyhcIm5vIGFzc2lzdGFudCBtZXNzYWdlIGFmdGVyIHBlbmRpbmcgdXNlciBtZXNzYWdlXCIpO1xuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIHJldHVybiAoXG4gICAgaGFzUmVnZW5lcmF0ZUJ1dHRvbihhc3Npc3RhbnRNZXNzYWdlKSB8fFxuICAgIGhhc0ZvbGxvd1VwQnV0dG9uKGFzc2lzdGFudE1lc3NhZ2UpIHx8XG4gICAgaGFzQWN0aW9uQnV0dG9uQ2x1c3Rlcihhc3Npc3RhbnRNZXNzYWdlKSB8fFxuICAgIGhhc1N0YWJsZUFjdGlvbk5lYXJNZXNzYWdlKGFzc2lzdGFudE1lc3NhZ2UpXG4gICk7XG59XG5cbmZ1bmN0aW9uIGZpbmROZXh0TWVzc2FnZUVsZW1lbnQobWVzc2FnZTogSFRNTEVsZW1lbnQpIHtcbiAgY29uc3QgbWVzc2FnZXMgPSBnZXREb3ViYW9NZXNzYWdlRWxlbWVudHMoKTtcbiAgY29uc3QgbWVzc2FnZUluZGV4ID0gbWVzc2FnZXMuaW5kZXhPZihtZXNzYWdlKTtcblxuICBpZiAobWVzc2FnZUluZGV4IDwgMCkge1xuICAgIHJldHVybiBudWxsO1xuICB9XG5cbiAgcmV0dXJuIG1lc3NhZ2VzW21lc3NhZ2VJbmRleCArIDFdID8/IG51bGw7XG59XG5cbmZ1bmN0aW9uIGZpbmRBc3Npc3RhbnRNZXNzYWdlRm9yRm9sbG93VXBCdXR0b24oYnV0dG9uOiBIVE1MQnV0dG9uRWxlbWVudCkge1xuICBjb25zdCBjbG9zZXN0TWVzc2FnZSA9IGJ1dHRvbi5jbG9zZXN0PEhUTUxFbGVtZW50PihcIltkYXRhLW1lc3NhZ2UtaWRdXCIpO1xuXG4gIGlmIChjbG9zZXN0TWVzc2FnZSAmJiAhaXNEb3ViYW9Vc2VyTWVzc2FnZUVsZW1lbnQoY2xvc2VzdE1lc3NhZ2UpKSB7XG4gICAgcmV0dXJuIGNsb3Nlc3RNZXNzYWdlO1xuICB9XG5cbiAgcmV0dXJuIGZpbmROZWFyZXN0QXNzaXN0YW50TWVzc2FnZUJ5UG9zaXRpb24oYnV0dG9uKTtcbn1cblxuZnVuY3Rpb24gZmluZE5lYXJlc3RBc3Npc3RhbnRNZXNzYWdlQnlQb3NpdGlvbihidXR0b246IEhUTUxFbGVtZW50KSB7XG4gIGNvbnN0IGJ1dHRvblJlY3QgPSBidXR0b24uZ2V0Qm91bmRpbmdDbGllbnRSZWN0KCk7XG4gIGNvbnN0IGJ1dHRvbkNlbnRlclkgPSBidXR0b25SZWN0LnRvcCArIGJ1dHRvblJlY3QuaGVpZ2h0IC8gMjtcbiAgY29uc3QgYnV0dG9uQ2VudGVyWCA9IGJ1dHRvblJlY3QubGVmdCArIGJ1dHRvblJlY3Qud2lkdGggLyAyO1xuXG4gIGNvbnN0IGNhbmRpZGF0ZXMgPSBnZXREb3ViYW9NZXNzYWdlRWxlbWVudHMoKVxuICAgIC5maWx0ZXIoKG1lc3NhZ2UpID0+ICFpc0RvdWJhb1VzZXJNZXNzYWdlRWxlbWVudChtZXNzYWdlKSlcbiAgICAubWFwKChtZXNzYWdlKSA9PiB7XG4gICAgICBjb25zdCByZWN0ID0gbWVzc2FnZS5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgICAgIGNvbnN0IHZlcnRpY2FsRGlzdGFuY2UgPVxuICAgICAgICBidXR0b25DZW50ZXJZID49IHJlY3QudG9wICYmIGJ1dHRvbkNlbnRlclkgPD0gcmVjdC5ib3R0b21cbiAgICAgICAgICA/IDBcbiAgICAgICAgICA6IE1hdGgubWluKFxuICAgICAgICAgICAgICBNYXRoLmFicyhidXR0b25DZW50ZXJZIC0gcmVjdC50b3ApLFxuICAgICAgICAgICAgICBNYXRoLmFicyhidXR0b25DZW50ZXJZIC0gcmVjdC5ib3R0b20pXG4gICAgICAgICAgICApO1xuICAgICAgY29uc3QgaG9yaXpvbnRhbE92ZXJsYXAgPVxuICAgICAgICBidXR0b25DZW50ZXJYID49IHJlY3QubGVmdCAtIDI0MCAmJiBidXR0b25DZW50ZXJYIDw9IHJlY3QucmlnaHQgKyAyNDA7XG5cbiAgICAgIHJldHVybiB7XG4gICAgICAgIG1lc3NhZ2UsXG4gICAgICAgIHZlcnRpY2FsRGlzdGFuY2UsXG4gICAgICAgIGhvcml6b250YWxPdmVybGFwXG4gICAgICB9O1xuICAgIH0pXG4gICAgLmZpbHRlcigoY2FuZGlkYXRlKSA9PiBjYW5kaWRhdGUuaG9yaXpvbnRhbE92ZXJsYXApXG4gICAgLnNvcnQoKGxlZnQsIHJpZ2h0KSA9PiBsZWZ0LnZlcnRpY2FsRGlzdGFuY2UgLSByaWdodC52ZXJ0aWNhbERpc3RhbmNlKTtcblxuICBjb25zdCBuZWFyZXN0ID0gY2FuZGlkYXRlc1swXTtcblxuICBpZiAoIW5lYXJlc3QgfHwgbmVhcmVzdC52ZXJ0aWNhbERpc3RhbmNlID4gMjQwKSB7XG4gICAgZGVidWcoXCJubyBhc3Npc3RhbnQgbWVzc2FnZSBuZWFyIGZvbGxvdy11cCBidXR0b25cIiwge1xuICAgICAgY2FuZGlkYXRlQ291bnQ6IGNhbmRpZGF0ZXMubGVuZ3RoLFxuICAgICAgbmVhcmVzdERpc3RhbmNlOiBuZWFyZXN0Py52ZXJ0aWNhbERpc3RhbmNlID8/IG51bGxcbiAgICB9KTtcbiAgICByZXR1cm4gbnVsbDtcbiAgfVxuXG4gIGRlYnVnKFwibWF0Y2hlZCBhc3Npc3RhbnQgbWVzc2FnZSBieSBmb2xsb3ctdXAgYnV0dG9uIHBvc2l0aW9uXCIsIHtcbiAgICBhc3Npc3RhbnRTb3VyY2VNZXNzYWdlSWQ6IG5lYXJlc3QubWVzc2FnZS5kYXRhc2V0Lm1lc3NhZ2VJZCA/PyBudWxsLFxuICAgIHZlcnRpY2FsRGlzdGFuY2U6IG5lYXJlc3QudmVydGljYWxEaXN0YW5jZVxuICB9KTtcbiAgcmV0dXJuIG5lYXJlc3QubWVzc2FnZTtcbn1cblxuZnVuY3Rpb24gaGFzUmVnZW5lcmF0ZUJ1dHRvbihlbGVtZW50OiBIVE1MRWxlbWVudCkge1xuICBjb25zdCBkaWRNYXRjaCA9IGdldEJ1dHRvbkFjY2Vzc2libGVUZXh0cyhlbGVtZW50KS5zb21lKCh0ZXh0KSA9PlxuICAgIHRleHQuaW5jbHVkZXMoXCLph43mlrDnlJ/miJBcIilcbiAgKTtcblxuICBpZiAoZGlkTWF0Y2gpIHtcbiAgICBkZWJ1ZyhcInN0YWJsZSBhc3Npc3RhbnQgbWF0Y2hlZCByZWdlbmVyYXRlIGJ1dHRvblwiKTtcbiAgfVxuXG4gIHJldHVybiBkaWRNYXRjaDtcbn1cblxuZnVuY3Rpb24gaGFzRm9sbG93VXBCdXR0b24oZWxlbWVudDogSFRNTEVsZW1lbnQpIHtcbiAgY29uc3QgZGlkTWF0Y2ggPSBnZXRCdXR0b25BY2Nlc3NpYmxlVGV4dHMoZWxlbWVudCkuc29tZSgodGV4dCkgPT4gdGV4dCA9PT0gXCLov73pl65cIik7XG5cbiAgaWYgKGRpZE1hdGNoKSB7XG4gICAgZGVidWcoXCJzdGFibGUgYXNzaXN0YW50IG1hdGNoZWQgZm9sbG93LXVwIGJ1dHRvblwiKTtcbiAgfVxuXG4gIHJldHVybiBkaWRNYXRjaDtcbn1cblxuZnVuY3Rpb24gaGFzQWN0aW9uQnV0dG9uQ2x1c3RlcihlbGVtZW50OiBIVE1MRWxlbWVudCkge1xuICBjb25zdCBidXR0b25zID0gZ2V0QWN0aW9uTGlrZUJ1dHRvbnMoZWxlbWVudCk7XG4gIGNvbnN0IGRpZE1hdGNoID0gYnV0dG9ucy5sZW5ndGggPj0gMztcblxuICBpZiAoZGlkTWF0Y2gpIHtcbiAgICBkZWJ1ZyhcInN0YWJsZSBhc3Npc3RhbnQgbWF0Y2hlZCBhY3Rpb24gYnV0dG9uIGNsdXN0ZXJcIiwge1xuICAgICAgYnV0dG9uQ291bnQ6IGJ1dHRvbnMubGVuZ3RoLFxuICAgICAgdGV4dHM6IGJ1dHRvbnMubWFwKGdldEJ1dHRvbkFjY2Vzc2libGVUZXh0KVxuICAgIH0pO1xuICB9XG5cbiAgcmV0dXJuIGRpZE1hdGNoO1xufVxuXG5mdW5jdGlvbiBoYXNTdGFibGVBY3Rpb25OZWFyTWVzc2FnZShtZXNzYWdlOiBIVE1MRWxlbWVudCkge1xuICBjb25zdCBtZXNzYWdlUmVjdCA9IG1lc3NhZ2UuZ2V0Qm91bmRpbmdDbGllbnRSZWN0KCk7XG4gIGNvbnN0IGJ1dHRvbnMgPSBnZXRBY3Rpb25MaWtlQnV0dG9ucyhkb2N1bWVudCk7XG4gIGNvbnN0IG5lYXJieUJ1dHRvbnMgPSBidXR0b25zLmZpbHRlcigoYnV0dG9uKSA9PiB7XG4gICAgY29uc3QgYnV0dG9uUmVjdCA9IGJ1dHRvbi5nZXRCb3VuZGluZ0NsaWVudFJlY3QoKTtcbiAgICBjb25zdCB2ZXJ0aWNhbERpc3RhbmNlID0gTWF0aC5tYXgoMCwgYnV0dG9uUmVjdC50b3AgLSBtZXNzYWdlUmVjdC5ib3R0b20pO1xuXG4gICAgcmV0dXJuIChcbiAgICAgIHZlcnRpY2FsRGlzdGFuY2UgPD0gMTgwICYmXG4gICAgICBidXR0b25SZWN0LmJvdHRvbSA+PSBtZXNzYWdlUmVjdC50b3AgJiZcbiAgICAgIGJ1dHRvblJlY3QubGVmdCA8PSBtZXNzYWdlUmVjdC5yaWdodCAmJlxuICAgICAgYnV0dG9uUmVjdC5yaWdodCA+PSBtZXNzYWdlUmVjdC5sZWZ0XG4gICAgKTtcbiAgfSk7XG5cbiAgaWYgKG5lYXJieUJ1dHRvbnMubGVuZ3RoID49IDMpIHtcbiAgICBkZWJ1ZyhcInN0YWJsZSBhc3Npc3RhbnQgbWF0Y2hlZCBuZWFyYnkgYWN0aW9uIGJ1dHRvbiBjbHVzdGVyXCIsIHtcbiAgICAgIGJ1dHRvbkNvdW50OiBuZWFyYnlCdXR0b25zLmxlbmd0aCxcbiAgICAgIHRleHRzOiBuZWFyYnlCdXR0b25zLm1hcChnZXRCdXR0b25BY2Nlc3NpYmxlVGV4dClcbiAgICB9KTtcbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIHJldHVybiBuZWFyYnlCdXR0b25zLnNvbWUoKGJ1dHRvbikgPT4ge1xuICAgIGNvbnN0IHRleHQgPSBnZXRCdXR0b25BY2Nlc3NpYmxlVGV4dChidXR0b24pO1xuXG4gICAgaWYgKHRleHQgIT09IFwi6L+96ZeuXCIgJiYgIXRleHQuaW5jbHVkZXMoXCLph43mlrDnlJ/miJBcIikpIHtcbiAgICAgIHJldHVybiBmYWxzZTtcbiAgICB9XG5cbiAgICBjb25zdCBidXR0b25SZWN0ID0gYnV0dG9uLmdldEJvdW5kaW5nQ2xpZW50UmVjdCgpO1xuICAgIGNvbnN0IHZlcnRpY2FsRGlzdGFuY2UgPSBNYXRoLm1heCgwLCBidXR0b25SZWN0LnRvcCAtIG1lc3NhZ2VSZWN0LmJvdHRvbSk7XG4gICAgY29uc3QgaXNOZWFyQmVsb3dNZXNzYWdlID1cbiAgICAgIHZlcnRpY2FsRGlzdGFuY2UgPD0gMTYwICYmXG4gICAgICBidXR0b25SZWN0LmJvdHRvbSA+PSBtZXNzYWdlUmVjdC50b3AgJiZcbiAgICAgIGJ1dHRvblJlY3QubGVmdCA8PSBtZXNzYWdlUmVjdC5yaWdodCAmJlxuICAgICAgYnV0dG9uUmVjdC5yaWdodCA+PSBtZXNzYWdlUmVjdC5sZWZ0O1xuXG4gICAgaWYgKGlzTmVhckJlbG93TWVzc2FnZSkge1xuICAgICAgZGVidWcoXCJzdGFibGUgYXNzaXN0YW50IG1hdGNoZWQgbmVhcmJ5IGFjdGlvbiBidXR0b25cIiwge1xuICAgICAgICB0ZXh0LFxuICAgICAgICB2ZXJ0aWNhbERpc3RhbmNlXG4gICAgICB9KTtcbiAgICB9XG5cbiAgICByZXR1cm4gaXNOZWFyQmVsb3dNZXNzYWdlO1xuICB9KTtcbn1cblxuZnVuY3Rpb24gZ2V0QWN0aW9uTGlrZUJ1dHRvbnMocm9vdDogUGFyZW50Tm9kZSkge1xuICByZXR1cm4gQXJyYXkuZnJvbShyb290LnF1ZXJ5U2VsZWN0b3JBbGw8SFRNTEJ1dHRvbkVsZW1lbnQ+KFwiYnV0dG9uXCIpKS5maWx0ZXIoXG4gICAgKGJ1dHRvbikgPT4ge1xuICAgICAgaWYgKGJ1dHRvbi5jbG9zZXN0KGAjYWktY2F0YWxvZ3VlLXNpZGViYXItaG9zdGApKSB7XG4gICAgICAgIHJldHVybiBmYWxzZTtcbiAgICAgIH1cblxuICAgICAgcmV0dXJuIChcbiAgICAgICAgYnV0dG9uLmRhdGFzZXQuZGJ4TmFtZSA9PT0gXCJidXR0b25cIiB8fFxuICAgICAgICBidXR0b24uZGF0YXNldC50cmlnZ2VyVHlwZSA9PT0gXCJob3ZlclwiIHx8XG4gICAgICAgIGJ1dHRvbi5oYXNBdHRyaWJ1dGUoXCJkYXRhLWRpc2FibGVkXCIpIHx8XG4gICAgICAgIEJvb2xlYW4oZ2V0QnV0dG9uQWNjZXNzaWJsZVRleHQoYnV0dG9uKSlcbiAgICAgICk7XG4gICAgfVxuICApO1xufVxuXG5mdW5jdGlvbiBnZXRCdXR0b25BY2Nlc3NpYmxlVGV4dHMoZWxlbWVudDogSFRNTEVsZW1lbnQpIHtcbiAgcmV0dXJuIEFycmF5LmZyb20oZWxlbWVudC5xdWVyeVNlbGVjdG9yQWxsPEhUTUxCdXR0b25FbGVtZW50PihcImJ1dHRvblwiKSkubWFwKFxuICAgIGdldEJ1dHRvbkFjY2Vzc2libGVUZXh0XG4gICk7XG59XG5cbmZ1bmN0aW9uIGdldEJ1dHRvbkFjY2Vzc2libGVUZXh0KGJ1dHRvbjogSFRNTEJ1dHRvbkVsZW1lbnQpIHtcbiAgcmV0dXJuIFtcbiAgICBidXR0b24uZ2V0QXR0cmlidXRlKFwiYXJpYS1sYWJlbFwiKSxcbiAgICBidXR0b24uZ2V0QXR0cmlidXRlKFwidGl0bGVcIiksXG4gICAgYnV0dG9uLnRleHRDb250ZW50XG4gIF1cbiAgICAuZmlsdGVyKCh2YWx1ZSk6IHZhbHVlIGlzIHN0cmluZyA9PiBCb29sZWFuKHZhbHVlKSlcbiAgICAuam9pbihcIiBcIilcbiAgICAudHJpbSgpO1xufVxuXG5mdW5jdGlvbiBjcmVhdGVOb2RlSWQoXG4gIGNvbnZlcnNhdGlvbklkOiBzdHJpbmcsXG4gIHNvdXJjZU1lc3NhZ2VJZDogc3RyaW5nIHwgbnVsbCxcbiAgb3JkZXI6IG51bWJlcixcbiAgdGV4dEhhc2g6IHN0cmluZ1xuKSB7XG4gIGlmIChzb3VyY2VNZXNzYWdlSWQpIHtcbiAgICByZXR1cm4gYCR7UExBVEZPUk19OiR7Y29udmVyc2F0aW9uSWR9OiR7c291cmNlTWVzc2FnZUlkfWA7XG4gIH1cblxuICByZXR1cm4gYCR7UExBVEZPUk19OiR7Y29udmVyc2F0aW9uSWR9OiR7b3JkZXJ9OiR7dGV4dEhhc2guc2xpY2UoMCwgOCl9YDtcbn1cblxuZnVuY3Rpb24gaXNQcm92aXNpb25hbENvbnZlcnNhdGlvbklkKGNvbnZlcnNhdGlvbklkOiBzdHJpbmcpIHtcbiAgcmV0dXJuIGNvbnZlcnNhdGlvbklkID09PSBcImxvY2FsX2lkXCIgfHwgY29udmVyc2F0aW9uSWQuc3RhcnRzV2l0aChcImxvY2FsX1wiKTtcbn1cblxuZnVuY3Rpb24gd2FpdChtczogbnVtYmVyKSB7XG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gd2luZG93LnNldFRpbWVvdXQocmVzb2x2ZSwgbXMpKTtcbn1cblxuZnVuY3Rpb24gZGVidWcobWVzc2FnZTogc3RyaW5nLCBkYXRhPzogdW5rbm93bikge1xuICBpZiAoZGF0YSA9PT0gdW5kZWZpbmVkKSB7XG4gICAgY29uc29sZS5sb2coREVCVUdfUFJFRklYLCBtZXNzYWdlKTtcbiAgICByZXR1cm47XG4gIH1cblxuICBjb25zb2xlLmxvZyhERUJVR19QUkVGSVgsIG1lc3NhZ2UsIGRhdGEpO1xufVxuIiwiaW1wb3J0IHsgYnVpbGREaXJlY3RvcnlUcmVlLCB0eXBlIERpcmVjdG9yeVRyZWVOb2RlIH0gZnJvbSBcIi4uL2NvcmUvdHJlZVwiO1xuaW1wb3J0IHR5cGUgeyBUcmVlTm9kZSB9IGZyb20gXCIuLi9jb3JlL3R5cGVzXCI7XG5pbXBvcnQgeyBpc0RvdWJhb1BhZ2UsIHNjcm9sbERvdWJhb1RvTm9kZSB9IGZyb20gXCIuLi9hZGFwdGVycy9kb3ViYW9cIjtcbmltcG9ydCB7IHN0YXJ0RG91YmFvQ2F0YWxvZ3VlIH0gZnJvbSBcIi4uL2FkYXB0ZXJzL2RvdWJhby1jYXRhbG9ndWVcIjtcbmltcG9ydCBzaWRlYmFyU3R5bGVzIGZyb20gXCIuL3NpZGViYXIuY3NzP3Jhd1wiO1xuaW1wb3J0IHNpZGViYXJUZW1wbGF0ZSBmcm9tIFwiLi9zaWRlYmFyLmh0bWw/cmF3XCI7XG5cbmNvbnN0IFNJREVCQVJfSE9TVF9JRCA9IFwiYWktY2F0YWxvZ3VlLXNpZGViYXItaG9zdFwiO1xuXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlU2lkZWJhcigpIHtcbiAgaWYgKGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKFNJREVCQVJfSE9TVF9JRCkpIHtcbiAgICByZXR1cm47XG4gIH1cblxuICBjb25zdCBob3N0ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcImRpdlwiKTtcbiAgaG9zdC5pZCA9IFNJREVCQVJfSE9TVF9JRDtcbiAgZG9jdW1lbnQuZG9jdW1lbnRFbGVtZW50LmFwcGVuZChob3N0KTtcblxuICBjb25zdCBzaGFkb3cgPSBob3N0LmF0dGFjaFNoYWRvdyh7IG1vZGU6IFwib3BlblwiIH0pO1xuICBzaGFkb3cuYXBwZW5kKGNyZWF0ZVN0eWxlKCksIGNyZWF0ZVNoZWxsKCkpO1xuICByZW5kZXJUcmVlKHNoYWRvdywgW10pO1xuXG4gIHN0YXJ0RG91YmFvQ2F0YWxvZ3VlKHtcbiAgICBvbk5vZGVzQ2hhbmdlKG5vZGVzKSB7XG4gICAgICByZW5kZXJUcmVlKHNoYWRvdywgbm9kZXMpO1xuICAgIH1cbiAgfSk7XG59XG5cbmZ1bmN0aW9uIGNyZWF0ZVNoZWxsKCkge1xuICBjb25zdCB0ZW1wbGF0ZSA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJ0ZW1wbGF0ZVwiKTtcbiAgdGVtcGxhdGUuaW5uZXJIVE1MID0gc2lkZWJhclRlbXBsYXRlLnRyaW0oKTtcbiAgcmV0dXJuIHRlbXBsYXRlLmNvbnRlbnQuY2xvbmVOb2RlKHRydWUpO1xufVxuXG5mdW5jdGlvbiBjcmVhdGVTdHlsZSgpIHtcbiAgY29uc3Qgc3R5bGUgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3R5bGVcIik7XG4gIHN0eWxlLnRleHRDb250ZW50ID0gc2lkZWJhclN0eWxlcztcbiAgcmV0dXJuIHN0eWxlO1xufVxuXG5mdW5jdGlvbiByZW5kZXJUcmVlKHJvb3Q6IFNoYWRvd1Jvb3QsIG5vZGVzOiBUcmVlTm9kZVtdKSB7XG4gIGNvbnN0IHRyZWVDb250YWluZXIgPSByb290LnF1ZXJ5U2VsZWN0b3IoXCIudHJlZVwiKTtcblxuICBpZiAoISh0cmVlQ29udGFpbmVyIGluc3RhbmNlb2YgSFRNTEVsZW1lbnQpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgaWYgKG5vZGVzLmxlbmd0aCA9PT0gMCkge1xuICAgIGNvbnN0IGVtcHR5ID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInBcIik7XG4gICAgZW1wdHkuY2xhc3NOYW1lID0gXCJlbXB0eVwiO1xuICAgIGVtcHR5LnRleHRDb250ZW50ID0gXCLmmoLml6Dov73pl65cIjtcbiAgICB0cmVlQ29udGFpbmVyLnJlcGxhY2VDaGlsZHJlbihlbXB0eSk7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgeyByb290cyB9ID0gYnVpbGREaXJlY3RvcnlUcmVlKG5vZGVzKTtcbiAgdHJlZUNvbnRhaW5lci5yZXBsYWNlQ2hpbGRyZW4oLi4ucm9vdHMubWFwKChub2RlKSA9PiByZW5kZXJUcmVlTm9kZShub2RlKSkpO1xufVxuXG5mdW5jdGlvbiByZW5kZXJUcmVlTm9kZShub2RlOiBEaXJlY3RvcnlUcmVlTm9kZSkge1xuICBjb25zdCBpdGVtID0gZG9jdW1lbnQuY3JlYXRlRWxlbWVudChcInNlY3Rpb25cIik7XG4gIGl0ZW0uY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGVcIjtcbiAgaXRlbS5zdHlsZS5zZXRQcm9wZXJ0eShcIi0tZGVwdGhcIiwgU3RyaW5nKG5vZGUuZGVwdGgpKTtcblxuICBjb25zdCBidXR0b24gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiYnV0dG9uXCIpO1xuICBidXR0b24uY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGUtYnV0dG9uXCI7XG4gIGJ1dHRvbi50eXBlID0gXCJidXR0b25cIjtcbiAgYnV0dG9uLmRhdGFzZXQubm9kZUlkID0gbm9kZS5pZDtcbiAgYnV0dG9uLnRpdGxlID0gbm9kZS50ZXh0O1xuXG4gIGNvbnN0IG1hcmtlciA9IGRvY3VtZW50LmNyZWF0ZUVsZW1lbnQoXCJzcGFuXCIpO1xuICBtYXJrZXIuY2xhc3NOYW1lID0gXCJ0cmVlLW5vZGUtbWFya2VyXCI7XG4gIG1hcmtlci50ZXh0Q29udGVudCA9IG5vZGUuY2hpbGRyZW4ubGVuZ3RoID4gMCA/IFwi4pa+XCIgOiBcIlwiO1xuXG4gIGNvbnN0IHRleHQgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwic3BhblwiKTtcbiAgdGV4dC5jbGFzc05hbWUgPSBcInRyZWUtbm9kZS10ZXh0XCI7XG4gIHRleHQudGV4dENvbnRlbnQgPSBub2RlLnRleHQ7XG5cbiAgYnV0dG9uLmFwcGVuZChtYXJrZXIsIHRleHQpO1xuICBidXR0b24uYWRkRXZlbnRMaXN0ZW5lcihcImNsaWNrXCIsICgpID0+IHtcbiAgICBtYXJrQWN0aXZlTm9kZShidXR0b24pO1xuICAgIHZvaWQgc2Nyb2xsVG9Tb3VyY2VNZXNzYWdlKG5vZGUpO1xuICB9KTtcblxuICBpdGVtLmFwcGVuZChidXR0b24pO1xuXG4gIGlmICghbm9kZS5jb2xsYXBzZWQgJiYgbm9kZS5jaGlsZHJlbi5sZW5ndGggPiAwKSB7XG4gICAgY29uc3QgY2hpbGRyZW4gPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KFwiZGl2XCIpO1xuICAgIGNoaWxkcmVuLmNsYXNzTmFtZSA9IFwidHJlZS1ub2RlLWNoaWxkcmVuXCI7XG4gICAgY2hpbGRyZW4uYXBwZW5kKC4uLm5vZGUuY2hpbGRyZW4ubWFwKChjaGlsZCkgPT4gcmVuZGVyVHJlZU5vZGUoY2hpbGQpKSk7XG4gICAgaXRlbS5hcHBlbmQoY2hpbGRyZW4pO1xuICB9XG5cbiAgcmV0dXJuIGl0ZW07XG59XG5cbmFzeW5jIGZ1bmN0aW9uIHNjcm9sbFRvU291cmNlTWVzc2FnZShub2RlOiBEaXJlY3RvcnlUcmVlTm9kZSkge1xuICBpZiAoIWlzRG91YmFvUGFnZSgpKSB7XG4gICAgcmV0dXJuO1xuICB9XG5cbiAgY29uc3QgZGlkU2Nyb2xsID0gYXdhaXQgc2Nyb2xsRG91YmFvVG9Ob2RlKG5vZGUpO1xuXG4gIGlmICghZGlkU2Nyb2xsKSB7XG4gICAgY29uc29sZS53YXJuKFwiW0FJIENhdGFsb2d1ZV0g5pyq6IO95a6a5L2N6LGG5YyF5raI5oGvXCIsIG5vZGUpO1xuICB9XG59XG5cbmZ1bmN0aW9uIG1hcmtBY3RpdmVOb2RlKGJ1dHRvbjogSFRNTEJ1dHRvbkVsZW1lbnQpIHtcbiAgY29uc3Qgcm9vdCA9IGJ1dHRvbi5nZXRSb290Tm9kZSgpO1xuXG4gIGlmICghKHJvb3QgaW5zdGFuY2VvZiBTaGFkb3dSb290KSkge1xuICAgIHJldHVybjtcbiAgfVxuXG4gIHJvb3QucXVlcnlTZWxlY3RvckFsbChcIi50cmVlLW5vZGUtYnV0dG9uLmlzLWFjdGl2ZVwiKS5mb3JFYWNoKChhY3RpdmVCdXR0b24pID0+IHtcbiAgICBhY3RpdmVCdXR0b24uY2xhc3NMaXN0LnJlbW92ZShcImlzLWFjdGl2ZVwiKTtcbiAgfSk7XG4gIGJ1dHRvbi5jbGFzc0xpc3QuYWRkKFwiaXMtYWN0aXZlXCIpO1xufVxuIiwiaW1wb3J0IHsgY3JlYXRlU2lkZWJhciB9IGZyb20gXCIuLi9zcmMvdWkvc2lkZWJhclwiO1xuXG5leHBvcnQgZGVmYXVsdCBkZWZpbmVDb250ZW50U2NyaXB0KHtcbiAgbWF0Y2hlczogW1xuICAgIFwiaHR0cHM6Ly93d3cuZG91YmFvLmNvbS8qXCIsXG4gICAgXCJodHRwczovL2NoYXRncHQuY29tLypcIixcbiAgICBcImh0dHBzOi8vY2hhdC5vcGVuYWkuY29tLypcIlxuICBdLFxuICBtYWluKCkge1xuICAgIGNvbnNvbGUubG9nKFwiW0FJIENhdGFsb2d1ZV0gY29udGVudCBzY3JpcHQgYm9vdFwiLCB7XG4gICAgICBocmVmOiB3aW5kb3cubG9jYXRpb24uaHJlZlxuICAgIH0pO1xuICAgIGNyZWF0ZVNpZGViYXIoKTtcbiAgfVxufSk7XG4iLCIvLyNyZWdpb24gc3JjL3V0aWxzL2ludGVybmFsL2xvZ2dlci50c1xuZnVuY3Rpb24gcHJpbnQobWV0aG9kLCAuLi5hcmdzKSB7XG5cdGlmIChpbXBvcnQubWV0YS5lbnYuTU9ERSA9PT0gXCJwcm9kdWN0aW9uXCIpIHJldHVybjtcblx0aWYgKHR5cGVvZiBhcmdzWzBdID09PSBcInN0cmluZ1wiKSBtZXRob2QoYFt3eHRdICR7YXJncy5zaGlmdCgpfWAsIC4uLmFyZ3MpO1xuXHRlbHNlIG1ldGhvZChcIlt3eHRdXCIsIC4uLmFyZ3MpO1xufVxuLyoqIFdyYXBwZXIgYXJvdW5kIGBjb25zb2xlYCB3aXRoIGEgXCJbd3h0XVwiIHByZWZpeCAqL1xuY29uc3QgbG9nZ2VyID0ge1xuXHRkZWJ1ZzogKC4uLmFyZ3MpID0+IHByaW50KGNvbnNvbGUuZGVidWcsIC4uLmFyZ3MpLFxuXHRsb2c6ICguLi5hcmdzKSA9PiBwcmludChjb25zb2xlLmxvZywgLi4uYXJncyksXG5cdHdhcm46ICguLi5hcmdzKSA9PiBwcmludChjb25zb2xlLndhcm4sIC4uLmFyZ3MpLFxuXHRlcnJvcjogKC4uLmFyZ3MpID0+IHByaW50KGNvbnNvbGUuZXJyb3IsIC4uLmFyZ3MpXG59O1xuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBsb2dnZXIgfTtcbiIsIi8vICNyZWdpb24gc25pcHBldFxuZXhwb3J0IGNvbnN0IGJyb3dzZXIgPSBnbG9iYWxUaGlzLmJyb3dzZXI/LnJ1bnRpbWU/LmlkXG4gID8gZ2xvYmFsVGhpcy5icm93c2VyXG4gIDogZ2xvYmFsVGhpcy5jaHJvbWU7XG4vLyAjZW5kcmVnaW9uIHNuaXBwZXRcbiIsImltcG9ydCB7IGJyb3dzZXIgYXMgYnJvd3NlciQxIH0gZnJvbSBcIkB3eHQtZGV2L2Jyb3dzZXJcIjtcbi8vI3JlZ2lvbiBzcmMvYnJvd3Nlci50c1xuLyoqXG4qIENvbnRhaW5zIHRoZSBgYnJvd3NlcmAgZXhwb3J0IHdoaWNoIHlvdSBzaG91bGQgdXNlIHRvIGFjY2VzcyB0aGUgZXh0ZW5zaW9uXG4qIEFQSXMgaW4geW91ciBwcm9qZWN0OlxuKlxuKiBgYGB0c1xuKiBpbXBvcnQgeyBicm93c2VyIH0gZnJvbSAnd3h0L2Jyb3dzZXInO1xuKlxuKiBicm93c2VyLnJ1bnRpbWUub25JbnN0YWxsZWQuYWRkTGlzdGVuZXIoKCkgPT4ge1xuKiAgIC8vIC4uLlxuKiB9KTtcbiogYGBgXG4qXG4qIEBtb2R1bGUgd3h0L2Jyb3dzZXJcbiovXG5jb25zdCBicm93c2VyID0gYnJvd3NlciQxO1xuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBicm93c2VyIH07XG4iLCJpbXBvcnQgeyBicm93c2VyIH0gZnJvbSBcInd4dC9icm93c2VyXCI7XG4vLyNyZWdpb24gc3JjL3V0aWxzL2ludGVybmFsL2N1c3RvbS1ldmVudHMudHNcbnZhciBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50ID0gY2xhc3MgV3h0TG9jYXRpb25DaGFuZ2VFdmVudCBleHRlbmRzIEV2ZW50IHtcblx0c3RhdGljIEVWRU5UX05BTUUgPSBnZXRVbmlxdWVFdmVudE5hbWUoXCJ3eHQ6bG9jYXRpb25jaGFuZ2VcIik7XG5cdGNvbnN0cnVjdG9yKG5ld1VybCwgb2xkVXJsKSB7XG5cdFx0c3VwZXIoV3h0TG9jYXRpb25DaGFuZ2VFdmVudC5FVkVOVF9OQU1FLCB7fSk7XG5cdFx0dGhpcy5uZXdVcmwgPSBuZXdVcmw7XG5cdFx0dGhpcy5vbGRVcmwgPSBvbGRVcmw7XG5cdH1cbn07XG4vKipcbiogUmV0dXJucyBhbiBldmVudCBuYW1lIHVuaXF1ZSB0byB0aGUgZXh0ZW5zaW9uIGFuZCBjb250ZW50IHNjcmlwdCB0aGF0J3NcbiogcnVubmluZy5cbiovXG5mdW5jdGlvbiBnZXRVbmlxdWVFdmVudE5hbWUoZXZlbnROYW1lKSB7XG5cdHJldHVybiBgJHticm93c2VyPy5ydW50aW1lPy5pZH06JHtpbXBvcnQubWV0YS5lbnYuRU5UUllQT0lOVH06JHtldmVudE5hbWV9YDtcbn1cbi8vI2VuZHJlZ2lvblxuZXhwb3J0IHsgV3h0TG9jYXRpb25DaGFuZ2VFdmVudCwgZ2V0VW5pcXVlRXZlbnROYW1lIH07XG4iLCJpbXBvcnQgeyBXeHRMb2NhdGlvbkNoYW5nZUV2ZW50IH0gZnJvbSBcIi4vY3VzdG9tLWV2ZW50cy5tanNcIjtcbi8vI3JlZ2lvbiBzcmMvdXRpbHMvaW50ZXJuYWwvbG9jYXRpb24td2F0Y2hlci50c1xuY29uc3Qgc3VwcG9ydHNOYXZpZ2F0aW9uQXBpID0gdHlwZW9mIGdsb2JhbFRoaXMubmF2aWdhdGlvbj8uYWRkRXZlbnRMaXN0ZW5lciA9PT0gXCJmdW5jdGlvblwiO1xuLyoqXG4qIENyZWF0ZSBhIHV0aWwgdGhhdCB3YXRjaGVzIGZvciBVUkwgY2hhbmdlcywgZGlzcGF0Y2hpbmcgdGhlIGN1c3RvbSBldmVudCB3aGVuXG4qIGRldGVjdGVkLiBTdG9wcyB3YXRjaGluZyB3aGVuIGNvbnRlbnQgc2NyaXB0IGlzIGludmFsaWRhdGVkLiBVc2VzIE5hdmlnYXRpb25cbiogQVBJIHdoZW4gYXZhaWxhYmxlLCBvdGhlcndpc2UgZmFsbHMgYmFjayB0byBwb2xsaW5nLlxuKi9cbmZ1bmN0aW9uIGNyZWF0ZUxvY2F0aW9uV2F0Y2hlcihjdHgpIHtcblx0bGV0IGxhc3RVcmw7XG5cdGxldCB3YXRjaGluZyA9IGZhbHNlO1xuXHRyZXR1cm4geyBydW4oKSB7XG5cdFx0aWYgKHdhdGNoaW5nKSByZXR1cm47XG5cdFx0d2F0Y2hpbmcgPSB0cnVlO1xuXHRcdGxhc3RVcmwgPSBuZXcgVVJMKGxvY2F0aW9uLmhyZWYpO1xuXHRcdGlmIChzdXBwb3J0c05hdmlnYXRpb25BcGkpIGdsb2JhbFRoaXMubmF2aWdhdGlvbi5hZGRFdmVudExpc3RlbmVyKFwibmF2aWdhdGVcIiwgKGV2ZW50KSA9PiB7XG5cdFx0XHRjb25zdCBuZXdVcmwgPSBuZXcgVVJMKGV2ZW50LmRlc3RpbmF0aW9uLnVybCk7XG5cdFx0XHRpZiAobmV3VXJsLmhyZWYgPT09IGxhc3RVcmwuaHJlZikgcmV0dXJuO1xuXHRcdFx0d2luZG93LmRpc3BhdGNoRXZlbnQobmV3IFd4dExvY2F0aW9uQ2hhbmdlRXZlbnQobmV3VXJsLCBsYXN0VXJsKSk7XG5cdFx0XHRsYXN0VXJsID0gbmV3VXJsO1xuXHRcdH0sIHsgc2lnbmFsOiBjdHguc2lnbmFsIH0pO1xuXHRcdGVsc2UgY3R4LnNldEludGVydmFsKCgpID0+IHtcblx0XHRcdGNvbnN0IG5ld1VybCA9IG5ldyBVUkwobG9jYXRpb24uaHJlZik7XG5cdFx0XHRpZiAobmV3VXJsLmhyZWYgIT09IGxhc3RVcmwuaHJlZikge1xuXHRcdFx0XHR3aW5kb3cuZGlzcGF0Y2hFdmVudChuZXcgV3h0TG9jYXRpb25DaGFuZ2VFdmVudChuZXdVcmwsIGxhc3RVcmwpKTtcblx0XHRcdFx0bGFzdFVybCA9IG5ld1VybDtcblx0XHRcdH1cblx0XHR9LCAxZTMpO1xuXHR9IH07XG59XG4vLyNlbmRyZWdpb25cbmV4cG9ydCB7IGNyZWF0ZUxvY2F0aW9uV2F0Y2hlciB9O1xuIiwiaW1wb3J0IHsgbG9nZ2VyIH0gZnJvbSBcIi4vaW50ZXJuYWwvbG9nZ2VyLm1qc1wiO1xuaW1wb3J0IHsgZ2V0VW5pcXVlRXZlbnROYW1lIH0gZnJvbSBcIi4vaW50ZXJuYWwvY3VzdG9tLWV2ZW50cy5tanNcIjtcbmltcG9ydCB7IGNyZWF0ZUxvY2F0aW9uV2F0Y2hlciB9IGZyb20gXCIuL2ludGVybmFsL2xvY2F0aW9uLXdhdGNoZXIubWpzXCI7XG5pbXBvcnQgeyBicm93c2VyIH0gZnJvbSBcInd4dC9icm93c2VyXCI7XG4vLyNyZWdpb24gc3JjL3V0aWxzL2NvbnRlbnQtc2NyaXB0LWNvbnRleHQudHNcbi8qKlxuKiBJbXBsZW1lbnRzXG4qIFtgQWJvcnRDb250cm9sbGVyYF0oaHR0cHM6Ly9kZXZlbG9wZXIubW96aWxsYS5vcmcvZW4tVVMvZG9jcy9XZWIvQVBJL0Fib3J0Q29udHJvbGxlcikuXG4qIFVzZWQgdG8gZGV0ZWN0IGFuZCBzdG9wIGNvbnRlbnQgc2NyaXB0IGNvZGUgd2hlbiB0aGUgc2NyaXB0IGlzIGludmFsaWRhdGVkLlxuKlxuKiBJdCBhbHNvIHByb3ZpZGVzIHNldmVyYWwgdXRpbGl0aWVzIGxpa2UgYGN0eC5zZXRUaW1lb3V0YCBhbmRcbiogYGN0eC5zZXRJbnRlcnZhbGAgdGhhdCBzaG91bGQgYmUgdXNlZCBpbiBjb250ZW50IHNjcmlwdHMgaW5zdGVhZCBvZlxuKiBgd2luZG93LnNldFRpbWVvdXRgIG9yIGB3aW5kb3cuc2V0SW50ZXJ2YWxgLlxuKlxuKiBUbyBjcmVhdGUgY29udGV4dCBmb3IgdGVzdGluZywgeW91IGNhbiB1c2UgdGhlIGNsYXNzJ3MgY29uc3RydWN0b3I6XG4qXG4qIGBgYHRzXG4qIGltcG9ydCB7IENvbnRlbnRTY3JpcHRDb250ZXh0IH0gZnJvbSAnd3h0L3V0aWxzL2NvbnRlbnQtc2NyaXB0cy1jb250ZXh0JztcbipcbiogdGVzdCgnc3RvcmFnZSBsaXN0ZW5lciBzaG91bGQgYmUgcmVtb3ZlZCB3aGVuIGNvbnRleHQgaXMgaW52YWxpZGF0ZWQnLCAoKSA9PiB7XG4qICAgY29uc3QgY3R4ID0gbmV3IENvbnRlbnRTY3JpcHRDb250ZXh0KCd0ZXN0Jyk7XG4qICAgY29uc3QgaXRlbSA9IHN0b3JhZ2UuZGVmaW5lSXRlbSgnbG9jYWw6Y291bnQnLCB7IGRlZmF1bHRWYWx1ZTogMCB9KTtcbiogICBjb25zdCB3YXRjaGVyID0gdmkuZm4oKTtcbipcbiogICBjb25zdCB1bndhdGNoID0gaXRlbS53YXRjaCh3YXRjaGVyKTtcbiogICBjdHgub25JbnZhbGlkYXRlZCh1bndhdGNoKTsgLy8gTGlzdGVuIGZvciBpbnZhbGlkYXRlIGhlcmVcbipcbiogICBhd2FpdCBpdGVtLnNldFZhbHVlKDEpO1xuKiAgIGV4cGVjdCh3YXRjaGVyKS50b0JlQ2FsbGVkVGltZXMoMSk7XG4qICAgZXhwZWN0KHdhdGNoZXIpLnRvQmVDYWxsZWRXaXRoKDEsIDApO1xuKlxuKiAgIGN0eC5ub3RpZnlJbnZhbGlkYXRlZCgpOyAvLyBVc2UgdGhpcyBmdW5jdGlvbiB0byBpbnZhbGlkYXRlIHRoZSBjb250ZXh0XG4qICAgYXdhaXQgaXRlbS5zZXRWYWx1ZSgyKTtcbiogICBleHBlY3Qod2F0Y2hlcikudG9CZUNhbGxlZFRpbWVzKDEpO1xuKiB9KTtcbiogYGBgXG4qL1xudmFyIENvbnRlbnRTY3JpcHRDb250ZXh0ID0gY2xhc3MgQ29udGVudFNjcmlwdENvbnRleHQge1xuXHRzdGF0aWMgU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFID0gZ2V0VW5pcXVlRXZlbnROYW1lKFwid3h0OmNvbnRlbnQtc2NyaXB0LXN0YXJ0ZWRcIik7XG5cdGlkO1xuXHRhYm9ydENvbnRyb2xsZXI7XG5cdGxvY2F0aW9uV2F0Y2hlciA9IGNyZWF0ZUxvY2F0aW9uV2F0Y2hlcih0aGlzKTtcblx0Y29uc3RydWN0b3IoY29udGVudFNjcmlwdE5hbWUsIG9wdGlvbnMpIHtcblx0XHR0aGlzLmNvbnRlbnRTY3JpcHROYW1lID0gY29udGVudFNjcmlwdE5hbWU7XG5cdFx0dGhpcy5vcHRpb25zID0gb3B0aW9ucztcblx0XHR0aGlzLmlkID0gTWF0aC5yYW5kb20oKS50b1N0cmluZygzNikuc2xpY2UoMik7XG5cdFx0dGhpcy5hYm9ydENvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG5cdFx0dGhpcy5zdG9wT2xkU2NyaXB0cygpO1xuXHRcdHRoaXMubGlzdGVuRm9yTmV3ZXJTY3JpcHRzKCk7XG5cdH1cblx0Z2V0IHNpZ25hbCgpIHtcblx0XHRyZXR1cm4gdGhpcy5hYm9ydENvbnRyb2xsZXIuc2lnbmFsO1xuXHR9XG5cdGFib3J0KHJlYXNvbikge1xuXHRcdHJldHVybiB0aGlzLmFib3J0Q29udHJvbGxlci5hYm9ydChyZWFzb24pO1xuXHR9XG5cdGdldCBpc0ludmFsaWQoKSB7XG5cdFx0aWYgKGJyb3dzZXIucnVudGltZT8uaWQgPT0gbnVsbCkgdGhpcy5ub3RpZnlJbnZhbGlkYXRlZCgpO1xuXHRcdHJldHVybiB0aGlzLnNpZ25hbC5hYm9ydGVkO1xuXHR9XG5cdGdldCBpc1ZhbGlkKCkge1xuXHRcdHJldHVybiAhdGhpcy5pc0ludmFsaWQ7XG5cdH1cblx0LyoqXG5cdCogQWRkIGEgbGlzdGVuZXIgdGhhdCBpcyBjYWxsZWQgd2hlbiB0aGUgY29udGVudCBzY3JpcHQncyBjb250ZXh0IGlzXG5cdCogaW52YWxpZGF0ZWQuXG5cdCpcblx0KiBAZXhhbXBsZVxuXHQqICAgYnJvd3Nlci5ydW50aW1lLm9uTWVzc2FnZS5hZGRMaXN0ZW5lcihjYik7XG5cdCogICBjb25zdCByZW1vdmVJbnZhbGlkYXRlZExpc3RlbmVyID0gY3R4Lm9uSW52YWxpZGF0ZWQoKCkgPT4ge1xuXHQqICAgICBicm93c2VyLnJ1bnRpbWUub25NZXNzYWdlLnJlbW92ZUxpc3RlbmVyKGNiKTtcblx0KiAgIH0pO1xuXHQqICAgLy8gLi4uXG5cdCogICByZW1vdmVJbnZhbGlkYXRlZExpc3RlbmVyKCk7XG5cdCpcblx0KiBAcmV0dXJucyBBIGZ1bmN0aW9uIHRvIHJlbW92ZSB0aGUgbGlzdGVuZXIuXG5cdCovXG5cdG9uSW52YWxpZGF0ZWQoY2IpIHtcblx0XHR0aGlzLnNpZ25hbC5hZGRFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgY2IpO1xuXHRcdHJldHVybiAoKSA9PiB0aGlzLnNpZ25hbC5yZW1vdmVFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgY2IpO1xuXHR9XG5cdC8qKlxuXHQqIFJldHVybiBhIHByb21pc2UgdGhhdCBuZXZlciByZXNvbHZlcy4gVXNlZnVsIGlmIHlvdSBoYXZlIGFuIGFzeW5jIGZ1bmN0aW9uXG5cdCogdGhhdCBzaG91bGRuJ3QgcnVuIGFmdGVyIHRoZSBjb250ZXh0IGlzIGV4cGlyZWQuXG5cdCpcblx0KiBAZXhhbXBsZVxuXHQqICAgY29uc3QgZ2V0VmFsdWVGcm9tU3RvcmFnZSA9IGFzeW5jICgpID0+IHtcblx0KiAgICAgaWYgKGN0eC5pc0ludmFsaWQpIHJldHVybiBjdHguYmxvY2soKTtcblx0KlxuXHQqICAgICAvLyAuLi5cblx0KiAgIH07XG5cdCovXG5cdGJsb2NrKCkge1xuXHRcdHJldHVybiBuZXcgUHJvbWlzZSgoKSA9PiB7fSk7XG5cdH1cblx0LyoqXG5cdCogV3JhcHBlciBhcm91bmQgYHdpbmRvdy5zZXRJbnRlcnZhbGAgdGhhdCBhdXRvbWF0aWNhbGx5IGNsZWFycyB0aGUgaW50ZXJ2YWxcblx0KiB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogSW50ZXJ2YWxzIGNhbiBiZSBjbGVhcmVkIGJ5IGNhbGxpbmcgdGhlIG5vcm1hbCBgY2xlYXJJbnRlcnZhbGAgZnVuY3Rpb24uXG5cdCovXG5cdHNldEludGVydmFsKGhhbmRsZXIsIHRpbWVvdXQpIHtcblx0XHRjb25zdCBpZCA9IHNldEludGVydmFsKCgpID0+IHtcblx0XHRcdGlmICh0aGlzLmlzVmFsaWQpIGhhbmRsZXIoKTtcblx0XHR9LCB0aW1lb3V0KTtcblx0XHR0aGlzLm9uSW52YWxpZGF0ZWQoKCkgPT4gY2xlYXJJbnRlcnZhbChpZCkpO1xuXHRcdHJldHVybiBpZDtcblx0fVxuXHQvKipcblx0KiBXcmFwcGVyIGFyb3VuZCBgd2luZG93LnNldFRpbWVvdXRgIHRoYXQgYXV0b21hdGljYWxseSBjbGVhcnMgdGhlIGludGVydmFsXG5cdCogd2hlbiBpbnZhbGlkYXRlZC5cblx0KlxuXHQqIFRpbWVvdXRzIGNhbiBiZSBjbGVhcmVkIGJ5IGNhbGxpbmcgdGhlIG5vcm1hbCBgc2V0VGltZW91dGAgZnVuY3Rpb24uXG5cdCovXG5cdHNldFRpbWVvdXQoaGFuZGxlciwgdGltZW91dCkge1xuXHRcdGNvbnN0IGlkID0gc2V0VGltZW91dCgoKSA9PiB7XG5cdFx0XHRpZiAodGhpcy5pc1ZhbGlkKSBoYW5kbGVyKCk7XG5cdFx0fSwgdGltZW91dCk7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGNsZWFyVGltZW91dChpZCkpO1xuXHRcdHJldHVybiBpZDtcblx0fVxuXHQvKipcblx0KiBXcmFwcGVyIGFyb3VuZCBgd2luZG93LnJlcXVlc3RBbmltYXRpb25GcmFtZWAgdGhhdCBhdXRvbWF0aWNhbGx5IGNhbmNlbHNcblx0KiB0aGUgcmVxdWVzdCB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogQ2FsbGJhY2tzIGNhbiBiZSBjYW5jZWxlZCBieSBjYWxsaW5nIHRoZSBub3JtYWwgYGNhbmNlbEFuaW1hdGlvbkZyYW1lYFxuXHQqIGZ1bmN0aW9uLlxuXHQqL1xuXHRyZXF1ZXN0QW5pbWF0aW9uRnJhbWUoY2FsbGJhY2spIHtcblx0XHRjb25zdCBpZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSgoLi4uYXJncykgPT4ge1xuXHRcdFx0aWYgKHRoaXMuaXNWYWxpZCkgY2FsbGJhY2soLi4uYXJncyk7XG5cdFx0fSk7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGNhbmNlbEFuaW1hdGlvbkZyYW1lKGlkKSk7XG5cdFx0cmV0dXJuIGlkO1xuXHR9XG5cdC8qKlxuXHQqIFdyYXBwZXIgYXJvdW5kIGB3aW5kb3cucmVxdWVzdElkbGVDYWxsYmFja2AgdGhhdCBhdXRvbWF0aWNhbGx5IGNhbmNlbHMgdGhlXG5cdCogcmVxdWVzdCB3aGVuIGludmFsaWRhdGVkLlxuXHQqXG5cdCogQ2FsbGJhY2tzIGNhbiBiZSBjYW5jZWxlZCBieSBjYWxsaW5nIHRoZSBub3JtYWwgYGNhbmNlbElkbGVDYWxsYmFja2Bcblx0KiBmdW5jdGlvbi5cblx0Ki9cblx0cmVxdWVzdElkbGVDYWxsYmFjayhjYWxsYmFjaywgb3B0aW9ucykge1xuXHRcdGNvbnN0IGlkID0gcmVxdWVzdElkbGVDYWxsYmFjaygoLi4uYXJncykgPT4ge1xuXHRcdFx0aWYgKCF0aGlzLnNpZ25hbC5hYm9ydGVkKSBjYWxsYmFjayguLi5hcmdzKTtcblx0XHR9LCBvcHRpb25zKTtcblx0XHR0aGlzLm9uSW52YWxpZGF0ZWQoKCkgPT4gY2FuY2VsSWRsZUNhbGxiYWNrKGlkKSk7XG5cdFx0cmV0dXJuIGlkO1xuXHR9XG5cdGFkZEV2ZW50TGlzdGVuZXIodGFyZ2V0LCB0eXBlLCBoYW5kbGVyLCBvcHRpb25zKSB7XG5cdFx0aWYgKHR5cGUgPT09IFwid3h0OmxvY2F0aW9uY2hhbmdlXCIpIHtcblx0XHRcdGlmICh0aGlzLmlzVmFsaWQpIHRoaXMubG9jYXRpb25XYXRjaGVyLnJ1bigpO1xuXHRcdH1cblx0XHR0YXJnZXQuYWRkRXZlbnRMaXN0ZW5lcj8uKHR5cGUuc3RhcnRzV2l0aChcInd4dDpcIikgPyBnZXRVbmlxdWVFdmVudE5hbWUodHlwZSkgOiB0eXBlLCBoYW5kbGVyLCB7XG5cdFx0XHQuLi5vcHRpb25zLFxuXHRcdFx0c2lnbmFsOiB0aGlzLnNpZ25hbFxuXHRcdH0pO1xuXHR9XG5cdC8qKlxuXHQqIEBpbnRlcm5hbFxuXHQqIEFib3J0IHRoZSBhYm9ydCBjb250cm9sbGVyIGFuZCBleGVjdXRlIGFsbCBgb25JbnZhbGlkYXRlZGAgbGlzdGVuZXJzLlxuXHQqL1xuXHRub3RpZnlJbnZhbGlkYXRlZCgpIHtcblx0XHR0aGlzLmFib3J0KFwiQ29udGVudCBzY3JpcHQgY29udGV4dCBpbnZhbGlkYXRlZFwiKTtcblx0XHRsb2dnZXIuZGVidWcoYENvbnRlbnQgc2NyaXB0IFwiJHt0aGlzLmNvbnRlbnRTY3JpcHROYW1lfVwiIGNvbnRleHQgaW52YWxpZGF0ZWRgKTtcblx0fVxuXHRzdG9wT2xkU2NyaXB0cygpIHtcblx0XHRkb2N1bWVudC5kaXNwYXRjaEV2ZW50KG5ldyBDdXN0b21FdmVudChDb250ZW50U2NyaXB0Q29udGV4dC5TQ1JJUFRfU1RBUlRFRF9NRVNTQUdFX1RZUEUsIHsgZGV0YWlsOiB7XG5cdFx0XHRjb250ZW50U2NyaXB0TmFtZTogdGhpcy5jb250ZW50U2NyaXB0TmFtZSxcblx0XHRcdG1lc3NhZ2VJZDogdGhpcy5pZFxuXHRcdH0gfSkpO1xuXHRcdGlmICghdGhpcy5vcHRpb25zPy5ub1NjcmlwdFN0YXJ0ZWRQb3N0TWVzc2FnZSkgd2luZG93LnBvc3RNZXNzYWdlKHtcblx0XHRcdHR5cGU6IENvbnRlbnRTY3JpcHRDb250ZXh0LlNDUklQVF9TVEFSVEVEX01FU1NBR0VfVFlQRSxcblx0XHRcdGNvbnRlbnRTY3JpcHROYW1lOiB0aGlzLmNvbnRlbnRTY3JpcHROYW1lLFxuXHRcdFx0bWVzc2FnZUlkOiB0aGlzLmlkXG5cdFx0fSwgXCIqXCIpO1xuXHR9XG5cdHZlcmlmeVNjcmlwdFN0YXJ0ZWRFdmVudChldmVudCkge1xuXHRcdGNvbnN0IGlzU2FtZUNvbnRlbnRTY3JpcHQgPSBldmVudC5kZXRhaWw/LmNvbnRlbnRTY3JpcHROYW1lID09PSB0aGlzLmNvbnRlbnRTY3JpcHROYW1lO1xuXHRcdGNvbnN0IGlzRnJvbVNlbGYgPSBldmVudC5kZXRhaWw/Lm1lc3NhZ2VJZCA9PT0gdGhpcy5pZDtcblx0XHRyZXR1cm4gaXNTYW1lQ29udGVudFNjcmlwdCAmJiAhaXNGcm9tU2VsZjtcblx0fVxuXHRsaXN0ZW5Gb3JOZXdlclNjcmlwdHMoKSB7XG5cdFx0Y29uc3QgY2IgPSAoZXZlbnQpID0+IHtcblx0XHRcdGlmICghKGV2ZW50IGluc3RhbmNlb2YgQ3VzdG9tRXZlbnQpIHx8ICF0aGlzLnZlcmlmeVNjcmlwdFN0YXJ0ZWRFdmVudChldmVudCkpIHJldHVybjtcblx0XHRcdHRoaXMubm90aWZ5SW52YWxpZGF0ZWQoKTtcblx0XHR9O1xuXHRcdGRvY3VtZW50LmFkZEV2ZW50TGlzdGVuZXIoQ29udGVudFNjcmlwdENvbnRleHQuU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFLCBjYik7XG5cdFx0dGhpcy5vbkludmFsaWRhdGVkKCgpID0+IGRvY3VtZW50LnJlbW92ZUV2ZW50TGlzdGVuZXIoQ29udGVudFNjcmlwdENvbnRleHQuU0NSSVBUX1NUQVJURURfTUVTU0FHRV9UWVBFLCBjYikpO1xuXHR9XG59O1xuLy8jZW5kcmVnaW9uXG5leHBvcnQgeyBDb250ZW50U2NyaXB0Q29udGV4dCB9O1xuIl0sInhfZ29vZ2xlX2lnbm9yZUxpc3QiOlswLDYsNyw4LDksMTQsMTUsMTYsMTcsMTgsMTldLCJtYXBwaW5ncyI6Ijs7Q0FDQSxTQUFTLG9CQUFvQixZQUFZO0VBQ3hDLE9BQU87Q0FDUjs7O0NDVUEsU0FBZ0IsbUJBQW1CLE9BQTZDO0VBQzlFLE1BQU0sY0FBYyxDQUFDLEdBQUcsS0FBSyxDQUFDLENBQUMsS0FBSyxnQkFBZ0I7RUFDcEQsTUFBTSwyQkFBVyxJQUFJLElBQStCO0VBQ3BELE1BQU0scUNBQXFCLElBQUksSUFBd0M7RUFDdkUsTUFBTSxZQUFzQixDQUFDO0VBQzdCLE1BQU0sV0FBcUIsQ0FBQztFQUU1QixLQUFLLE1BQU0sUUFBUSxhQUNqQixTQUFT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