# AI Catalogue 追问目录链路设计与调试记录

本文档用于记录这轮关于“捕捉豆包追问并生成目录树”的讨论、设计、实现过程、遇到的问题以及对应解决方案。

项目目标不是重新实现一个聊天系统，而是在豆包原生对话页面上做一个浏览器扩展：读取豆包对话 DOM，把用户问题整理成可导航的树状目录。尤其是当用户从某条回答下方点击“追问”继续提问时，新问题应该挂到原问题下面，形成层级结构。

## 一、项目现有基础

项目目录是：

```text
E:\AIcatalogue
```

这是一个 WXT 浏览器扩展项目。入口在：

```text
entrypoints/content.ts
```

内容脚本会注入到：

```text
https://www.doubao.com/*
https://chatgpt.com/*
https://chat.openai.com/*
```

已有的核心模块包括：

```text
src/core/types.ts
src/core/tree.ts
src/core/text.ts
src/core/dom-locator.ts
src/core/anchor.ts
src/adapters/doubao.ts
src/ui/sidebar.ts
```

其中最重要的是 `TreeNode` 数据结构。我们讨论时明确了一点：不能另起一套消息格式，必须沿用已有的 `TreeNode`。

当前 `TreeNode` 的核心字段是：

```ts
export interface TreeNode {
  id: string;
  platform: PlatformId;
  conversationId: string;
  text: string;
  textHash: string;
  parentId: string | null;
  order: number;
  relationSource: RelationSource;
  collapsed: boolean;
  createdAt: number;
  updatedAt: number;
  sourceMessageId?: string | null;
  sourceIdType?: SourceIdType;
}
```

这个结构已经能够表达树状关系：

```text
parentId = null        => 根问题
parentId = 某节点 id   => 某问题的子追问
```

所以后续设计都是围绕如何正确生成 `TreeNode`，以及如何正确设置 `parentId`。

## 二、存储设计

我们首先讨论的是：要不要先保存对话 id。

结论是：必须先保存 `conversationId`。因为目录树必须绑定到具体对话，否则刷新页面、切换豆包会话、进入历史会话时，扩展不知道应该恢复哪一棵树。

豆包对话 URL 通常是：

```text
https://www.doubao.com/chat/<conversationId>
```

所以项目里已有的：

```ts
getDoubaoConversationId()
```

会从 URL 中提取对话 id。

存储位置选择了浏览器扩展自己的本地存储：

```ts
chrome.storage.local
```

在 WXT 中使用封装后的：

```ts
storage
```

这块存储独立于豆包网页，不是豆包页面的 `localStorage`，豆包页面自己的 JS 一般访问不到。它属于扩展本身，按扩展 id 隔离。

最终设计了两类 key：

```text
local:conversation:doubao:<conversationId>
local:nodes:doubao:<conversationId>
```

第一类保存会话元信息：

```ts
interface ConversationRecord {
  platform: "doubao";
  conversationId: string;
  url: string;
  createdAt: number;
  updatedAt: number;
}
```

第二类保存当前会话下的 `TreeNode[]`。

对应实现文件是：

```text
src/core/catalogue-storage.ts
```

里面提供：

```ts
upsertConversation()
getConversation()
getConversationNodes()
upsertConversationNode()
```

`upsertConversationNode()` 会根据 `TreeNode.id` 或 `sourceMessageId` 去重，避免同一条消息重复入库。

## 三、消息 id 设计

接下来讨论的是：消息 id 怎么定义，是否直接使用豆包网页给的 id。

豆包消息 DOM 上有：

```html
data-message-id="..."
```

这个 id 对定位很有价值，但我们不应该把它作为整个系统唯一依赖。原因是：

- 豆包 DOM 不是公开稳定 API，未来可能改字段。
- 不同平台不一定叫 `data-message-id`。
- 虚拟列表中旧消息可能暂时不在 DOM 里。
- 刷新或滚动后，需要有多重 fallback。

所以最终分成两层：

```text
sourceMessageId：豆包原始消息 id
TreeNode.id：插件自己的节点 id
```

