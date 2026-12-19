import { 应用决定, 计划有内容 } from "./决定";
import { LLM配置错误, LLM限流错误, 解析OpenAI目标, 调用OpenAI, 验证OpenAI设置 } from "./OpenAI接口";
import { 保存完整内容, 写日志, 读取帖子 } from "./存储";
import { 获取帖子JSON, 获取话题JSON, 话题编号, 论坛未找到错误, 论坛限流错误, 论坛限流重试 } from "./论坛接口";
import {
  审核Schema,
  编辑Schema,
  构造审核用户消息,
  构造审核系统提示词,
  构造编辑用户消息,
  构造编辑系统提示词,
  type LLM帖子输入,
} from "./提示词";
import type { 决定动作, 审核顺序, 完整帖子JSON, 帖子决定, 帖子记录, 设置, 远程审核失败策略 } from "./类型";
import { 等待, 提取错误 } from "./工具";
import { 文本摘要, 跨域请求, 解析重试等待 } from "./网络";

export { 自定义协议提示词 as 远程审核提示词 } from "./提示词";

export type 远程任务 = "审核" | "编辑计划";

interface 自定义请求 {
  id: string;
  type: "topic" | "post";
  post_detail: Record<string, unknown> | null;
  topic_defail: Record<string, unknown>;
}

/** 解析模型输出时需要的原帖信息。 */
interface 输出上下文 {
  type: "topic" | "post";
  raw: string;
  title: string;
  truncated: boolean;
}

interface 单帖结果 {
  决定: 帖子决定;
  原始输出: string;
  token: number;
}

const 动作名称: Record<决定动作, string> = { delete: "删除", edit: "编辑", keep: "保留", ignore: "忽略" };

class 任务进度 {
  完成 = 0;
  失败 = 0;
  token = 0;
  计划 = 0;
  动作: Record<决定动作, number> = { delete: 0, edit: 0, keep: 0, ignore: 0 };

  constructor(
    readonly 总数: number,
    readonly 任务: 远程任务,
  ) {}

  摘要(): string {
    const 部分 =
      this.任务 === "审核"
        ? (Object.keys(this.动作) as 决定动作[]).map((动作) => `${动作名称[动作]} ${this.动作[动作]}`)
        : [`生成计划 ${this.计划}`, `无需修改 ${this.完成 - this.计划 - this.失败}`];
    if (this.任务 === "审核" && this.计划) 部分.push(`附带编辑计划 ${this.计划}`);
    if (this.失败) 部分.push(`失败跳过 ${this.失败}`);
    if (this.token) 部分.push(`token ${this.token.toLocaleString()}`);
    return 部分.join(" · ");
  }
}

export class 远程审核器 {
  private 控制器: AbortController | null = null;
  private 当前任务: 远程任务 | null = null;

  constructor(
    private readonly 用户名: string,
    private readonly 更新状态: (消息: string) => void,
  ) {}

  get 运行中(): boolean {
    return this.控制器 !== null;
  }

  get 任务(): 远程任务 | null {
    return this.当前任务;
  }

  async 开始(设置: 设置, 任务: 远程任务 = "审核"): Promise<void> {
    if (this.控制器) return;
    this.控制器 = new AbortController();
    this.当前任务 = 任务;
    const 信号 = this.控制器.signal;
    const 名称 = 任务名称(任务);
    try {
      验证远程设置(设置, 任务);
      const 队列 = await 读取任务队列(this.用户名, 设置, 任务);
      if (!队列.length)
        return void this.更新状态(任务 === "审核" ? "远程审核队列为空。" : "编辑队列中没有需要生成计划的帖子。");
      const 并发 = Math.min(设置.remoteConcurrency, 队列.length);
      const 进度 = new 任务进度(队列.length, 任务);
      this.更新状态(`${名称}开始：共 ${队列.length} 条，并发 ${并发}。`);
      await 并发执行(队列, 并发, 信号, async (帖子, 子信号) => {
        await this.按失败策略处理(帖子, 设置, 任务, 子信号, 进度);
        进度.完成 += 1;
        this.更新状态(`${名称} ${进度.完成}/${进度.总数}（并发 ${并发}）：${进度.摘要()}`);
        if (设置.remoteDelayMs && 进度.完成 < 进度.总数) await 等待(设置.remoteDelayMs, 子信号);
      });
      const 消息 = `${名称}完成，共 ${进度.总数} 条：${进度.摘要()}。`;
      this.更新状态(消息);
      await 写日志(this.用户名, 消息);
    } catch (错误) {
      if (!信号.aborted) {
        const 消息 = 提取错误(错误);
        this.更新状态(`${名称}停止：${消息}`);
        await 写日志(this.用户名, `${名称}停止：${消息}`, undefined, "error");
      }
    } finally {
      this.控制器 = null;
      this.当前任务 = null;
    }
  }

