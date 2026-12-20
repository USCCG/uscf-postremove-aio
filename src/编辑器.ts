import { 计划有内容 } from "./决定";
import { 读取设置 } from "./设置";
import { 写日志, 更新帖子内容, 更新帖子状态, 读取帖子 } from "./存储";
import { 获取帖子JSON, 获取话题JSON, 话题编号, 论坛限流错误 } from "./论坛接口";
import type { 完整帖子JSON, 完整话题JSON, 编辑计划, 编辑预览, 帖子记录 } from "./类型";
import { 等待 } from "./工具";

/** 编辑脚本的第二个参数。record 是本地记录的副本，修改它不会影响数据库。 */
export interface 脚本上下文 {
  record: 帖子记录;
  plan: 编辑计划 | null;
  topic: 完整话题JSON | null;
  is_topic: boolean;
}

/** 返回字符串表示新内容；返回 null 表示保持原样。 */
type 文本转换器<T> = (orig_full_json: T, ctx: 脚本上下文) => string | null | Promise<string | null>;

export interface 编辑脚本组 {
  正文脚本: string;
  标题脚本: string;
}

/** 为 null 时只执行编辑计划：不运行任何脚本，没有计划的字段保持原样。 */
type 转换器组 = { 正文: 文本转换器<完整帖子JSON>; 标题: 文本转换器<完整话题JSON> } | null;

interface 请求结果 {
  ok: boolean;
  status: number;
  message: string;
  waitMs?: number;
  post?: 完整帖子JSON;
}

export class 编辑器 {
  private 控制器: AbortController | null = null;

  constructor(
    private readonly 用户名: string,
    private readonly 更新状态: (消息: string) => void,
  ) {}

  get 运行中(): boolean {
    return this.控制器 !== null;
  }

  /** 脚本组为 null 时只处理带编辑计划的帖子，不运行脚本。 */
  async 开始(脚本组: 编辑脚本组 | null): Promise<void> {
    if (this.控制器) return;
    const 转换器 = 编译转换器组(脚本组);
    const 名称 = 转换器 ? "批量编辑" : "执行编辑计划";
    this.控制器 = new AbortController();
    const 信号 = this.控制器.signal;
    try {
      while (!信号.aborted) {
        const 队列 = await 读取帖子(this.用户名, "待编辑");
        const 待处理 = 转换器 ? 队列 : 队列.filter((帖子) => 计划有内容(帖子.editPlan));
        if (!待处理.length) {
          const 剩余 = 队列.length;
          return void this.更新状态(
            转换器
              ? "编辑队列已处理完。"
              : `编辑计划已全部执行完${剩余 ? `；队列中还有 ${剩余} 条没有计划的帖子，未作修改` : ""}。`,
          );
        }
        const 帖子 = 待处理[0]!;
        this.更新状态(`正在${名称}：${帖子.recordType ?? "帖子"} ${帖子.id}，剩余 ${待处理.length} 条……`);
        try {
          await this.处理帖子(帖子, 转换器, 信号);
          await 等待(读取设置().editDelayMs, 信号);
        } catch (错误) {
          if (信号.aborted || (错误 instanceof DOMException && 错误.name === "AbortError")) throw 错误;
          if (错误 instanceof 论坛限流错误) {
            this.更新状态(`编辑遇到限流，${Math.ceil(错误.waitMs / 1000)} 秒后自动继续……`);
            await 等待(错误.waitMs, 信号);
          } else {
            const 消息 = 错误 instanceof Error ? 错误.message : String(错误);
            await 更新帖子状态(this.用户名, [帖子.id], "编辑失败", 消息);
            await 写日志(this.用户名, `帖子 ${帖子.id} 编辑失败：${消息}`, undefined, "error");
          }
        }
      }
    } catch (错误) {
      if (!信号.aborted) {
        const 消息 = 错误 instanceof Error ? 错误.message : String(错误);
        this.更新状态(`${名称}停止：${消息}`);
        await 写日志(this.用户名, `${名称}异常：${消息}`, undefined, "error");
      }
    } finally {
      this.控制器 = null;
    }
  }

  停止(): void {
    this.控制器?.abort();
    this.更新状态("已停止批量编辑。");
  }

  private async 处理帖子(帖子: 帖子记录, 转换器: 转换器组, 信号: AbortSignal): Promise<void> {
    const 预览 = await 生成编辑预览(帖子, 转换器, 信号);
    const 正文有变化 = 预览.新文 !== 预览.原文;
    const 标题有变化 = 预览.新标题 !== undefined && 预览.新标题 !== 预览.原标题;
    let cooked: string | undefined;

    if (正文有变化) {
      const 结果 = await 提交正文编辑(帖子, 预览, 读取设置().editReason, 信号);
      检查请求结果(结果);
      cooked = typeof 结果.post?.cooked === "string" ? 结果.post.cooked : undefined;
      await 更新帖子内容(this.用户名, 帖子.id, { raw: 预览.新文, cooked, status: "待编辑" });
    }

    if (标题有变化 && 预览.完整话题数据 && 预览.新标题 !== undefined) {
      const 结果 = await 提交标题编辑(帖子, 预览.完整话题数据, 预览.新标题, 信号);
      检查请求结果(结果);
      await 更新帖子内容(this.用户名, 帖子.id, {
        raw: 预览.新文,
        cooked,
        topicTitle: 预览.新标题,
        status: "待编辑",
      });
    }

    await 更新帖子内容(this.用户名, 帖子.id, {
      raw: 预览.新文,
      cooked,
      topicTitle: 预览.新标题,
      status: "已编辑",
      清除计划: true,
    });
    const 变化 = [正文有变化 ? `正文（${预览.正文来源}）` : "", 标题有变化 ? `标题（${预览.标题来源 ?? "脚本"}）` : ""]
      .filter(Boolean)
      .join("和");
    await 写日志(
      this.用户名,
      变化 ? `帖子 ${帖子.id} 的${变化}编辑成功。` : `帖子 ${帖子.id} 的编辑结果与原内容相同，未发送编辑请求。`,
    );
  }
}