对于豆包：

```ts
sourceMessageId = element.dataset.messageId
sourceIdType = "data-message-id"
```

插件内部节点 id 用稳定组合：

```text
doubao:<conversationId>:<sourceMessageId>
```

如果没有 `sourceMessageId`，再降级到：

```text
doubao:<conversationId>:<order>:<textHash前8位>
```

这样既能利用豆包原生 id 快速定位，又不会把数据模型彻底绑定死在豆包 DOM 上。

## 四、为什么要使用豆包原生“追问”按钮

我们讨论过，豆包回答下方本身有一个原生“追问”按钮。点击后，豆包会在输入框中建立追问上下文，用户可以继续输入，也可以点“解释一下 / 详细展开 / 深入研究”等快捷按钮。

我们决定不替代豆包的追问能力，而是利用它：

```text
豆包负责原生追问交互
扩展负责记录追问关系、生成目录树、支持回跳
```

这样侵入性更低，也更符合真实使用方式。

一开始我们把追问入口分成三类：

1. 回答下方的追问建议，例如“你能做些什么？”
2. 输入框上方的快捷按钮，例如“解释一下 / 详细展开 / 深入研究”
3. 用户手动输入后按 Enter 或点击右下角发送按钮

后面又进一步明确：发送方式不是关键，关键是发送前是否存在追问上下文。

最终规则是：

```text
用户点击某条回答下方的“追问”
  -> 扩展记录 pendingFollowUp

下一条用户消息出现
  -> 如果 pendingFollowUp 存在
       parentId = pendingFollowUp.parentNodeId
       relationSource = "adapter"
     否则
       parentId = null
       relationSource = "unknown"
```

## 五、pendingFollowUp 如何确定来自哪条消息

这是讨论中最关键的难点之一。

问题是：用户如果已经有 A、B、C 三条消息，然后从 B 的回答下面点追问，新追问必须挂到 B，而不能挂到 C 或根节点。

我们明确不能只靠引用文本，因为引用文本可能很短、重复、截断，例如：

```text
好的
可以
有什么我可以帮你
```

所以 `pendingFollowUp` 的来源必须是点击位置，而不是文本。

理想链路：

```text
用户点击 B' 回答下方的“追问”
  -> 捕获 click event.target
  -> 找到它所属的 assistant 消息 B'
  -> 向前找到最近的 user 消息 B
  -> 找到 B 对应的 TreeNode.id
  -> pendingFollowUp.parentNodeId = B.id
```

为了尽量稳定，点击监听使用捕获阶段：

```ts
document.addEventListener("click", handleClick, true);
```

按钮识别初版使用：

```ts
button.textContent?.trim() === "追问"
```

后来发现豆包的“追问”按钮是真实 DOM，这使得这条链路可行。

但实现后又遇到新问题：按钮不一定直接在 `[data-message-id]` 消息容器内部，可能在工具栏或浮层中。因此只靠：

```ts
button.closest("[data-message-id]")
```

不够稳。

后续补了一个基于屏幕位置的 fallback：

```text
如果 closest 找不到 assistant 消息
  -> 根据按钮坐标找附近最近的 assistant 消息
```

对应逻辑在：

```text
src/adapters/doubao-catalogue.ts
```

相关函数：

```ts
findAssistantMessageForFollowUpButton()
findNearestAssistantMessageByPosition()
```

## 六、为什么用户消息不能一出现就入树

另一个重要讨论是：用户发送消息后，是否马上加入目录树。

最开始我们认为，用户消息一旦出现在 DOM 中就可以保存，因为用户消息不像 assistant 回复那样流式变化。

后来你指出一个更合理的产品语义：

```text
如果用户发送追问后立刻取消生成，说明这次追问不是他满意的问题，不应该加入目录树。
```

因此我们修改了设计：

```text
新用户消息出现
  -> 先进入 pendingUserMessage
  -> 等后续 assistant 回复稳定
  -> 再提交为 TreeNode

如果用户取消生成 / 超时 / 切换会话
  -> 丢弃 pendingUserMessage
```