  停止(): void {
    if (!this.控制器) return;
    const 名称 = 任务名称(this.当前任务 ?? "审核");
    this.控制器.abort();
    this.更新状态(`已停止${名称}。`);
  }

  /** 用待定队列的第一条做一次完整请求，返回可读的结果；只缓存完整正文，不改变任何队列。 */
  async 测试(设置: 设置): Promise<string> {
    if (this.控制器) throw new Error("已有远程任务在运行。");
    this.控制器 = new AbortController();
    this.当前任务 = "审核";
    const 信号 = this.控制器.signal;
    try {
      验证远程设置(设置, "审核");
      const 帖子 = 排序帖子(await 读取帖子(this.用户名, "待定"), 设置.remoteOrder)[0];
      if (!帖子) throw new Error("待定队列为空，无法测试。");
      this.更新状态(`正在用帖子 ${帖子.id} 测试远程审核……`);
      const 开始时间 = performance.now();
      const 结果 =
        设置.remoteMode === "OpenAI" ? await this.LLM审核(帖子, 设置, 信号) : await this.自定义审核(帖子, 设置, 信号);
      const 耗时 = ((performance.now() - 开始时间) / 1000).toFixed(1);
      const 地址 = 设置.remoteMode === "OpenAI" ? 解析OpenAI目标(设置).url : 设置.remoteEndpoint;
      const 决定 = 结果.决定;
      this.更新状态(`测试完成：帖子 ${帖子.id} 的结果为 ${决定.action}，未改变队列。`);
      return [
        `帖子：#${帖子.id} ${帖子.topicTitle}`,
        `请求：${地址}${设置.remoteMode === "OpenAI" ? `（模型 ${设置.openaiModel}）` : ""}，耗时 ${耗时} 秒${结果.token ? `，token ${结果.token}` : ""}`,
        `结果：${决定.action}${决定.reason ? ` — ${决定.reason}` : ""}`,
        决定.newRaw !== undefined ? `new_raw：${决定.newRaw.length} 字符` : "new_raw：无",
        决定.newTitle !== undefined ? `new_title：${决定.newTitle}` : "new_title：无",
        "",
        "—— 原始输出 ——",
        结果.原始输出,
      ].join("\n");
    } finally {
      this.控制器 = null;
      this.当前任务 = null;
    }
  }

