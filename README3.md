# AI Catalogue 第三阶段讨论记录：adapter、定位与豆包页面适配

这份文档记录本轮对话中围绕 **平台 adapter 统一接口、豆包页面定位、虚拟列表跳转、TreeNode 字段瘦身、通用定位工具、豆包 adapter 初版实现** 的讨论与实现过程。

这轮讨论的重点不是 UI 样式，而是把插件最核心的一条链路想清楚：

```text
用户在 AI 对话平台里提出问题
  -> 插件识别并记录这个用户问题
  -> 生成统一 TreeNode
  -> 侧边栏展示目录
  -> 用户点击目录项
  -> 页面能跳回对应的原始消息 DOM
```

其中最难的部分，是“如何在豆包这种可能使用虚拟列表、懒加载、DOM 重建的页面里，稳定地跳回某一条消息”。

## 1. 项目目录与上下文恢复

一开始对话时，工作目录误在：

```text
C:\Users\yuan\Documents\ai对话插件
```

但真正项目目录是：

```text
E:\AIcatalogue
```

确认项目后，我们看到这是一个 WXT 浏览器扩展项目，主要结构包括：

```text
entrypoints/content.ts
src/core/types.ts
src/core/tree.ts
src/ui/sidebar.ts
src/ui/sidebar.html
src/ui/sidebar.css
src/adapters/doubao.ts
```

当时项目已有一个 demo 侧边栏，可以渲染树形目录，但还没有真正从豆包或 ChatGPT 页面采集消息。也就是说，项目已经有“目录树渲染能力”，但还缺少：

```text
平台页面 -> adapter -> TreeNode[] -> 存储 -> 渲染 -> 点击跳转
```

这轮讨论就是从“定义 adapter 的统一接口”开始推进。

## 2. adapter 的职责边界

我们先确认了一个核心理解：**adapter 是针对不同 AI 对话平台的适配层**。

不同平台的 DOM 结构、消息 id、输入框、滚动容器、懒加载方式都不一样，但项目内部不能让 UI 和 core 层直接依赖这些平台细节。因此 adapter 的职责是：

```text
豆包 DOM / ChatGPT DOM / 其他平台 DOM
  -> 平台 adapter
  -> 统一内部数据结构 TreeNode
  -> buildDirectoryTree
  -> sidebar 渲染
```

最初我们讨论过 adapter 是否应该直接输出 `TreeNode[]`。后面结合第一版产品策略，我们把它进一步拆清楚：

- adapter 负责识别平台、监听页面、提取消息文本、提取平台消息 id、执行页面跳转。
- core 负责定义统一数据结构、文本 hash、树构建、存储。
- UI 负责渲染目录、处理点击状态。

第一版 adapter 接口的方向被确定为：

```ts
interface PlatformAdapter {
  platform: PlatformId;
  matches(context: AdapterContext): boolean;
  getConversationId(context: AdapterContext): string | null;
  observe(context: AdapterContext, emit: AdapterEmit): AdapterDispose;
  scrollToNode(context: AdapterContext, node: TreeNode): Promise<boolean>;
}
```

其中 `observe` 用来监听“插件运行之后新增的消息”，`scrollToNode` 用来点击目录后跳回原始消息。

## 3. 第一版产品边界：只记录插件运行后的对话

我们专门讨论了是否要扫描历史对话。

最后决定第一版先做：

```text
安装插件 / content script 注入之后产生的对话，才进入目录。
```

不优先恢复历史对话，原因是：

1. 历史消息可能已经被虚拟列表卸载，DOM 不完整。
2. 历史消息虽然有文本，但很难可靠还原“这条追问当时挂在哪个父问题下面”。
3. 如果只按时间顺序自动推断父子关系，可能生成看似合理但实际错误的目录树。
4. 第一版真正需要验证的是：用户继续追问时，插件是否能实时捕获并形成可点击目录。

这个决定大幅降低了 adapter 的复杂度。adapter 不需要一开始全量扫描历史页面，而是从当前页面状态开始观察后续新增消息。

## 4. 最核心难点：虚拟列表和懒加载下如何跳回消息

这是本轮讨论最重要、也花时间最多的地方。

我们一开始自然想到“给消息 DOM 注入一个锚点”，比如：

```html
<div data-ai-catalogue-anchor="ai-catalogue-xxx">
```

但很快发现这不够。因为豆包页面可能使用虚拟列表：

