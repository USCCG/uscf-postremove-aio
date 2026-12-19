import { 读取API密钥 } from "./密钥";
import type { OpenAI接口类型, 设置 } from "./类型";
import { 文本摘要, 跨域请求, 解析重试等待, type 跨域响应 } from "./网络";

type OpenAI设置 = Pick<
  设置,
  | "openaiBaseUrl"
  | "openaiModel"
  | "openaiApi"
  | "openaiResponseFormat"
  | "openaiTemperature"
  | "openaiExtraHeaders"
  | "openaiExtraBody"
  | "remoteTimeoutMs"
>;

/** 429 等可等待后重试的错误；waitMs 为空时由调用方指数退避。 */
export class LLM限流错误 extends Error {
  constructor(
    message: string,
    readonly waitMs?: number,
  ) {
    super(message);
  }
}

/** 认证、地址、模型或额度错误：重试不会成功，无论失败策略如何都应停止。 */
export class LLM配置错误 extends Error {}

export const 密钥占位符 = "{{API_KEY}}";

export interface LLM请求 {
  system: string;
  user: string;
  schemaName: string;
  schema: Record<string, unknown>;
}

export interface LLM结果 {
  数据: unknown;
  文本: string;
  token: number;
}

export interface OpenAI目标 {
  url: string;
  api: OpenAI接口类型;
}

/**
 * Base URL 可以是 https://api.openai.com/v1 这样的前缀，也可以是完整的 /chat/completions 或 /responses 地址。
 * 填写完整地址时以地址为准（便于 Azure 等带 query 的部署）；只有域名时自动补 /v1。
 */
export function 解析OpenAI目标(设置: Pick<设置, "openaiBaseUrl" | "openaiApi">): OpenAI目标 {
  const 输入 = 设置.openaiBaseUrl.trim();
  if (!输入) throw new LLM配置错误("请填写 OpenAI 兼容接口的 Base URL。");
  let 地址: URL;
  try {
    地址 = new URL(输入);
  } catch {
    throw new LLM配置错误(`Base URL 无效：${输入}`);
  }
  if (地址.protocol !== "http:" && 地址.protocol !== "https:") throw new LLM配置错误("Base URL 只支持 HTTP 或 HTTPS。");
  const 路径 = 地址.pathname.replace(/\/+$/, "");
  if (/\/chat\/completions$/.test(路径)) return { url: 地址.href, api: "chat" };
  if (/\/responses$/.test(路径)) return { url: 地址.href, api: "responses" };
  地址.pathname = `${路径 || "/v1"}${设置.openaiApi === "responses" ? "/responses" : "/chat/completions"}`;
  return { url: 地址.href, api: 设置.openaiApi };
}

export function 验证OpenAI设置(设置: OpenAI设置): void {
  解析OpenAI目标(设置);
  const 额外参数 = 解析JSON对象(设置.openaiExtraBody, "额外请求参数");
  if (!设置.openaiModel.trim() && typeof 额外参数.model !== "string") throw new LLM配置错误("请填写模型名称。");
  解析请求头(设置.openaiExtraHeaders);
  解析温度(设置.openaiTemperature);
}

export function 构造OpenAI请求体(设置: OpenAI设置, 请求: LLM请求, api: OpenAI接口类型): Record<string, unknown> {
  const 体: Record<string, unknown> = { model: 设置.openaiModel.trim() };
  const 温度 = 解析温度(设置.openaiTemperature);
  if (温度 !== undefined) 体.temperature = 温度;
  const 格式 = 设置.openaiResponseFormat;
  if (api === "responses") {
    体.instructions = 请求.system;
    体.input = 请求.user;
    // 帖子内容不需要留在服务商侧；可在“额外请求参数”中覆盖。
    体.store = false;
    if (格式 === "json_schema")
      体.text = { format: { type: "json_schema", name: 请求.schemaName, strict: true, schema: 请求.schema } };
    else if (格式 === "json_object") 体.text = { format: { type: "json_object" } };
  } else {
    体.messages = [
      { role: "system", content: 请求.system },
      { role: "user", content: 请求.user },
    ];
    if (格式 === "json_schema")
      体.response_format = {
        type: "json_schema",
        json_schema: { name: 请求.schemaName, strict: true, schema: 请求.schema },
      };
    else if (格式 === "json_object") 体.response_format = { type: "json_object" };
  }
  return { ...体, ...解析JSON对象(设置.openaiExtraBody, "额外请求参数") };
}

