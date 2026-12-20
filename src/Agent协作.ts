import { 应用决定, 统计动作, 计划有内容, type 应用结果 } from "./决定";
import { 保存完整内容, 写日志, 读取帖子 } from "./存储";
import { 获取帖子JSON, 论坛未找到错误, 论坛限流重试 } from "./论坛接口";
import { 决定格式, 导出格式, 导出格式版本, 构造Agent提示词 } from "./提示词";
import type { 决定动作, 导出范围, 帖子决定, 帖子记录, 帖子状态, 设置 } from "./类型";
import { 等待 } from "./工具";
import { 排序帖子 } from "./远程审核";

const 全部状态: 帖子状态[] = ["待定", "待编辑", "待删除", "保留", "已编辑", "已删除", "编辑失败", "失败"];

export function 范围状态(范围: 导出范围): 帖子状态[] {
  return 范围 === "待定" ? ["待定"] : 范围 === "待编辑" ? ["待编辑"] : ["待定", "待编辑"];
}

/** 不允许覆盖时，只有导出时可能出现的两种状态会被导入修改。 */
export function 导入允许状态(允许覆盖: boolean): 帖子状态[] {
  return 允许覆盖 ? 全部状态.filter((状态) => 状态 !== "已删除") : ["待定", "待编辑"];
}

/** 导出的元数据（不含帖子内容），可以持久化，用于刷新页面后重新生成提示词和核对 export_id。 */
export interface 导出信息 {
  exportId: string;
  帖子文件名: string;
  决定文件名: string;
  提示词文件名: string;
  数量: number;
  待定数量: number;
  待编辑数量: number;
  不完整: number;
  跳过: number;
  时间: number;
}

export interface 导出结果 extends 导出信息 {
  内容: string;
}

/** 提示词随当前的审核标准和编辑要求实时生成，修改标准后无需重新导出。 */
export function 生成导出提示词(信息: 导出信息, 设置: Pick<设置, "reviewCriteria" | "editInstruction">): string {
  return 构造Agent提示词({
    帖子文件名: 信息.帖子文件名,
    决定文件名: 信息.决定文件名,
    exportId: 信息.exportId,
    数量: 信息.数量,
    待定数量: 信息.待定数量,
    待编辑数量: 信息.待编辑数量,
    不完整数量: 信息.不完整,
    审核标准: 设置.reviewCriteria,
    编辑要求: 设置.editInstruction,
  });
}

export interface 导出选项 {
  用户名: string;
  设置: 设置;
  信号: AbortSignal;
  进度?: (消息: string) => void;
}