  private async 按失败策略处理(
    帖子: 帖子记录,
    设置: 设置,
    任务: 远程任务,
    信号: AbortSignal,
    进度: 任务进度,
  ): Promise<void> {
    const 允许重试 = 设置.remoteFailurePolicy === "重试后停止" || 设置.remoteFailurePolicy === "重试后跳过";
    const 最大尝试次数 = 1 + (允许重试 ? 设置.remoteRetryCount : 0);
    let 尝试次数 = 1;
    let 限流次数 = 0;
    for (;;) {
      try {
        await this.处理帖子(帖子, 设置, 任务, 信号, 进度);
        return;
      } catch (错误) {
        if (信号.aborted) throw 错误;
        // 限流不计入失败次数：按服务端要求等待，没有要求时指数退避。
        if ((错误 instanceof LLM限流错误 || 错误 instanceof 论坛限流错误) && 限流次数 < 8) {
          限流次数 += 1;
          const 毫秒 = 错误.waitMs ?? Math.min(120_000, 5_000 * 2 ** (限流次数 - 1));
          this.更新状态(`帖子 ${帖子.id} 遇到限流，${Math.ceil(毫秒 / 1000)} 秒后重试……`);
          await 等待(毫秒, 信号);
          continue;
        }
        const 消息 = 提取错误(错误);
        await 写日志(
          this.用户名,
          `帖子 ${帖子.id} ${任务名称(任务)}第 ${尝试次数}/${最大尝试次数} 次失败：${消息}`,
          undefined,
          "error",
        );
        if (错误 instanceof LLM配置错误) throw 错误;
        if (尝试次数 < 最大尝试次数) {
          尝试次数 += 1;
          this.更新状态(`帖子 ${帖子.id} 请求失败，准备第 ${尝试次数} 次尝试……`);
          if (设置.remoteDelayMs) await 等待(设置.remoteDelayMs, 信号);
          continue;
        }
        if (失败后跳过(设置.remoteFailurePolicy)) {
          进度.失败 += 1;
          return;
        }
        throw new Error(`帖子 ${帖子.id}：${消息}`, { cause: 错误 });
      }
    }
  }

  private async 处理帖子(帖子: 帖子记录, 设置: 设置, 任务: 远程任务, 信号: AbortSignal, 进度: 任务进度): Promise<void> {
    if (任务 === "编辑计划") return this.生成编辑计划(帖子, 设置, 信号, 进度);
    const 来源 = 设置.remoteMode === "OpenAI" ? "LLM" : "远程";
    const 结果 =
      设置.remoteMode === "OpenAI" ? await this.LLM审核(帖子, 设置, 信号) : await this.自定义审核(帖子, 设置, 信号);
    进度.token += 结果.token;
    const 决定 = 结果.决定;
    const 应用 = await 应用决定(this.用户名, [决定], { 来源, 允许状态: ["待定"] });
    if (应用.跳过.length) {
      await 写日志(this.用户名, `帖子 ${帖子.id} 的审核结果为 ${决定.action}，但${应用.跳过[0]!.原因}。`);
      return;
    }
    进度.动作[决定.action] += 1;
    const 有计划 = 决定.newRaw !== undefined || 决定.newTitle !== undefined;
    if (有计划) 进度.计划 += 1;
    const 理由 = 决定.reason ? `（${决定.reason}）` : "";
    await 写日志(
      this.用户名,
      决定.action === "ignore"
        ? `帖子 ${帖子.id} 的${来源}审核结果为 ignore${理由}，继续留在待定队列。`
        : `帖子 ${帖子.id} 的${来源}审核结果为 ${决定.action}${理由}，已移入${动作名称[决定.action]}${有计划 ? "，并保存了编辑计划" : ""}。`,
    );
  }

  private async LLM审核(帖子: 帖子记录, 设置: 设置, 信号: AbortSignal): Promise<单帖结果> {
    let 帖子JSON: 完整帖子JSON;
    try {
      帖子JSON = await 论坛限流重试(() => 获取帖子JSON(帖子.id, 信号), 信号, this.更新状态);
    } catch (错误) {
      if (!(错误 instanceof 论坛未找到错误)) throw 错误;
      const 理由 = "论坛返回 404，帖子可能已被删除或隐藏";
      return { 决定: { id: 帖子.id, action: "ignore", reason: 理由 }, 原始输出: 理由, token: 0 };
    }
    await 保存完整内容(this.用户名, 帖子.id, 帖子JSON);
    const { 输入, 上下文 } = await this.构造LLM输入(帖子, 帖子JSON, 设置, 信号);
    const 结果 = await 调用OpenAI(
      设置,
      {
        system: 构造审核系统提示词(设置),
        user: 构造审核用户消息(输入),
        schemaName: "post_review",
        schema: 审核Schema,
      },
      信号,
    );
    return {
      决定: 解析模型决定(结果.数据, 帖子.id, 上下文, 设置.llmGenerateEdits),
      原始输出: 结果.文本,
      token: 结果.token,
    };
  }

