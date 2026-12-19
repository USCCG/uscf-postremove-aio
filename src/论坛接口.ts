import type { 完整帖子JSON, 完整话题JSON } from "./类型";
import { 等待 } from "./工具";
import { 文本摘要 } from "./网络";

export class 论坛限流错误 extends Error {
  constructor(readonly waitMs: number) {
    super(`论坛请求限流，需要等待 ${Math.ceil(waitMs / 1000)} 秒。`);
  }
}

export class 论坛未找到错误 extends Error {}

export async function 获取论坛JSON<T extends Record<string, unknown>>(
  路径: string,
  信号: AbortSignal | undefined,
  名称: string,
): Promise<T> {
  const 响应 = await fetch(路径, {
    credentials: "same-origin",
    headers: { Accept: "application/json" },
    signal: 信号,
  });
  if (响应.ok) return (await 响应.json()) as T;
  const 文本 = await 响应.text();
  if (响应.status === 429) throw new 论坛限流错误(解析论坛等待(文本, 响应.headers));
  if (响应.status === 404) throw new 论坛未找到错误(`${名称}不存在或无权访问（HTTP 404）。`);
  throw new Error(`获取${名称}失败：HTTP ${响应.status} ${文本摘要(文本)}`);
}

export function 获取帖子JSON(id: number, 信号?: AbortSignal): Promise<完整帖子JSON> {
  return 获取论坛JSON<完整帖子JSON>(`/posts/${id}`, 信号, `帖子 ${id}`);
}

export function 获取话题JSON(topicId: number, 信号?: AbortSignal): Promise<完整话题JSON> {
  return 获取论坛JSON<完整话题JSON>(`/t/${topicId}.json`, 信号, `话题 ${topicId}`);
}

/** 论坛读接口遇到 429 时按服务端要求等待后重试；其他错误原样抛出。 */
export async function 论坛限流重试<T>(
  任务: () => Promise<T>,
  信号: AbortSignal,
  提示?: (消息: string) => void,
  最多重试 = 6,
): Promise<T> {
  for (let 次数 = 0; ; 次数 += 1) {
    try {
      return await 任务();
    } catch (错误) {
      if (!(错误 instanceof 论坛限流错误) || 次数 >= 最多重试) throw 错误;
      提示?.(`论坛限流，${Math.ceil(错误.waitMs / 1000)} 秒后自动重试……`);
      await 等待(错误.waitMs, 信号);
    }
  }
}

function 解析论坛等待(文本: string, 头: Headers): number {
  let 秒 = 0;
  try {
    秒 = Number((JSON.parse(文本) as { extras?: { wait_seconds?: number } }).extras?.wait_seconds || 0);
  } catch {
    /* 非 JSON 响应使用 Retry-After。 */
  }
  秒 ||= Number(头.get("retry-after") || 0);
  return 秒 ? Math.max(5_000, 秒 * 1000) : 300_000;
}

export function 话题编号(帖子JSON: 完整帖子JSON | null | undefined, 备用?: number): number | undefined {
  const 编号 = Number(帖子JSON?.topic_id || 备用);
  return Number.isSafeInteger(编号) && 编号 > 0 ? 编号 : undefined;
}