export async function 导出待决帖子(选项: 导出选项): Promise<导出结果> {
  const { 用户名, 设置, 信号 } = 选项;
  const 状态列表 = 范围状态(设置.exportScope);
  let 候选 = 排序帖子(
    (await 读取帖子(用户名)).filter((帖子) => 状态列表.includes(帖子.status)),
    设置.reviewOrder,
  );
  if (设置.exportLimit > 0) 候选 = 候选.slice(0, 设置.exportLimit);
  if (!候选.length) throw new Error(`${设置.exportScope}范围内没有帖子。`);

  let 跳过 = 0;
  if (设置.exportFetchFull) {
    const 需要获取 = 候选.filter((帖子) => !帖子.fullFetchedAt);
    const 不存在 = new Set<number>();
    for (const [索引, 帖子] of 需要获取.entries()) {
      信号.throwIfAborted();
      选项.进度?.(`正在补全完整正文 ${索引 + 1}/${需要获取.length}（帖子 ${帖子.id}）……`);
      try {
        const 数据 = await 论坛限流重试(() => 获取帖子JSON(帖子.id, 信号), 信号, 选项.进度);
        await 保存完整内容(用户名, 帖子.id, 数据);
      } catch (错误) {
        if (!(错误 instanceof 论坛未找到错误)) throw 错误;
        不存在.add(帖子.id);
        await 写日志(用户名, `导出时帖子 ${帖子.id} 返回 404，已跳过。`);
      }
      if (索引 < 需要获取.length - 1 && 设置.fetchDelayMs) await 等待(设置.fetchDelayMs, 信号);
    }
    跳过 = 不存在.size;
    if (需要获取.length) {
      const 最新 = new Map((await 读取帖子(用户名)).map((帖子) => [帖子.id, 帖子]));
      候选 = 候选.filter((帖子) => !不存在.has(帖子.id)).map((帖子) => 最新.get(帖子.id) ?? 帖子);
    }
  }
  if (!候选.length) throw new Error("所选帖子都已无法从论坛读取。");

  const 时间 = Date.now();
  const exportId = crypto.randomUUID();
  const 前缀 = `shantie-${格式化时间戳(new Date(时间))}`;
  const 帖子文件名 = `${前缀}-posts.json`;
  const 决定文件名 = `${前缀}-decisions.json`;
  const 帖子列表 = 候选.map(转为导出项);
  const 不完整 = 帖子列表.filter((项) => !项.raw_complete).length;
  const 内容 = JSON.stringify(
    {
      format: 导出格式,
      version: 导出格式版本,
      export_id: exportId,
      exported_at: new Date(时间).toISOString(),
      forum: location.origin,
      decision_file: 决定文件名,
      count: 帖子列表.length,
      posts: 帖子列表,
    },
    null,
    2,
  );
  await 写日志(
    用户名,
    `已导出 ${帖子列表.length} 条帖子供 coding agent 处理（${帖子文件名}）${不完整 ? `，其中 ${不完整} 条只有摘要` : ""}${跳过 ? `，跳过 404 ${跳过} 条` : ""}。`,
  );
  return {
    exportId,
    帖子文件名,
    决定文件名,
    提示词文件名: `${前缀}-prompt.md`,
    内容,
    数量: 帖子列表.length,
    待定数量: 帖子列表.filter((项) => 项.queue === "pending").length,
    待编辑数量: 帖子列表.filter((项) => 项.queue === "edit").length,
    不完整,
    跳过,
    时间,
  };
}

function 转为导出项(帖子: 帖子记录) {
  const 是话题 = 帖子.recordType === "话题" || 帖子.postNumber === 1;
  return {
    id: String(帖子.id),
    type: 是话题 ? "topic" : "post",
    queue: 帖子.status === "待编辑" ? "edit" : "pending",
    url: new URL(帖子.postUrl || `/posts/${帖子.id}`, location.origin).href,
    created_at: 帖子.createdAt || null,
    topic_id: 帖子.topicId ?? null,
    topic_title: 帖子.topicTitle || null,
    category_id: 帖子.categoryId ?? null,
    tags: 帖子.tags ?? [],
    post_number: 帖子.postNumber ?? null,
    reply_to_post_number: 帖子.replyToPostNumber ?? null,
    raw: 帖子.raw,
    raw_complete: Boolean(帖子.fullFetchedAt),
    existing_plan: 计划有内容(帖子.editPlan)
      ? { new_raw: 帖子.editPlan.raw ?? null, new_title: 帖子.editPlan.title ?? null }
      : null,
  };
}

function 格式化时间戳(时间: Date): string {
  const 补零 = (值: number): string => String(值).padStart(2, "0");
  return `${时间.getFullYear()}${补零(时间.getMonth() + 1)}${补零(时间.getDate())}-${补零(时间.getHours())}${补零(时间.getMinutes())}${补零(时间.getSeconds())}`;
}

export interface 导入预览 {
  exportId?: string;
  总数: number;
  有效: 帖子决定[];
  统计: Record<决定动作, number>;
  计划数: number;
  /** 文件本身没有问题，但当前状态不允许修改的条目。 */
  跳过: string[];
  错误: string[];
  警告: string[];
}

