import { hashText } from "./text";
import type { TreeNode } from "./types";

export interface MessageElementCandidate {
  element: HTMLElement;
  order: number;
  textHash: string;
}

export interface FindBestMessageMatchOptions {
  node: TreeNode;
  elements: HTMLElement[];
  extractText(element: HTMLElement): string;
}

/** 将一组消息 DOM 转成可比较的候选项，候选顺序按当前 DOM 中的用户问题顺序从 1 开始。 */
export async function collectMessageCandidates({
  elements,
  extractText
}: Omit<FindBestMessageMatchOptions, "node">) {
  const candidates: MessageElementCandidate[] = [];

  for (const [index, element] of elements.entries()) {
    candidates.push({
      element,
      order: index + 1,
      textHash: await hashText(extractText(element))
    });
  }

  return candidates;
}

/** 在当前已加载的消息 DOM 中查找目标节点；如果文本重复，则选择 order 最接近的候选。 */
export async function findBestMessageMatch(options: FindBestMessageMatchOptions) {
  const candidates = await collectMessageCandidates(options);
  return selectBestMessageCandidate(options.node, candidates)?.element ?? null;
}

/** 从已经计算好的候选项里选择最匹配的消息，便于测试和 adapter 复用。 */
export function selectBestMessageCandidate(
  node: Pick<TreeNode, "textHash" | "order">,
  candidates: MessageElementCandidate[]
) {
  const matchingCandidates = candidates.filter(
    (candidate) => candidate.textHash === node.textHash
  );

  if (matchingCandidates.length <= 1) {
    return matchingCandidates[0] ?? null;
  }

  return matchingCandidates.sort(
    (left, right) =>
      Math.abs(left.order - node.order) - Math.abs(right.order - node.order)
  )[0] ?? null;
}
