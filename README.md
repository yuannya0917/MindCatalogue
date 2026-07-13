# AI Catalogue 开发记录

## 1. 项目起点

本项目要做的是一个 AI 对话浏览器插件。它面向的重点用户是学生和研究人员，而不是以程序员工作流为中心。

在学习、读论文、准备课程作业或探索研究问题时，用户经常会对 AI 的回答继续追问。一段对话最终往往不再是一条简单的时间线，而会自然形成多个分支：一个总问题引出若干子问题，某个子问题又会继续细化。

现有 AI 产品虽然普遍支持继续追问，但它们的对话界面通常只把消息按时间排开，不能清楚表达“这条追问是从哪一个问题继续来的”。本插件希望补上这个能力：在对话页旁显示一个可点击的树状目录，记录并展示原问题与追问之间的层级关系。

项目的第一版卖点是“思路导航”，不是替代 AI，也不是自动生成学习笔记。用户能从右侧目录看见自己的问题是如何一步步展开的，并点击任意问题回到对应消息位置。

示意如下：

```text
机器学习是什么？
|- 监督学习和无监督学习有什么区别？
|  `- 能不能用生活里的例子解释？
`- 梯度下降怎么理解？
```

## 2. 支持平台的讨论与选择

最初讨论过是否只支持带有“追问”能力的 AI 产品。结论是：第一版优先支持有明显追问场景的平台会更合适，因为产品的价值正是保存追问分支；没有追问功能的平台，后续仍可以通过用户手动指定父问题或规则推断来形成目录，但不应阻塞第一版。

用户希望优先支持豆包网页版，并确认豆包网页端存在追问功能。之后又确定第一阶段同时以豆包和 ChatGPT 为目标：

- 豆包：先做完整适配，作为第一条真正跑通的链路。
- ChatGPT：先保留站点权限和通用结构，后续增加独立 adapter。
- 其他 AI 产品：暂时不做页面适配，但通用部分要能复用，避免将 DOM 选择器和平台逻辑写死在树、存储或 UI 中。

我们查过消息标识问题。豆包页面可以利用其消息相关的 DOM 标识作为优先定位线索，但这类属性不是稳定的官方 API，因此必须准备回退方案。ChatGPT 网页端在公开代码和常见 DOM 中可能出现 `data-message-author-role`、`data-message-id`、`data-testid^="conversation-turn"` 等线索，但不能把某个类名当成长期可靠的契约。

因此得到一个原则：平台原始消息 ID 很有价值，但插件仍要有自己的稳定节点 ID；页面 DOM 改动时，也能退回到文本哈希、消息顺序等方式定位。

## 3. 产品交互范围

第一版交互被收敛为一个简单闭环：

1. 在 AI 对话页右侧展示侧边栏。
2. 侧边栏按树形目录展示用户问题与追问。
3. 点击目录项，页面滚动到该用户问题对应的位置。
4. 当前点击的目录项显示选中状态。
5. 子树可以记录折叠状态，为后续折叠交互做准备。

没有在第一版中加入自动总结、复杂标签、富文本编辑、多人协作等功能。原因是这些功能虽然有吸引力，却会模糊核心验证目标：用户是否真的需要“可回到原消息的追问树”。

## 4. 历史对话与数据边界

我们明确决定：先只处理安装插件之后产生、或至少被插件从一开始观察到的对话。

历史对话中的消息虽然可能仍在页面中，但插件很难可靠判断当时每一次追问究竟是基于哪一条问题产生的。仅按时间顺序补建树会产生看似精确、实际错误的层级关系。对学习和研究场景而言，错误的思路关系比缺失的关系更容易误导人。

所以第一版不承诺恢复历史追问树。未来如需支持历史会话，可以考虑提供手动指定父节点或“推测关系后由用户确认”的模式，但不能把推测结果伪装成真实记录。

## 5. 技术选型讨论

插件采用 WXT + TypeScript。

选择 WXT 的原因是它面向浏览器扩展，能处理内容脚本、扩展构建和 Chrome Manifest 等基础工作；TypeScript 则用于约束跨平台节点数据、适配器输入输出和存储结构。

UI 方面讨论过 React 和 jQuery，最后确定第一版采用原生 HTML、CSS 和 TypeScript，并保持三个文件分离：

- HTML 负责侧边栏骨架。
- CSS 负责树形目录的视觉和状态样式。
- TypeScript 负责树渲染、点击和状态。