- 当前屏幕外的消息 DOM 会被销毁。
- 滚动到其他位置后，之前的元素引用会失效。
- 页面刷新后，所有我们注入的 DOM 属性都会消失。
- 平台重新渲染时，class 名和 DOM 层级都可能变化。
- 不能依赖像素高度或 `scrollTop`，因为虚拟列表总高度和行位置会动态变化。

因此我们把“定位”拆成两层：

```text
anchorId  = 当前页面生命周期内的快速定位手段
textHash  = 刷新、虚拟列表卸载、锚点丢失后的恢复定位手段
```

最终确定的跳转策略是：

```text
点击目录节点
  1. 先找当前页面里是否有运行时锚点
  2. 找不到，优先用平台 sourceMessageId 找 data-message-id
  3. 还找不到，扫描当前已加载的用户消息 DOM
  4. 提取每条用户消息文本，标准化后计算 textHash
  5. 与 TreeNode.textHash 比较
  6. 找到后重新给 DOM 注入锚点，方便后续快速跳转
  7. 如果当前没加载到目标消息，则向上滚动虚拟列表，等待旧消息加载，再重复扫描
```

这个方案把锚点和 hash 的职责分开了：

- 锚点不是长期存储依据，只是当前页面里的加速器。
- hash 不是坐标，而是消息文本身份指纹。
- 平台 message id 如果存在，则优先使用，因为它通常比文本 hash 更精准。

## 5. 为什么不用真实高度或 DOM 序号

讨论中专门提到一个问题：如果是虚拟列表，能不能记录消息真实高度或在列表中的位置？

结论是：不能作为核心方案。

原因如下：

1. 虚拟列表中视口外 DOM 不存在。
2. 历史消息加载后，总高度会变化。
3. 平台可能动态估算高度，再根据真实渲染结果修正。
4. 某个 `scrollTop` 对应的位置在刷新后不一定还是同一条消息。
5. DOM 节点顺序只代表“当前已加载片段”，不代表完整对话顺序。

因此我们最终定位的目标不是“某个坐标”，而是“某条消息”。

对应方案是：

```text
不要记录像素位置。
不要记录第几个 DOM 子元素。
不要只记录 CSS selector。

要记录：
sourceMessageId / textHash / order / conversationId
```

## 6. textHash 的作用与算法依据

我们讨论了 `textHash` 到底是什么。

它的作用是把用户问题文本转换成稳定、短小、便于比较的指纹：

```text
用户问题文本
  -> normalizeMessageText
  -> SHA-256
  -> textHash
```

保存时：

```text
用户发出问题
  -> 提取文本
  -> 标准化
  -> 计算 hash
  -> 保存到 TreeNode.textHash
```

跳转时：

```text
扫描聊天区域里的用户消息 DOM
  -> 提取每条消息文本
  -> 标准化
  -> 计算 hash
  -> 与 TreeNode.textHash 比较
```

我们也讨论了这类方法的算法背景。它本质上属于：

- record linkage / entity resolution
- fuzzy matching
- fingerprint matching

工程上，类似思路大量用于：

- Git 对象内容寻址
- 文件同步软件判断文件是否变化
- 浏览器缓存和 CDN 资源版本 hash
- 搜索引擎和文档去重
- 密码 hash 比较

不过第一版不用引入复杂算法，例如 MinHash、SimHash 或概率匹配。我们先做最简单、最可靠的：

```text
标准化文本的精确 SHA-256 hash 匹配
```

只有当文本重复时，再用 `order` 辅助判断。

## 7. order 的定义与重复问题处理

我们讨论了用户可能多次发送相同问题，例如：

```text
继续
继续
继续
```

这些问题的 `textHash` 会完全一样。如果只靠 hash，点击第二个“继续”可能跳到第一个或第三个。

为了解决这个问题，我们定义：

```text
order = 同一个 conversationId 内，第几个用户问题，从 1 开始递增
```

它是正序，不是倒序。

原因是，如果保存倒序，那么每新增一条消息，所有旧节点的倒序值都会变化。例如：

```text
A -> reverseOrder = 3
B -> reverseOrder = 2
C -> reverseOrder = 1
```

新增 D 后会变成：

```text
A -> reverseOrder = 4
B -> reverseOrder = 3
C -> reverseOrder = 2
D -> reverseOrder = 1
```

这会导致旧数据频繁更新。正序 `order` 一旦生成就不变，更适合作为持久字段。

跳转时，如果 `textHash` 匹配到多个候选，就选 `order` 最接近的：