/** 脚本组为 null 时按“只执行编辑计划”预览，不运行脚本。 */
export async function 预览编辑(帖子: 帖子记录, 脚本组: 编辑脚本组 | null, 信号?: AbortSignal): Promise<编辑预览> {
  return 生成编辑预览(帖子, 编译转换器组(脚本组), 信号);
}

function 编译转换器组(脚本组: 编辑脚本组 | null): 转换器组 {
  if (!脚本组) return null;
  return {
    正文: 编译编辑脚本<完整帖子JSON>(脚本组.正文脚本, "正文"),
    标题: 编译编辑脚本<完整话题JSON>(脚本组.标题脚本, "标题"),
  };
}

export function 编译编辑脚本<T extends Record<string, unknown>>(脚本文本: string, 用途 = "编辑"): 文本转换器<T> {
  let 候选: unknown;
  try {
    const 函数表达式 = 脚本文本.trim().replace(/;+\s*$/, "");
    // 这是刻意提供的高级接口：用户脚本会在论坛页面的同一 JavaScript 环境中运行。
    候选 = new Function(`"use strict"; return (${函数表达式});`)();
  } catch (错误) {
    throw new Error(`${用途}脚本语法错误：${错误 instanceof Error ? 错误.message : String(错误)}`, { cause: 错误 });
  }
  if (typeof 候选 !== "function") throw new Error(`${用途}脚本必须是一个接收完整 JSON、返回字符串或 null 的函数。`);
  return 候选 as 文本转换器<T>;
}

async function 生成编辑预览(帖子: 帖子记录, 转换器: 转换器组, 信号?: AbortSignal): Promise<编辑预览> {
  const 完整数据 = await 获取帖子JSON(帖子.id, 信号);
  const 原文 = typeof 完整数据.raw === "string" ? 完整数据.raw : "";
  const 计划 = 计划有内容(帖子.editPlan) ? 帖子.editPlan : undefined;
  const 是话题 = 帖子.recordType === "话题" || Number(完整数据.post_number) === 1;
  let 完整话题数据: 完整话题JSON | undefined;
  // 只执行计划且没有标题计划时，不需要读取话题。
  if (是话题 && (转换器 || 计划?.title !== undefined)) {
    const topicId = 话题编号(完整数据, 帖子.topicId);
    if (!topicId) throw new Error(`话题首帖 ${帖子.id} 缺少 topic_id。`);
    完整话题数据 = await 获取话题JSON(topicId, 信号);
  }
  const 上下文 = (): 脚本上下文 => ({
    record: structuredClone(帖子),
    plan: 计划 ? structuredClone(计划) : null,
    topic: 完整话题数据 ? structuredClone(完整话题数据) : null,
    is_topic: 是话题,
  });

  let 新文: string;
  let 正文来源: 编辑预览["正文来源"];
  if (计划?.raw !== undefined) {
    // 计划是基于某个版本的正文写的；论坛上的正文变了就不能直接覆盖。
    if (计划.baseRaw !== undefined && 计划.baseRaw !== 原文)
      throw new Error("论坛上的正文在生成编辑计划后已被修改；为避免覆盖，已拒绝执行。请重新生成或手动更新计划。");
    新文 = 计划.raw;
    正文来源 = "计划";
  } else if (转换器) {
    新文 = await 运行转换器(转换器.正文, 完整数据, 上下文(), "正文", 原文);
    正文来源 = "脚本";
  } else {
    新文 = 原文;
    正文来源 = "原文";
  }
  if (!是话题 || !完整话题数据) return { 帖子, 完整数据, 原文, 新文, 正文来源 };

  const 原标题 = String(完整话题数据.title ?? 帖子.topicTitle ?? "");
  let 新标题: string;
  let 标题来源: 编辑预览["正文来源"];
  if (计划?.title !== undefined) {
    if (计划.baseTitle !== undefined && 计划.baseTitle !== 原标题)
      throw new Error("论坛上的话题标题在生成编辑计划后已被修改；为避免覆盖，已拒绝执行。");
    新标题 = 计划.title;
    标题来源 = "计划";
  } else if (转换器) {
    新标题 = await 运行转换器(转换器.标题, 完整话题数据, 上下文(), "标题", 原标题);
    标题来源 = "脚本";
  } else {
    新标题 = 原标题;
    标题来源 = "原文";
  }
  return { 帖子, 完整数据, 原文, 新文, 正文来源, 完整话题数据, 原标题, 新标题, 标题来源 };
}