这使得 `TreeNode` 不再代表“用户曾经按过发送”，而代表：

```text
这轮问题形成了有效对话分支
```

这个语义对目录树更合理。

## 七、状态机设计

最终我们把链路抽象成一个状态机。

### 1. idle

初始状态，没有待处理追问，也没有待处理用户消息。

可能转移：

```text
点击“追问”
  -> pendingFollowUp

直接发送普通问题
  -> pendingUserMessage(parentId = null)
```

### 2. pendingFollowUp

表示用户点击了某条回答下面的“追问”，扩展已经知道下一条问题应该挂到哪个父节点，但新用户消息还没有出现。

保存内容：

```ts
pendingFollowUp = {
  parentNodeId,
  conversationId,
  createdAt
}
```

转移：

```text
新 user 消息出现
  -> pendingUserMessage(parentId = pendingFollowUp.parentNodeId)

超时 / 切换会话
  -> idle
```

### 3. pendingUserMessage

表示新用户消息已经出现，但尚未确认 assistant 回复稳定，所以不立即写入目录树。

保存内容：

```ts
pendingUserMessage = {
  conversationId,
  element,
  sourceMessageId,
  text,
  textHash,
  parentId,
  relationSource,
  order,
  createdAt
}
```

转移：

```text
assistant 回复稳定
  -> commit TreeNode
  -> idle

超时 / DOM 消失 / 切换会话
  -> discard
  -> idle
```

### 4. committed

这是瞬时动作，不长期保存状态。

执行内容：

```text
pendingUserMessage -> TreeNode
upsertConversationNode(node)
renderTree(nodes)
```

## 八、如何判断 assistant 回复稳定

这个点经历了多次调整。

最开始我们想用“回答下方操作按钮出现”作为稳定信号，例如：

```text
复制
朗读
点赞
点踩
追问
重新生成
```

你后面补充说，可以用“重新生成”出现作为稳定标志。因为它说明当前回答已经完成，可以重新生成。

但实际调试中遇到问题：豆包的“重新生成”按钮可能是纯图标按钮，DOM 上不一定有清晰的 `textContent`。截图中按钮类似：

```html
<button
  data-disabled="false"
  data-loading="false"
  data-dbx-name="button"
  data-state="closed"
  data-trigger-type="hover"
>
  <div class="min-w-0 truncate">
    <svg>...</svg>
  </div>
</button>
```

所以如果只检测：

```ts
text.includes("重新生成")
```

可能永远命中不了。

实际测试时，日志显示：

```text
capture pending user message
pending user message waits for stable assistant
pending user message already exists
pending user message waits for stable assistant
...
```

这说明新消息已经捕获，但一直卡在“等待稳定回复”，导致后续消息也无法继续处理。

解决方案是放宽稳定判断：

1. 优先检测 `aria-label/title/textContent` 中是否包含“重新生成”
2. 检测 assistant 内部是否出现文本为“追问”的按钮
3. 检测 assistant 内部是否出现操作按钮组
4. 检测 assistant 附近是否出现操作按钮组

最终逻辑大概是：

```ts
return (
  hasRegenerateButton(assistantMessage) ||
  hasFollowUpButton(assistantMessage) ||
  hasActionButtonCluster(assistantMessage) ||
  hasStableActionNearMessage(assistantMessage)
);
```

其中“操作按钮组”大致是：

```text
出现 3 个以上像豆包操作栏的 button
```

这解决了纯图标按钮无法通过文本识别的问题。

## 九、新对话 URL 跳转带来的问题

这是另一个关键坑。

豆包新对话不是一开始就有最终对话 id。它的 URL 流程是：

```text
https://www.doubao.com/chat
发送消息后
https://www.doubao.com/chat/local_id
然后再跳到
https://www.doubao.com/chat/<真实id>
```

一开始我们的 `isDoubaoPage()` 只认：

```text
/chat/<id>
```

不认：

```text
/chat
```