```ts
matchingCandidates.sort(
  (a, b) => Math.abs(a.order - node.order) - Math.abs(b.order - node.order)
)
```

这里的 `order` 不是唯一定位依据，而是重复文本时的辅助判断。

## 8. 目录节点只记录用户问题，不记录 AI 回复

我们还讨论了一个产品层面的重要边界：目录到底记录什么？

最后确定第一版：

```text
TreeNode 只代表用户问题。
AI 回复不作为目录节点。
```

原因是：

1. 用户点击目录时真正想找的是“我当时问了什么”。
2. AI 回复通常很长，不适合作为目录标题。
3. 如果把 AI 回复也放进目录，目录会迅速变得臃肿。
4. “追问目录”的核心是问题展开路径，而不是完整聊天转录。

因此：

```text
用户问题 A
  用户追问 A1
    用户追问 A1-1
  用户追问 A2
```

而不是：

```text
用户问题 A
  AI 回复 A
    用户追问 A1
      AI 回复 A1
```

不过 adapter 仍需要能区分 user / assistant，因为捕获和定位时必须过滤出用户消息。

## 9. TreeNode 字段瘦身

本轮我们检查了 `TreeNode` 的字段是否冗余。

一开始考虑过放入：

```ts
role: "user";
anchorId: string;
isManual: boolean;
```

后来逐个删掉：

### role 删除原因

第一版目录节点已经被定义为“用户问题节点”，所以 `role: "user"` 是冗余字段。

如果未来要存完整消息流，可以另建 `MessageRecord`，在其中记录 `role`。

### anchorId 删除原因

`anchorId` 可以由 `node.id` 运行时派生：

```ts
anchorId = getNodeAnchorId(node.id)
```

它不需要持久化。刷新后锚点会丢失，即使存了也找不到原 DOM。正确做法是：

```text
找到消息 DOM 后重新注入锚点
```

### isManual 删除原因

`isManual` 与 `relationSource === "manual"` 存在语义重叠。

第一版用 `relationSource` 表达父子关系来源即可。

最终保留的 `TreeNode` 为：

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

## 10. 通用定位工具的实现

在写豆包 adapter 前，我们先实现了平台无关的通用工具。

### 文本工具

文件：

```text
src/core/text.ts
```

职责：

- `normalizeMessageText`
- `hashText`

`normalizeMessageText` 用来去掉零宽字符、压缩连续空白、消除换行差异。

`hashText` 用浏览器 Web Crypto 计算 SHA-256，作为 `textHash`。

### 锚点工具

文件：

```text
src/core/anchor.ts
```

职责：

- 将 `node.id` 转成安全锚点片段。
- 生成运行时锚点 id。
- 给消息 DOM 注入锚点。
- 从当前 DOM 中查找已注入锚点。

锚点属性使用：

```text
data-ai-catalogue-anchor
```

### DOM 定位工具

文件：

```text
src/core/dom-locator.ts
```

职责：

- 把一批消息 DOM 转换为候选项。
- 为每个候选项计算 `textHash`。
- 根据 `textHash` 和 `order` 选择最匹配的消息 DOM。

这是跨平台可复用的逻辑。豆包、ChatGPT 或其他平台只需要提供：

```text
一组用户消息 DOM
如何从 DOM 中提取消息文本
```

剩下的 hash 匹配逻辑可以复用。

## 11. 豆包真实页面研究

由于在线访问豆包页面受到环境限制，我们改为读取用户提供的真实 HTML 文件：

```text
C:\Users\yuan\Desktop\记录对话起始高度 - 豆包.html
```

通过分析文件，确认豆包真实聊天区域使用虚拟列表，结构大致是：

```text
.message-list-xxx
  .v_list-xxx
    .scroller.v_list_scroller-xxx
      .scroller_content
        .list_items
          .v_list_row
            [data-message-id]
```

真实用户消息片段类似：

```html
<div data-message-id="48783829624391682" class="flex-row flex w-full justify-end">
  <div data-container-type="block-v2">
    <div class="flex justify-end">
      <div class="bg-g-send-msg-bubble-bg">
        为什么我没有在调试台的元素里看到你说的data-msg-id这个元素
      </div>
    </div>
  </div>
</div>
```

从中得到几个结论：