export async function 解析决定文件(
  用户名: string,
  文本: string,
  选项: { 允许覆盖: boolean; 期望ExportId?: string },
): Promise<导入预览> {
  const 警告: string[] = [];
  const 错误: string[] = [];
  const 跳过: string[] = [];
  const { 列表, exportId } = 读取决定列表(文本, 警告);
  if (选项.期望ExportId && exportId && exportId !== 选项.期望ExportId)
    警告.push(`文件的 export_id（${exportId}）与本页最近一次导出（${选项.期望ExportId}）不同，请确认没有拿错文件。`);
  if (!exportId) 警告.push("文件没有 export_id，无法确认它对应哪一次导出。");

  const 记录表 = new Map((await 读取帖子(用户名)).map((帖子) => [帖子.id, 帖子]));
  const 允许状态 = 导入允许状态(选项.允许覆盖);
  const 已见 = new Set<number>();
  let 摘要改写数 = 0;
  const 有效: 帖子决定[] = [];

  for (const [索引, 项] of 列表.entries()) {
    const 位置 = `第 ${索引 + 1} 条`;
    if (!项 || typeof 项 !== "object" || Array.isArray(项)) {
      错误.push(`${位置}：不是 JSON 对象。`);
      continue;
    }
    const 对象 = 项 as Record<string, unknown>;
    const id = typeof 对象.id === "string" ? Number(对象.id.trim()) : typeof 对象.id === "number" ? 对象.id : NaN;
    if (!Number.isSafeInteger(id) || id <= 0) {
      错误.push(`${位置}：id 无效（${String(对象.id)}）。`);
      continue;
    }
    const 标记 = `${位置}（#${id}）`;
    if (typeof 对象.id === "number") 警告.push(`${标记}：id 应为字符串，已按数字 ${id} 处理。`);
    if (已见.has(id)) {
      错误.push(`${标记}：id 重复。`);
      continue;
    }
    已见.add(id);
    const action = 对象.action;
    if (action !== "delete" && action !== "edit" && action !== "keep" && action !== "ignore") {
      错误.push(`${标记}：action 无效（${String(action)}）。`);
      continue;
    }
    const 帖子 = 记录表.get(id);
    if (!帖子) {
      错误.push(`${标记}：本地数据库中没有这条帖子。`);
      continue;
    }
    if (!允许状态.includes(帖子.status)) {
      跳过.push(`${标记}：当前状态为${帖子.status}，未勾选“允许覆盖”时不会修改。`);
      continue;
    }
    const 新文 = 对象.new_raw;
    const 新标题 = 对象.new_title;
    if (新文 !== undefined && 新文 !== null && typeof 新文 !== "string") {
      错误.push(`${标记}：new_raw 必须是字符串或 null。`);
      continue;
    }
    if (新标题 !== undefined && 新标题 !== null && typeof 新标题 !== "string") {
      错误.push(`${标记}：new_title 必须是字符串或 null。`);
      continue;
    }
    const 决定: 帖子决定 = { id, action };
    if (typeof 对象.reason === "string" && 对象.reason.trim()) 决定.reason = 对象.reason.trim().slice(0, 500);

    if (action !== "edit") {
      if (typeof 新文 === "string" || typeof 新标题 === "string")
        警告.push(`${标记}：action 为 ${action}，已忽略其中的 new_raw / new_title。`);
      有效.push(决定);
      continue;
    }
    if (typeof 新文 === "string") {
      if (!新文.trim()) {
        错误.push(`${标记}：new_raw 不能是空字符串；不需要修改请写 null。`);
        continue;
      }
      if (新文 !== 帖子.raw) {
        决定.newRaw = 新文;
        if (!帖子.fullFetchedAt) 摘要改写数 += 1;
      }
    }
    if (typeof 新标题 === "string") {
      const 是话题 = 帖子.recordType === "话题" || 帖子.postNumber === 1;
      if (!新标题.trim()) {
        错误.push(`${标记}：new_title 不能是空字符串；不需要修改请写 null。`);
        continue;
      }
      if (!是话题) {
        错误.push(`${标记}：这是回帖，不能修改话题标题。`);
        continue;
      }
      if (新标题.trim() !== 帖子.topicTitle) 决定.newTitle = 新标题.trim();
    }
    有效.push(决定);
  }

  const 无内容编辑 = 有效.filter(
    (决定) => 决定.action === "edit" && 决定.newRaw === undefined && 决定.newTitle === undefined,
  ).length;
  if (无内容编辑) 警告.push(`${无内容编辑} 条 edit 没有附带新内容，导入后只移入编辑队列，执行时由编辑脚本处理。`);
  if (摘要改写数)
    警告.push(`${摘要改写数} 条 new_raw 对应的帖子本地只有摘要，执行编辑时会整体替换论坛正文，可先用预览核对差异。`);

  return {
    exportId,
    总数: 列表.length,
    有效,
    统计: 统计动作(有效),
    计划数: 有效.filter((决定) => 决定.newRaw !== undefined || 决定.newTitle !== undefined).length,
    跳过,
    错误,
    警告,
  };
}