这导致 content script 虽然注入了，但状态机可能不启动，或者跳转阶段没有正确扫描。

后来修改为：

```ts
location.pathname === "/chat" ||
location.pathname.startsWith("/chat/")
```

同时，`/chat/local_id` 或 `/chat/local_*` 阶段不入库：

```ts
isProvisionalConversationId(conversationId)
```

只有跳到最终真实 id 后才保存：

```text
local_id 阶段：监听但不保存
真实 id 阶段：扫描当前 DOM 并写入真实 conversationId
```

这避免了把目录树存到临时会话下面。

## 十、为什么日志在网页控制台

调试时你问到：为什么日志显示在豆包网页控制台，而不是插件控制台。

原因是这段逻辑运行在 content script 中：

```text
content script 属于扩展代码
但执行在目标网页上下文旁边
```

它需要直接访问豆包 DOM：

```text
读取 [data-message-id]
监听“追问”按钮 click
扫描操作栏按钮
创建页面内浮动侧栏
```

这些能力都必须在 content script 中完成。

因此：

```ts
console.log()
```

会出现在豆包页面 DevTools Console，而不是扩展 background/service worker 控制台。

后续如果需要，可以加日志转发：

```text
content script
  -> chrome.runtime.sendMessage()
  -> background service worker console.log()
```

但当前调试阶段，网页控制台更方便，因为可以同时检查 DOM、按钮、消息节点。

## 十一、调试日志设计

为了定位链路问题，我们加了日志。

入口日志：

```text
[AI Catalogue] content script boot
```

状态机日志前缀：

```text
[AI Catalogue][Doubao]
```

关键日志包括：

```text
start controller
skip scan without final conversation id
conversation changed
scan user messages
capture pending user message
pending user message waits for stable assistant
stable assistant matched regenerate button
stable assistant matched follow-up button
stable assistant matched action button cluster
stable assistant matched nearby action button cluster
commit tree node
follow-up button clicked
matched assistant message by follow-up button position
capture follow-up context
```

通过这些日志，我们定位过几个问题：

### 1. 没有 start controller

最开始你说豆包页面没有 `start controller`。

可能原因有两个：

- `console.debug` 被 DevTools 隐藏
- content script 没注入或没有加载新 build

解决：

- 把日志从 `console.debug` 改成 `console.log`
- 在 content script 入口加 `content script boot`

### 2. 只能捕获第一条消息

日志显示：

```text
pending user message already exists
pending user message waits for stable assistant
```

原因：

```text
第一条消息进入 pendingUserMessage 后迟迟无法 commit
状态机不允许捕获下一条消息
```

解决：

```text
放宽 assistant 稳定判断
增加操作按钮组检测
```

### 3. 有消息但没有层级

现象：

```text
目录出现多个节点
但都在根层级
```

原因：

```text
新追问的 TreeNode.parentId = null
```

进一步原因可能是：

- 没有捕获到“追问”按钮点击
- 捕获到了点击，但没有找到所属 assistant 消息
- 找到了 assistant，但没有找到前一条 user 消息
- 找到了 user 消息，但 storage 里暂时没找到对应父节点

解决：

1. 追问按钮归属增加位置 fallback
2. 即使 storage 暂时找不到父节点，也用父消息 `sourceMessageId` 确定性计算父节点 id

```ts
const parentNodeId =
  parentNode?.id ?? createNodeId(conversationId, userSourceMessageId, 0, "");
```

这样只要父消息 id 存在，子节点就能挂到同一个确定性父 id 上。

## 十二、当前链路总结

最终链路是：

```text
content script 注入
  -> createSidebar()
  -> startDoubaoCatalogue()

进入豆包聊天页
  -> 识别 /chat、/chat/local_id、/chat/<真实id>
  -> 临时 id 不保存
  -> 真实 id 才保存

扫描用户消息
  -> 发现新 user DOM
  -> 等 500ms 确认文本和 messageId 稳定
  -> 进入 pendingUserMessage

等待回答稳定
  -> 检测重新生成/追问/操作按钮组
  -> 稳定后 commit TreeNode
  -> 写入 chrome.storage.local
  -> renderTree()

点击追问
  -> 捕获“追问”按钮
  -> 找所属 assistant 消息
  -> 找前一个 user 消息
  -> 计算 parentNodeId
  -> pendingFollowUp

下一条用户消息
  -> 消费 pendingFollowUp
  -> parentId = parentNodeId
  -> relationSource = "adapter"
  -> 回答稳定后入树
```