不引入 React 的原因不是 React 不好，而是当前侧边栏交互很轻，组件状态和依赖成本暂时没有带来足够收益。jQuery 也不适合作为现代 TypeScript 插件的主要 UI 层；原生 DOM API 足以处理这类小型界面，并且能让平台 DOM 处理更直接。

## 6. 树节点数据结构的设计

讨论后没有把整个目录树直接嵌套保存，而是采用“扁平节点数组 + `parentId`”的存储形式。渲染时再把数组转换为树。

这样做有几个原因：

- 单个节点更新、删除、移动或修改父节点更直接。
- 浏览器存储更容易按会话保存和读取。
- 不会因为修改深层节点而重写一整棵嵌套树。
- 后续可支持手动调整父子关系。
- 可以在构树时统一处理父节点不存在、循环引用等异常数据。

当前核心类型位于 [src/core/types.ts](./src/core/types.ts)，主要字段如下：

```ts
interface TreeNode {
  id: string;
  platform: "doubao" | "chatgpt";
  conversationId: string;
  text: string;
  textHash: string;
  parentId: string | null;
  order: number;
  relationSource: "adapter" | "rule" | "manual" | "unknown";
  collapsed: boolean;
  createdAt: number;
  updatedAt: number;
  sourceMessageId?: string | null;
  sourceIdType?: "data-msg-id" | "data-message-id" | "text-hash" | "index" | "unknown";
}
```

字段含义和设计理由：

- `id`：插件生成的稳定目录节点 ID。它不依赖某个平台的 DOM 属性，因此是目录、锚点和存储之间的主键。
- `platform`：节点属于哪个平台，目前定义为 `doubao` 或 `chatgpt`。
- `conversationId`：平台会话 ID，用来把目录按对话隔离保存。
- `text`：侧边栏中显示的用户问题文本。
- `textHash`：标准化问题文本的哈希。刷新、虚拟列表重绘或平台不提供消息 ID 时，可帮助重新寻找原始 DOM。
- `parentId`：父问题的插件节点 ID；根问题为 `null`。这是表达追问层级的核心字段。
- `order`：同一会话内用户问题的正序序号，用作稳定排序和最终回退定位信息。
- `relationSource`：父子关系来自哪里。`adapter` 表示平台适配器直接获得；`rule` 表示根据规则推断；`manual` 表示用户手动调整；`unknown` 表示尚未确认。
- `collapsed`：记录该节点的子节点是否处于折叠状态。
- `createdAt`、`updatedAt`：保留节点创建和最后更新时间，为存储同步和后续编辑提供基础。
- `sourceMessageId`：平台提供的原始消息 ID；有则优先使用，无则为空。
- `sourceIdType`：说明原始标识的类型，避免不同平台或不同回退策略混用。

## 7. 通用目录树逻辑

通用树构建逻辑位于 [src/core/tree.ts](./src/core/tree.ts)。它把持久化的扁平 `TreeNode[]` 转换成 UI 所需的目录树。

实现时专门处理了两类异常：

- 孤儿节点：`parentId` 指向一个不存在的节点。该节点不会丢失，而是暂时提升为根节点，并在结果中记录异常 ID。
- 循环引用：例如 A 的父节点是 B、B 的父节点又是 A。构树时会检测循环、打断关系并提升相应节点，防止递归渲染卡死。

这些处理虽然第一眼看像边界情况，但浏览器存储、手动编辑和页面适配逐渐增加后，异常数据一定会出现。把保护放在通用树层，可以防止 UI 因单条坏数据失效。

## 8. 侧边栏实现

侧边栏代码分为：

- [src/ui/sidebar.html](./src/ui/sidebar.html)：侧边栏结构。
- [src/ui/sidebar.css](./src/ui/sidebar.css)：固定在右侧的样式、缩进、悬停、激活、文本截断等表现。
- [src/ui/sidebar.ts](./src/ui/sidebar.ts)：使用通用树构建结果递归渲染目录节点，并处理点击后的激活状态。

项目内已经放入演示节点数据，因此插件构建后可以先看到多层目录的样子。演示数据用于验证树的视觉结构和渲染逻辑，不代表已经能从任意 AI 页面实时生成真实层级。

## 9. 豆包适配已完成的工作

豆包相关代码位于 [src/adapters/doubao.ts](./src/adapters/doubao.ts)。目前已完成的是“识别消息并跳转”的基础能力：