  private async 生成编辑计划(帖子: 帖子记录, 设置: 设置, 信号: AbortSignal, 进度: 任务进度): Promise<void> {
    const 帖子JSON = await 论坛限流重试(() => 获取帖子JSON(帖子.id, 信号), 信号, this.更新状态);
    await 保存完整内容(this.用户名, 帖子.id, 帖子JSON);
    const { 输入, 上下文 } = await this.构造LLM输入(帖子, 帖子JSON, 设置, 信号);
    if (上下文.truncated)
      throw new Error(`正文 ${上下文.raw.length} 字符，超过上限 ${设置.openaiMaxChars}，无法安全改写。`);
    const 结果 = await 调用OpenAI(
      设置,
      {
        system: 构造编辑系统提示词(设置),
        user: 构造编辑用户消息(输入),
        schemaName: "post_edit",
        schema: 编辑Schema,
      },
      信号,
    );
    进度.token += 结果.token;
    if (!结果.数据 || typeof 结果.数据 !== "object" || Array.isArray(结果.数据))
      throw new Error("模型输出必须是 JSON 对象。");
    const 决定 = 解析模型决定({ ...结果.数据, action: "edit" }, 帖子.id, 上下文, true);
    const 有计划 = 决定.newRaw !== undefined || 决定.newTitle !== undefined;
    const 应用 = await 应用决定(this.用户名, [决定], { 来源: "LLM", 允许状态: ["待编辑"] });
    if (应用.跳过.length) return void (await 写日志(this.用户名, `帖子 ${帖子.id}：${应用.跳过[0]!.原因}。`));
    if (有计划) 进度.计划 += 1;
    await 写日志(
      this.用户名,
      有计划
        ? `帖子 ${帖子.id} 已由 LLM 生成编辑计划${决定.reason ? `：${决定.reason}` : ""}。`
        : `帖子 ${帖子.id} LLM 认为无需修改${决定.reason ? `：${决定.reason}` : ""}；执行编辑时将改用编辑脚本。`,
    );
  }

  private async 构造LLM输入(
    帖子: 帖子记录,
    帖子JSON: 完整帖子JSON,
    设置: 设置,
    信号: AbortSignal,
  ): Promise<{ 输入: LLM帖子输入; 上下文: 输出上下文 }> {
    const 是话题 = 帖子.recordType === "话题" || Number(帖子JSON.post_number) === 1;
    let 标题 = 帖子.topicTitle || (typeof 帖子JSON.topic_title === "string" ? 帖子JSON.topic_title : "");
    let 分类 = 帖子.categoryId ?? null;
    let 标签 = 帖子.tags ?? [];
    const topicId = 话题编号(帖子JSON, 帖子.topicId);
    if (!标题 && topicId) {
      const 话题 = await 论坛限流重试(() => 获取话题JSON(topicId, 信号), 信号, this.更新状态);
      标题 = String(话题.title ?? "");
      分类 = Number(话题.category_id) || 分类;
      标签 = 规范化标签(话题.tags) ?? 标签;
    }
    const raw = typeof 帖子JSON.raw === "string" ? 帖子JSON.raw : "";
    const 截断 = raw.length > 设置.openaiMaxChars;
    return {
      输入: {
        id: String(帖子.id),
        type: 是话题 ? "topic" : "post",
        url: new URL(帖子.postUrl || `/posts/${帖子.id}`, location.origin).href,
        created_at: String(帖子JSON.created_at ?? 帖子.createdAt ?? ""),
        topic_title: 标题,
        category_id: 分类,
        tags: 标签,
        post_number: Number(帖子JSON.post_number) || null,
        reply_to_post_number: Number(帖子JSON.reply_to_post_number) || null,
        raw: 截断 ? `${raw.slice(0, 设置.openaiMaxChars)}\n\n…（后文已截断）` : raw,
        raw_truncated: 截断,
      },
      上下文: { type: 是话题 ? "topic" : "post", raw, title: 标题, truncated: 截断 },
    };
  }

