/** 跨域 HTTP 请求：优先使用 userscript 的 GM_xmlhttpRequest，绕过第三方服务的 CORS 限制。 */

export interface 跨域响应 {
  status: number;
  statusText: string;
  text: string;
  header(名称: string): string | null;
}

export interface 跨域请求选项 {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  signal: AbortSignal;
}

interface GM响应 {
  status: number;
  statusText: string;
  responseText: string;
  responseHeaders?: string;
  error?: string;
}

interface GM请求句柄 {
  abort(): void;
}

interface GM请求参数 {
  method: string;
  url: string;
  headers: Record<string, string>;
  data?: string;
  timeout: number;
  anonymous?: boolean;
  onload(响应: GM响应): void;
  onerror(响应: GM响应): void;
  ontimeout(): void;
  onabort(): void;
}

declare const GM_xmlhttpRequest: ((参数: GM请求参数) => GM请求句柄) | undefined;

export function 跨域请求(选项: 跨域请求选项): Promise<跨域响应> {
  return typeof GM_xmlhttpRequest === "function" ? 使用GM请求(选项) : 使用Fetch请求(选项);
}

function 使用GM请求(选项: 跨域请求选项): Promise<跨域响应> {
  return new Promise((resolve, reject) => {
    选项.signal.throwIfAborted();
    let 已结束 = false;
    let 句柄: GM请求句柄 | null = null;
    const 结束 = (回调: () => void): void => {
      if (已结束) return;
      已结束 = true;
      选项.signal.removeEventListener("abort", 中止);
      回调();
    };
    const 中止 = (): void => {
      句柄?.abort();
      结束(() => reject(new DOMException("已停止", "AbortError")));
    };
    选项.signal.addEventListener("abort", 中止, { once: true });
    句柄 = GM_xmlhttpRequest!({
      method: 选项.method,
      url: 选项.url,
      headers: 选项.headers,
      data: 选项.body,
      timeout: 选项.timeoutMs,
      // 第三方服务不需要论坛或其他站点的 Cookie。
      anonymous: true,
      onload: (响应) => {
        const 头 = 解析响应头(响应.responseHeaders ?? "");
        结束(() =>
          resolve({
            status: 响应.status,
            statusText: 响应.statusText,
            text: 响应.responseText ?? "",
            header: (名称) => 头.get(名称.toLowerCase()) ?? null,
          }),
        );
      },
      onerror: (响应) =>
        结束(() => reject(new Error(`请求失败：${响应.error || 响应.statusText || "网络错误或地址不可达"}`))),
      ontimeout: () => 结束(() => reject(new Error(`请求超过 ${选项.timeoutMs} ms 仍未完成。`))),
      onabort: () => 结束(() => reject(new DOMException("已停止", "AbortError"))),
    });
  });
}

async function 使用Fetch请求(选项: 跨域请求选项): Promise<跨域响应> {
  const 控制器 = new AbortController();
  let 超时 = false;
  const 超时定时器 = window.setTimeout(() => {
    超时 = true;
    控制器.abort();
  }, 选项.timeoutMs);
  const 中止 = (): void => 控制器.abort(选项.signal.reason);
  选项.signal.addEventListener("abort", 中止, { once: true });
  try {
    const 响应 = await fetch(选项.url, {
      method: 选项.method,
      headers: 选项.headers,
      body: 选项.body,
      credentials: "omit",
      signal: 控制器.signal,
    });
    const text = await 响应.text();
    return {
      status: 响应.status,
      statusText: 响应.statusText,
      text,
      header: (名称) => 响应.headers.get(名称),
    };
  } catch (错误) {
    if (超时 && !选项.signal.aborted) throw new Error(`请求超过 ${选项.timeoutMs} ms 仍未完成。`, { cause: 错误 });
    throw 错误;
  } finally {
    window.clearTimeout(超时定时器);
    选项.signal.removeEventListener("abort", 中止);
  }
}

function 解析响应头(原始值: string): Map<string, string> {
  const 结果 = new Map<string, string>();
  for (const 行 of 原始值.split(/\r?\n/)) {
    const 位置 = 行.indexOf(":");
    if (位置 > 0) 结果.set(行.slice(0, 位置).trim().toLowerCase(), 行.slice(位置 + 1).trim());
  }
  return 结果;
}

/** 解析 Retry-After / Retry-After-Ms；没有可用值时返回 undefined。 */
export function 解析重试等待(获取头: (名称: string) => string | null): number | undefined {
  const 毫秒 = Number(获取头("retry-after-ms"));
  if (Number.isFinite(毫秒) && 毫秒 > 0) return Math.ceil(毫秒);
  const 原始值 = 获取头("retry-after");
  if (!原始值) return undefined;
  const 秒 = Number(原始值);
  if (Number.isFinite(秒) && 秒 >= 0) return Math.ceil(秒 * 1000);
  const 时间 = Date.parse(原始值);
  return Number.isFinite(时间) ? Math.max(0, 时间 - Date.now()) : undefined;
}

export function 文本摘要(文本: string, 长度 = 200): string {
  const 压缩 = 文本.replace(/\s+/g, " ").trim();
  return 压缩.length > 长度 ? `${压缩.slice(0, 长度)}…` : 压缩;
}