## 十三、当前已经修改/新增的核心文件

### `src/core/catalogue-storage.ts`

新增扩展本地存储层，负责：

- 保存会话元信息
- 读取会话节点
- upsert 节点
- 按 `id` 或 `sourceMessageId` 去重

### `src/adapters/doubao.ts`

增强豆包 DOM adapter：

- 支持 `/chat`
- 获取全部 `[data-message-id]` 消息
- 判断 user 消息
- 从 assistant 向前找最近 user 消息

### `src/adapters/doubao-catalogue.ts`

新增豆包目录状态机，负责：

- 监听点击“追问”
- 捕获 pendingFollowUp
- 捕获 pendingUserMessage
- 判断 assistant 是否稳定
- 提交 TreeNode
- 输出调试日志

### `src/ui/sidebar.ts`

侧栏启动时接入豆包目录状态机：

```ts
startDoubaoCatalogue({
  onNodesChange(nodes) {
    renderTree(shadow, nodes);
  }
});
```

### `entrypoints/content.ts`

加了 content script boot 日志：

```ts
console.log("[AI Catalogue] content script boot", {
  href: window.location.href
});
```

## 十四、下一步建议

当前主要链路已经打通，但后续还有几个值得继续优化的点：

### 1. 清理调试日志

现在日志偏多，适合调试，不适合长期保留。

后续可以加一个开关：

```ts
const DEBUG = true;
```

或者从 storage 里读取 debug 配置。

### 2. 更精确识别“重新生成”

目前为了跑通链路，使用了操作按钮组作为稳定信号。后面可以进一步观察豆包“重新生成”按钮是否有固定：

```text
aria-label
title
svg path
data-* 属性组合
```

如果能找到稳定特征，就可以减少误判。

### 3. 处理用户取消追问引用

目前 pendingFollowUp 主要靠 TTL 和会话切换清理。

后续可以监听输入框引用块是否消失：

```text
引用块消失
  -> 清空 pendingFollowUp
```

这样更符合真实操作。

### 4. 处理历史消息全量恢复

现在主要依赖当前可见/已加载 DOM。豆包是虚拟列表，旧消息可能没有加载。

后续可以：

- 页面打开时读取 storage 直接渲染已有目录
- 用户点击目录节点时再滚动加载旧消息定位
- 必要时增加“重新扫描当前会话”按钮

### 5. ChatGPT adapter

当前状态机是豆包专用。未来可以复用核心思路，为 ChatGPT 做 adapter：

```text
平台 adapter 负责 DOM 识别
core tree/storage 继续复用
```

## 十五、最终设计原则

这轮讨论最终沉淀出几个原则：

1. **TreeNode 是唯一目录节点格式**  
   不新增并行消息模型，避免后续维护两套结构。

2. **豆包原生 id 要存，但不完全依赖**  
   `sourceMessageId` 用于定位，`TreeNode.id` 是插件内部主键。

3. **利用豆包原生追问，不替代它**  
   豆包负责交互，插件负责记录关系。

4. **点击位置决定追问父节点，不靠引用文本猜**  
   文本可能重复，DOM 位置更可靠。

5. **用户消息先 pending，回答稳定后才入树**  
   取消生成的问题不进入目录。

6. **临时 conversationId 不入库**  
   `/chat/local_id` 只是中间态，必须等真实 id。

7. **宁可漏挂，不要错挂**  
   如果无法可靠确定父节点，应该保守处理，避免污染目录树。

8. **日志先帮助跑通链路，稳定后再收敛**  
   当前阶段需要可观察性，后续再做 debug 开关。