function 读取决定列表(文本: string, 警告: string[]): { 列表: unknown[]; exportId?: string } {
  const 内容 = 文本.replace(/^\uFEFF/, "").trim();
  if (!内容) throw new Error("内容为空。");
  let 数据: unknown;
  try {
    数据 = JSON.parse(内容);
  } catch (错误) {
    // 兼容 JSON Lines：每行一个决定对象。
    try {
      数据 = 内容
        .split(/\r?\n/)
        .map((行) => 行.trim())
        .filter(Boolean)
        .map((行) => JSON.parse(行) as unknown);
      警告.push("文件按 JSON Lines 解析。");
    } catch {
      throw new Error(`不是有效的 JSON：${错误 instanceof Error ? 错误.message : String(错误)}`, { cause: 错误 });
    }
  }
  if (Array.isArray(数据)) {
    警告.push("文件是裸数组，缺少 format / export_id 等元数据。");
    return { 列表: 数据 };
  }
  if (!数据 || typeof 数据 !== "object") throw new Error("顶层必须是 JSON 对象或数组。");
  const 对象 = 数据 as { format?: unknown; version?: unknown; export_id?: unknown; decisions?: unknown };
  if (对象.format === 导出格式) throw new Error("这是导出的帖子文件，不是 agent 写出的决定文件。");
  if (对象.format !== undefined && 对象.format !== 决定格式)
    警告.push(`format 为 ${String(对象.format)}，期望 ${决定格式}。`);
  if (对象.version !== undefined && 对象.version !== 导出格式版本)
    警告.push(`version 为 ${String(对象.version)}，当前支持 ${导出格式版本}。`);
  if (!Array.isArray(对象.decisions)) throw new Error("缺少 decisions 数组。");
  return {
    列表: 对象.decisions,
    exportId: typeof 对象.export_id === "string" && 对象.export_id ? 对象.export_id : undefined,
  };
}

export async function 应用导入(用户名: string, 预览: 导入预览, 允许覆盖: boolean): Promise<应用结果> {
  const 结果 = await 应用决定(用户名, 预览.有效, { 来源: "Agent", 允许状态: 导入允许状态(允许覆盖) });
  const 统计 = 预览.统计;
  await 写日志(
    用户名,
    `已导入 coding agent 决定 ${结果.已应用} 条：删除 ${统计.delete} · 编辑 ${统计.edit}（含计划 ${预览.计划数}）· 保留 ${统计.keep} · 忽略 ${统计.ignore}${结果.跳过.length ? `；跳过 ${结果.跳过.length} 条` : ""}。`,
    结果.跳过.length ? { 跳过: 结果.跳过 } : undefined,
  );
  return 结果;
}