- 判断当前 URL 是否为豆包对话页。
- 从 `/chat/<conversationId>` 形式的 URL 中取得会话 ID。
- 查询页面中带消息标识的元素。
- 识别哪些消息元素是用户发送的问题，而不是 AI 回答。
- 从用户消息气泡中提取问题文本。
- 从一条消息向前寻找最近的用户问题，为后续建立上下文关系提供基础。
- 根据目录节点找到对应页面消息，并滚动到可视区域中央。

消息定位采取分层策略：

1. 先寻找插件之前已经挂过的 DOM 锚点。
2. 再根据平台的 `sourceMessageId` 查找。
3. 若没有命中，再用问题文本哈希和文本匹配寻找最合适的用户消息。

豆包对话可能使用虚拟列表，页面不会同时保留全部历史消息 DOM。因此又补上了虚拟列表场景的处理：如果当前已加载的 DOM 中找不到目标消息，就找到对话滚动容器，向上滚动加载较早的消息；每次等待页面更新后重新匹配，直到找到目标或到达顶部/达到尝试次数上限。

这部分解决的是目录“点击后确实能回到消息”的关键难点。普通的 `element.scrollIntoView()` 只在目标元素已经存在时有效，而虚拟列表中历史元素可能根本不在 DOM 里。

## 10. 通用辅助模块

当前 `src/core` 已有以下通用能力：

- `text.ts`：用于标准化问题文本和生成文本哈希，减少空白、换行等页面渲染差异对匹配的影响。
- `dom-locator.ts`：在多个候选 DOM 中根据节点信息和文本内容选出最可能的原消息。
- `anchor.ts`：把插件节点 ID 绑定到消息 DOM，并在后续跳转时优先复用该锚点。
- `catalogue-storage.ts`：目录数据存储相关的基础逻辑。
- `tree.ts`：将扁平节点转换成安全可渲染的目录树。

这些模块不依赖豆包页面选择器，目的是让 ChatGPT 及其他平台未来可以复用相同的节点、树、锚点和匹配策略。

## 11. 插件入口与权限

内容脚本入口为 [entrypoints/content.ts](./entrypoints/content.ts)，当前会在以下页面范围中启动侧边栏：

- `https://www.doubao.com/*`
- `https://chatgpt.com/*`
- `https://chat.openai.com/*`

配置位于 [wxt.config.ts](./wxt.config.ts)。Manifest 已声明 `storage` 权限以及上述站点的访问范围。

这里的 ChatGPT 配置表示项目已为后续适配预留入口，并不表示 ChatGPT 的消息识别、追问关系和跳转逻辑已经完成。

## 12. 测试与构建结果

当前已经为核心逻辑编写并运行单元测试，包含：

- 树构建逻辑：正常嵌套、孤儿节点、循环引用。
- 文本处理。
- DOM 定位。
- DOM 锚点。
- 豆包适配逻辑。

已完成的验证结果：

```bash
npm run compile  # TypeScript 类型检查通过
npm test         # Vitest 单元测试通过
npm run build    # WXT Chrome MV3 构建通过
```

构建产物位于 `.output/chrome-mv3`，该目录已被 `.gitignore` 忽略，不会作为源代码提交。

## 13. 当前项目结构

```text
AIcatalogue/
├─ entrypoints/
│  └─ content.ts
├─ src/
│  ├─ adapters/
│  │  ├─ doubao.ts
│  │  ├─ doubao-catalogue.ts
│  │  ├─ doubao.test.ts
│  │  └─ ...
│  ├─ core/
│  │  ├─ types.ts
│  │  ├─ tree.ts
│  │  ├─ text.ts
│  │  ├─ dom-locator.ts
│  │  ├─ anchor.ts
│  │  ├─ catalogue-storage.ts
│  │  └─ 对应测试文件
│  └─ ui/
│     ├─ sidebar.html
│     ├─ sidebar.css
│     └─ sidebar.ts
├─ wxt.config.ts
├─ package.json
└─ .gitignore
```

## 14. 开发命令

```bash
npm run dev       # 启动 WXT 开发模式
npm run compile   # TypeScript 类型检查
npm test          # 运行 Vitest 测试
npm run build     # 构建扩展
npm run zip       # 打包扩展
```

`.gitignore` 已配置忽略 `node_modules`、`.wxt`、`.output`、`dist`、`build`、`coverage`、日志和环境变量文件，避免把依赖与编译产物提交到版本库。
