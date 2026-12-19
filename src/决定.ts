import { 修改帖子 } from "./存储";
import type { 决定动作, 决定来源, 帖子决定, 帖子记录, 帖子状态, 编辑计划 } from "./类型";

export const 动作状态: Record<Exclude<决定动作, "ignore">, 帖子状态> = {
  delete: "待删除",
  edit: "待编辑",
  keep: "保留",
};

export interface 应用选项 {
  来源: 决定来源;
  /** 只修改仍处于这些状态的帖子，避免覆盖用户在此期间作出的人工决定。为空表示不限制。 */
  允许状态?: 帖子状态[];
}

export interface 应用结果 {
  已应用: number;
  跳过: Array<{ id: number; 原因: string }>;
}

export async function 应用决定(用户名: string, 决定列表: 帖子决定[], 选项: 应用选项): Promise<应用结果> {
  const 按编号 = new Map(决定列表.map((决定) => [决定.id, 决定]));
  const 跳过: 应用结果["跳过"] = [];
  const 已处理 = new Set<number>();
  const 已应用 = await 修改帖子(用户名, [...按编号.keys()], (记录) => {
    已处理.add(记录.id);
    const 决定 = 按编号.get(记录.id)!;
    if (选项.允许状态?.length && !选项.允许状态.includes(记录.status)) {
      跳过.push({ id: 记录.id, 原因: `当前状态为${记录.status}，未覆盖` });
      return null;
    }
    return 应用单条(记录, 决定, 选项.来源);
  });
  for (const id of 按编号.keys()) if (!已处理.has(id)) 跳过.push({ id, 原因: "本地没有这条帖子" });
  return { 已应用, 跳过 };
}

function 应用单条(记录: 帖子记录, 决定: 帖子决定, 来源: 决定来源): 帖子记录 {
  const 结果: 帖子记录 = { ...记录 };
  const 理由 = 决定.reason?.trim();
  if (理由) {
    结果.note = 理由;
    结果.noteSource = 来源;
  }
  if (决定.action === "ignore") return 结果;
  结果.status = 动作状态[决定.action];
  结果.lastError = "";
  if (决定.action !== "edit") {
    // 已决定删除或保留时，旧计划已无意义；保留它反而可能在之后被误用。
    结果.editPlan = undefined;
    return 结果;
  }
  const 计划 = 构造计划(记录, 决定, 来源);
  if (计划) 结果.editPlan = 计划;
  return 结果;
}

function 构造计划(记录: 帖子记录, 决定: 帖子决定, 来源: 决定来源): 编辑计划 | undefined {
  if (决定.newRaw === undefined && 决定.newTitle === undefined) return undefined;
  return {
    raw: 决定.newRaw,
    title: 决定.newTitle,
    baseRaw: 决定.newRaw === undefined ? undefined : (决定.baseRaw ?? (记录.fullFetchedAt ? 记录.raw : undefined)),
    baseTitle: 决定.newTitle === undefined ? undefined : (决定.baseTitle ?? (记录.topicTitle || undefined)),
    source: 来源,
    createdAt: Date.now(),
  };
}

export function 计划有内容(计划: 编辑计划 | undefined): 计划 is 编辑计划 {
  return Boolean(计划 && (计划.raw !== undefined || 计划.title !== undefined));
}

export function 统计动作(决定列表: 帖子决定[]): Record<决定动作, number> {
  const 统计: Record<决定动作, number> = { delete: 0, edit: 0, keep: 0, ignore: 0 };
  for (const 决定 of 决定列表) 统计[决定.action] += 1;
  return 统计;
}