export async function 调用OpenAI(设置: OpenAI设置, 请求: LLM请求, 信号: AbortSignal): Promise<LLM结果> {
  const { url, api } = 解析OpenAI目标(设置);
  const 请求体 = 构造OpenAI请求体(设置, 请求, api);
  if (typeof 请求体.model !== "string" || !请求体.model) throw new LLM配置错误("请填写模型名称。");
  const 密钥 = 读取API密钥();
  const 请求头: Record<string, string> = { Accept: "application/json", "Content-Type": "application/json" };
  const 额外请求头 = 解析请求头(设置.openaiExtraHeaders);
  // 额外请求头里出现 {{API_KEY}} 时代入已保存的 key（如 Azure 的 api-key），并不再发送默认的 Bearer 头。
  const 自定义认证 = Object.values(额外请求头).some((值) => 值.includes(密钥占位符));
  if (密钥 && !自定义认证) 请求头.Authorization = `Bearer ${密钥}`;
  for (const [键, 值] of Object.entries(额外请求头)) 请求头[键] = 值.replaceAll(密钥占位符, 密钥);

  const 响应 = await 跨域请求({
    method: "POST",
    url,
    headers: 请求头,
    body: JSON.stringify(请求体),
    timeoutMs: 设置.remoteTimeoutMs,
    signal: 信号,
  });
  if (响应.status < 200 || 响应.status >= 300) throw 转换HTTP错误(响应);

  let 数据: unknown;
  try {
    数据 = JSON.parse(响应.text);
  } catch {
    throw new Error(`LLM 接口返回的不是 JSON：${文本摘要(响应.text)}`);
  }
  const 错误 = (数据 as { error?: unknown } | null)?.error;
  if (错误) throw new Error(`LLM 接口返回错误：${读取错误消息(错误) || 文本摘要(响应.text)}`);

  const 输出 = api === "responses" ? 读取Responses输出(数据) : 读取Chat输出(数据);
  if (!输出.文本.trim())
    throw new Error(输出.截断 ? "模型输出被截断且为空，请提高输出 token 上限。" : "模型没有返回内容。");
  try {
    return { 数据: 提取JSON(输出.文本), 文本: 输出.文本, token: 输出.token };
  } catch (解析错误) {
    if (输出.截断)
      throw new Error("模型输出在 JSON 结束前被截断（达到输出 token 上限），请在额外请求参数中提高上限。", {
        cause: 解析错误,
      });
    throw 解析错误;
  }
}

interface 模型输出 {
  文本: string;
  token: number;
  截断: boolean;
}

function 读取Chat输出(数据: unknown): 模型输出 {
  const 响应 = 数据 as {
    choices?: Array<{
      finish_reason?: string;
      message?: { content?: unknown; refusal?: unknown };
    }>;
    usage?: { total_tokens?: number; prompt_tokens?: number; completion_tokens?: number };
  };
  const 选择 = 响应.choices?.[0];
  if (!选择) throw new Error("LLM 响应中没有 choices。");
  const 消息 = 选择.message ?? {};
  if (typeof 消息.refusal === "string" && 消息.refusal) throw new Error(`模型拒绝处理：${消息.refusal}`);
  if (选择.finish_reason === "content_filter") throw new Error("模型输出被服务商的内容过滤拦截。");
  const 文本 =
    typeof 消息.content === "string"
      ? 消息.content
      : Array.isArray(消息.content)
        ? 消息.content
            .map((片段: unknown) =>
              typeof 片段 === "string" ? 片段 : String((片段 as { text?: unknown } | null)?.text ?? ""),
            )
            .join("")
        : "";
  const 用量 = 响应.usage;
  return {
    文本,
    token: Number(用量?.total_tokens ?? Number(用量?.prompt_tokens ?? 0) + Number(用量?.completion_tokens ?? 0)) || 0,
    截断: 选择.finish_reason === "length",
  };
}