1. 豆包真实消息有 `data-message-id`。
2. 用户消息通常有 `justify-end` 或内部气泡 `.bg-g-send-msg-bubble-bg`。
3. AI 回复也有 `data-message-id`，但结构不同，通常是 `relative grid`、`md-box-root` 等内容。
4. 滚动容器可以通过 `.scroller` 且包含 `[data-message-id]` 的元素查找。
5. `data-testid="message-block-container"` 在给定 HTML 中主要出现在回答说明或代码块里，不适合作为第一版真实 selector。

因此第一版豆包 adapter 优先使用：

```text
[data-message-id]
.bg-g-send-msg-bubble-bg
.scroller
```

而不依赖复杂 hash class。

## 12. 豆包 adapter 初版实现

豆包定位逻辑放在：

```text
src/adapters/doubao.ts
```

已实现能力：

- 判断当前是否豆包页面：`isDoubaoPage`
- 从 URL 提取会话 id：`getDoubaoConversationId`
- 获取当前已加载的用户消息 DOM：`getDoubaoUserMessageElements`
- 提取用户问题文本：`extractDoubaoUserMessageText`
- 查找豆包虚拟列表滚动容器：`getDoubaoMessageScroller`
- 点击目录跳转：`scrollDoubaoToNode`

跳转流程：

```text
1. findElementByNodeAnchor
2. sourceMessageId -> [data-message-id="xxx"]
3. 当前已加载用户消息 textHash 匹配
4. 注入运行时锚点
5. scrollIntoView
6. 如果没找到，向上滚动虚拟列表，等待 DOM 更新后重试
```

侧边栏点击已经接入：

```text
src/ui/sidebar.ts
```

点击目录项后，如果当前是豆包页面，会调用：

```ts
scrollDoubaoToNode(node)
```

## 13. demo 数据清理

在进入真实页面测试前，我们删除了运行时 demo 数据。

删除：

```text
src/mock/demo-nodes.ts
```

侧边栏不再渲染假目录，初始状态显示：

```text
暂无追问
```

这样实际测试时不会把 demo 节点误认为真实捕获的数据。

自动化测试文件保留，因为它们不会进入运行时页面，不属于真实页面中的测试数据。

## 14. 已通过的验证

本轮实现中多次运行过：

```text
npm.cmd run test
npm.cmd run compile
npm.cmd run build
```

测试覆盖了：

- 文本标准化
- 文本 hash
- 锚点 id 派生
- DOM 候选匹配
- 重复 hash 时用 order 选择最近候选
- 豆包 URL 匹配
- 豆包会话 id 提取
- 豆包用户消息过滤
- 豆包用户消息文本提取

构建后 WXT 生成物 `.output` 和 `.wxt` 会变化，这是构建产物，不是手写逻辑。

## 15. 本轮尚未完成的部分

目前已经完成“点击目录如何跳回消息”的底座，但还没有完成“真实页面如何自动生成目录”。

下一步应该实现：

```text
豆包 observe 捕获新用户问题
  -> 生成 TreeNode
  -> 写入 storage
  -> 侧边栏读取并刷新
  -> 点击目录跳回原消息
```

具体待办：

1. 在豆包 adapter 中增加 `observe`。
2. 用 `MutationObserver` 监听虚拟列表中的新增消息。
3. 只捕获用户消息，不捕获 AI 回复。
4. 提取：

```text
text
textHash
sourceMessageId
conversationId
order
parentId
```

5. 第一版 `parentId` 可按规则生成：

```text
第一个用户问题 parentId = null
之后每个用户问题 parentId = 上一个用户问题 id
```

6. 接入 `chrome.storage.local` 或现有 storage 封装。
7. 侧边栏从 storage 读取当前会话节点。
8. observe 捕获新问题后刷新目录。

## 16. 当前设计的总体结论

本轮最重要的设计成果是：我们没有把“定位”简单理解成滚动坐标，而是把它抽象成消息身份恢复。

最终策略是：

```text
sourceMessageId 是优先定位依据。
textHash 是持久恢复定位依据。
anchorId 是当前页面运行时加速器。
order 是重复文本时的辅助判断。
```

这套方案能比较好地应对：

- 页面刷新
- DOM 重建
- 虚拟列表卸载
- 平台 class 变化
- 用户多次发送相同短问题

第一版只记录用户问题，不记录 AI 回复，让目录保持轻量。adapter 负责平台差异，core 负责通用规则，UI 只负责渲染和点击，这个分层也为后续接入 ChatGPT 或其他 AI 平台留下了空间。

明天/下一阶段真正要点亮的是采集链路。只要 observe + storage + render 接上，就能看到第一版真实效果。