  private async 自定义审核(帖子: 帖子记录, 设置: 设置, 信号: AbortSignal): Promise<单帖结果> {
    const 请求体 = await this.构造自定义请求(帖子, 信号);
    const 响应 = await 跨域请求({
      method: "POST",
      url: new URL(设置.remoteEndpoint, location.href).href,
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(请求体),
      timeoutMs: 设置.remoteTimeoutMs,
      signal: 信号,
    });
    if (响应.status === 429)
      throw new LLM限流错误(`endpoint HTTP 429：${文本摘要(响应.text)}`, 解析重试等待(响应.header));
    if (响应.status < 200 || 响应.status >= 300)
      throw new Error(`endpoint HTTP ${响应.status} ${响应.statusText}: ${文本摘要(响应.text)}`);
    let 数据: unknown;
    try {
      数据 = JSON.parse(响应.text);
    } catch {
      throw new Error(`endpoint 返回的不是有效 JSON：${文本摘要(响应.text)}`);
    }
    if (!数据 || typeof 数据 !== "object") throw new Error("endpoint 响应必须是 JSON 对象。");
    const 响应id = (数据 as { id?: unknown }).id;
    if (typeof 响应id !== "string" || 响应id !== 请求体.id)
      throw new Error(`endpoint 响应 id 不匹配；期望 ${请求体.id}，收到 ${String(响应id)}。`);
    const 详情 = 请求体.post_detail as 完整帖子JSON | null;
    const 上下文: 输出上下文 = {
      type: 请求体.type,
      raw: typeof 详情?.raw === "string" ? 详情.raw : "",
      title: String(请求体.topic_defail.title ?? 帖子.topicTitle ?? ""),
      // 取不到完整正文时不能接受改写结果。
      truncated: typeof 详情?.raw !== "string",
    };
    return { 决定: 解析模型决定(数据, 帖子.id, 上下文, true), 原始输出: 响应.text, token: 0 };
  }

  private async 构造自定义请求(帖子: 帖子记录, 信号: AbortSignal): Promise<自定义请求> {
    let post_detail: 完整帖子JSON | null = null;
    try {
      post_detail = await 论坛限流重试(() => 获取帖子JSON(帖子.id, 信号), 信号, this.更新状态);
      await 保存完整内容(this.用户名, 帖子.id, post_detail);
    } catch (错误) {
      if (!(错误 instanceof 论坛未找到错误)) throw 错误;
    }
    const topicId = 话题编号(post_detail, 帖子.topicId);
    if (!topicId) throw new Error("无法确定 topic_id。");
    const topic_defail = await 论坛限流重试(() => 获取话题JSON(topicId, 信号), 信号, this.更新状态);
    const 是话题 = 帖子.recordType === "话题" || Number(post_detail?.post_number ?? 帖子.postNumber) === 1;
    return { id: String(帖子.id), type: 是话题 ? "topic" : "post", post_detail, topic_defail };
  }
}

/** 校验模型或 endpoint 的输出。new_raw/new_title 只在安全时采纳：完整正文、确有变化、类型匹配。 */
function 解析模型决定(数据: unknown, id: number, 上下文: 输出上下文, 允许新内容: boolean): 帖子决定 {
  if (!数据 || typeof 数据 !== "object" || Array.isArray(数据)) throw new Error("输出必须是 JSON 对象。");
  const 对象 = 数据 as Record<string, unknown>;
  const action = 对象.action;
  if (action !== "delete" && action !== "edit" && action !== "keep" && action !== "ignore")
    throw new Error(`输出了无效 action：${String(action)}。`);
  const 决定: 帖子决定 = { id, action };
  if (typeof 对象.reason === "string" && 对象.reason.trim()) 决定.reason = 对象.reason.trim().slice(0, 500);
  if (action !== "edit" || !允许新内容) return 决定;
  const 新文 = 对象.new_raw;
  if (typeof 新文 === "string" && 新文.trim() && !上下文.truncated && 新文 !== 上下文.raw) {
    决定.newRaw = 新文;
    决定.baseRaw = 上下文.raw;
  }
  const 新标题 = typeof 对象.new_title === "string" ? 对象.new_title.trim() : "";
  if (新标题 && 上下文.type === "topic" && 新标题 !== 上下文.title) {
    决定.newTitle = 新标题;
    决定.baseTitle = 上下文.title;
  }
  return 决定;
}