async function 运行转换器<T>(
  转换器: 文本转换器<T>,
  数据: T,
  上下文: 脚本上下文,
  用途: string,
  原值: string,
): Promise<string> {
  // 脚本可能修改传入对象；传副本可保证“原文”和后续提交字段不受影响。
  const 结果 = await 转换器(structuredClone(数据), 上下文);
  if (结果 === null) return 原值;
  if (结果 === undefined) throw new Error(`${用途}脚本没有返回值；需要保持原样时请返回 null 或原文。`);
  if (typeof 结果 !== "string") throw new Error(`${用途}脚本必须返回字符串或 null，当前返回 ${typeof 结果}。`);
  if (!结果.trim()) throw new Error(`${用途}脚本返回了空字符串；为避免误清空内容，已拒绝执行。`);
  return 结果;
}

async function 提交正文编辑(帖子: 帖子记录, 预览: 编辑预览, 编辑原因: string, 信号: AbortSignal): Promise<请求结果> {
  const topicId = 话题编号(预览.完整数据, 帖子.topicId);
  if (!topicId) throw new Error(`帖子 ${帖子.id} 缺少 topic_id。`);
  const body = new URLSearchParams();
  body.set("post[edit_reason]", 编辑原因.trim());
  body.set("post[raw]", 预览.新文);
  body.set("post[topic_id]", String(topicId));
  // 依照实测 HAR：该字段为空字符串；不要再发送旧版本使用的 original=0。
  body.set("post[original_text]", "");
  body.set("post[locale]", "");
  if (Number(预览.完整数据.post_number) !== 1) {
    body.set("post[reply_to_post_number]", String(预览.完整数据.reply_to_post_number ?? ""));
  }
  return 发送请求(`/posts/${帖子.id}`, { method: "PUT", body }, 信号);
}

async function 提交标题编辑(帖子: 帖子记录, 话题: 完整话题JSON, 新标题: string, 信号: AbortSignal): Promise<请求结果> {
  const topicId = Number(话题.id || 帖子.topicId);
  if (!Number.isSafeInteger(topicId) || topicId <= 0) throw new Error(`话题首帖 ${帖子.id} 缺少 topic_id。`);
  const 原标题 = String(话题.title ?? 帖子.topicTitle ?? "");
  const 标签 = 规范化标签(话题.tags ?? 帖子.tags ?? []);
  const categoryId = Number(话题.category_id || 帖子.categoryId);
  const payload: Record<string, unknown> = {
    title: 新标题,
    tags: 标签,
    original_title: 原标题,
    original_tags: 标签,
    locale: "",
  };
  if (Number.isSafeInteger(categoryId) && categoryId >= 0) payload.category_id = categoryId;
  const slug = String(话题.slug || 帖子.topicSlug || "topic");
  return 发送请求(
    `/t/${encodeURIComponent(slug)}/${topicId}`,
    { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    信号,
  );
}

function 规范化标签(值: unknown): string[] {
  if (!Array.isArray(值)) return [];
  return 值
    .map((项) =>
      typeof 项 === "string" ? 项 : typeof 项 === "object" && 项 ? String((项 as { name?: unknown }).name ?? "") : "",
    )
    .filter(Boolean);
}

async function 发送请求(路径: string, 初始化: RequestInit, 信号: AbortSignal): Promise<请求结果> {
  const csrf = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content;
  if (!csrf) return { ok: false, status: 0, message: "未找到 CSRF token，请刷新页面并确认已登录。" };
  const 响应 = await fetch(路径, {
    ...初始化,
    credentials: "include",
    signal: 信号,
    headers: {
      Accept: "application/json",
      "X-CSRF-Token": csrf,
      "X-Requested-With": "XMLHttpRequest",
      ...初始化.headers,
    },
  });
  return 解析请求结果(响应);
}

async function 解析请求结果(响应: Response): Promise<请求结果> {
  const 文本 = await 响应.text();
  let 数据: { errors?: string[]; extras?: { wait_seconds?: number }; post?: 完整帖子JSON } = {};
  try {
    数据 = 文本 ? JSON.parse(文本) : {};
  } catch {
    /* 非 JSON 响应保留文本摘要即可。 */
  }
  const 等待秒数 = Number(数据.extras?.wait_seconds || 响应.headers.get("retry-after") || 0);
  return {
    ok: 响应.ok,
    status: 响应.status,
    message: 数据.errors?.join(" | ") || (响应.ok ? "成功" : 文本.slice(0, 200) || `HTTP ${响应.status}`),
    waitMs: 等待秒数 ? Math.max(5_000, 等待秒数 * 1000) : undefined,
    post: 数据.post,
  };
}

function 检查请求结果(结果: 请求结果): void {
  if (结果.status === 429) throw new 论坛限流错误(结果.waitMs ?? 300_000);
  if (!结果.ok) throw new Error(结果.message);
}