function 读取Responses输出(数据: unknown): 模型输出 {
  const 响应 = 数据 as {
    status?: string;
    incomplete_details?: { reason?: string } | null;
    output?: Array<{ type?: string; content?: Array<{ type?: string; text?: unknown; refusal?: unknown }> }>;
    output_text?: unknown;
    usage?: { total_tokens?: number; input_tokens?: number; output_tokens?: number };
  };
  const 片段: string[] = [];
  for (const 项 of 响应.output ?? []) {
    if (项.type !== "message") continue;
    for (const 内容 of 项.content ?? []) {
      if (内容.type === "refusal") throw new Error(`模型拒绝处理：${String(内容.refusal ?? "")}`);
      if (内容.type === "output_text" && typeof 内容.text === "string") 片段.push(内容.text);
    }
  }
  if (!片段.length && typeof 响应.output_text === "string") 片段.push(响应.output_text);
  if (响应.status === "incomplete" && 响应.incomplete_details?.reason === "content_filter")
    throw new Error("模型输出被服务商的内容过滤拦截。");
  const 用量 = 响应.usage;
  return {
    文本: 片段.join(""),
    token: Number(用量?.total_tokens ?? Number(用量?.input_tokens ?? 0) + Number(用量?.output_tokens ?? 0)) || 0,
    截断: 响应.status === "incomplete",
  };
}

/**
 * 兼容不支持结构化输出的模型：去掉 <think> 推理块和 Markdown 代码围栏后解析。
 * 先尝试整体解析，避免误把正文字段里的代码块当成围栏。
 */
export function 提取JSON(文本: string): unknown {
  const 内容 = 文本.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  const 候选 = [内容];
  const 围栏 = /^```[\w-]*\s*\n([\s\S]*?)\n?```\s*$/.exec(内容);
  if (围栏) 候选.push(围栏[1]!.trim());
  const 起点 = 内容.indexOf("{");
  const 终点 = 内容.lastIndexOf("}");
  if (起点 >= 0 && 终点 > 起点) 候选.push(内容.slice(起点, 终点 + 1));
  for (const 项 of 候选) {
    try {
      return JSON.parse(项);
    } catch {
      /* 尝试下一种形式。 */
    }
  }
  throw new Error(`模型输出不是有效 JSON：${文本摘要(文本)}`);
}

function 转换HTTP错误(响应: 跨域响应): Error {
  let 消息: string;
  let 代码 = "";
  try {
    const 数据 = JSON.parse(响应.text) as { error?: unknown; message?: unknown };
    消息 = 读取错误消息(数据.error ?? 数据.message ?? "");
    代码 = String((数据.error as { code?: unknown } | undefined)?.code ?? "");
  } catch {
    消息 = 文本摘要(响应.text);
  }
  const 描述 = `LLM 接口 HTTP ${响应.status}${消息 ? `：${消息}` : 响应.statusText ? ` ${响应.statusText}` : ""}`;
  if (响应.status === 429 && 代码 === "insufficient_quota") return new LLM配置错误(`${描述}（额度不足）`);
  if (响应.status === 429) return new LLM限流错误(描述, 解析重试等待(响应.header));
  if (响应.status === 401 || 响应.status === 403) return new LLM配置错误(`${描述}（请检查 API key 和权限）`);
  if (响应.status === 404) return new LLM配置错误(`${描述}（请检查 Base URL、接口类型和模型名称）`);
  return new Error(描述);
}

function 读取错误消息(错误: unknown): string {
  if (typeof 错误 === "string") return 错误;
  if (错误 && typeof 错误 === "object") {
    const 对象 = 错误 as { message?: unknown; type?: unknown; code?: unknown };
    return [对象.message, 对象.code ?? 对象.type]
      .filter((项) => 项 !== undefined && 项 !== null && 项 !== "")
      .join(" · ");
  }
  return "";
}

export function 解析JSON对象(文本: string, 名称: string): Record<string, unknown> {
  if (!文本.trim()) return {};
  let 数据: unknown;
  try {
    数据 = JSON.parse(文本);
  } catch (错误) {
    throw new LLM配置错误(`${名称}不是有效 JSON：${错误 instanceof Error ? 错误.message : String(错误)}`);
  }
  if (!数据 || typeof 数据 !== "object" || Array.isArray(数据)) throw new LLM配置错误(`${名称}必须是 JSON 对象。`);
  return 数据 as Record<string, unknown>;
}

function 解析请求头(文本: string): Record<string, string> {
  const 对象 = 解析JSON对象(文本, "额外请求头");
  for (const [键, 值] of Object.entries(对象))
    if (typeof 值 !== "string") throw new LLM配置错误(`额外请求头 ${键} 的值必须是字符串。`);
  return 对象 as Record<string, string>;
}

function 解析温度(文本: string): number | undefined {
  if (!文本.trim()) return undefined;
  const 数值 = Number(文本);
  if (!Number.isFinite(数值) || 数值 < 0 || 数值 > 2)
    throw new LLM配置错误("temperature 必须是 0～2 之间的数字，或留空。");
  return 数值;
}