async function 并发执行<T>(
  列表: T[],
  并发数: number,
  信号: AbortSignal,
  处理: (项: T, 信号: AbortSignal) => Promise<void>,
): Promise<void> {
  const 内部 = new AbortController();
  const 转发 = (): void => 内部.abort(信号.reason);
  信号.addEventListener("abort", 转发, { once: true });
  const 状态 = { 下一个: 0, 有错误: false, 错误: undefined as unknown };
  const 工作者 = async (): Promise<void> => {
    while (!内部.signal.aborted) {
      const 索引 = 状态.下一个++;
      if (索引 >= 列表.length) return;
      try {
        await 处理(列表[索引]!, 内部.signal);
      } catch (错误) {
        // 第一个致命错误让其余并发请求一起停止。
        if (!状态.有错误 && !信号.aborted) {
          状态.有错误 = true;
          状态.错误 = 错误;
          内部.abort();
        }
        return;
      }
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, 并发数) }, 工作者));
  } finally {
    信号.removeEventListener("abort", 转发);
  }
  信号.throwIfAborted();
  if (状态.有错误) throw 状态.错误;
}

function 验证远程设置(设置: 设置, 任务: 远程任务): void {
  if (任务 === "编辑计划" || 设置.remoteMode === "OpenAI") return 验证OpenAI设置(设置);
  验证Endpoint(设置.remoteEndpoint);
}

async function 读取任务队列(用户名: string, 设置: 设置, 任务: 远程任务): Promise<帖子记录[]> {
  if (任务 === "审核") return 排序帖子(await 读取帖子(用户名, "待定"), 设置.remoteOrder);
  const 待编辑 = await 读取帖子(用户名, "待编辑");
  return 排序帖子(
    待编辑.filter((帖子) => 设置.llmOverwritePlans || !计划有内容(帖子.editPlan)),
    设置.remoteOrder,
  );
}

function 任务名称(任务: 远程任务): string {
  return 任务 === "审核" ? "远程审核" : "LLM 生成编辑计划";
}

export function 验证Endpoint(值: string): void {
  if (!值.trim()) throw new Error("请先填写自定义 endpoint。");
  let 地址: URL;
  try {
    地址 = new URL(值, location.href);
  } catch {
    throw new Error(`endpoint 地址无效：${值}`);
  }
  if (地址.protocol !== "http:" && 地址.protocol !== "https:") throw new Error("endpoint 只支持 HTTP 或 HTTPS 地址。");
}

export function 排序帖子(帖子: 帖子记录[], 顺序: 审核顺序): 帖子记录[] {
  const 方向 = 顺序 === "从旧到新" ? 1 : -1;
  return [...帖子].sort((左, 右) => {
    const 左时间 = Date.parse(左.createdAt) || 0;
    const 右时间 = Date.parse(右.createdAt) || 0;
    return 方向 * (左时间 - 右时间 || 左.id - 右.id);
  });
}

function 规范化标签(值: unknown): string[] | undefined {
  if (!Array.isArray(值)) return undefined;
  return 值
    .map((项) =>
      typeof 项 === "string" ? 项 : 项 && typeof 项 === "object" ? String((项 as { name?: unknown }).name ?? "") : "",
    )
    .filter(Boolean);
}

function 失败后跳过(策略: 远程审核失败策略): boolean {
  return 策略 === "跳过" || 策略 === "重试后跳过";
}
