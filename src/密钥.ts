import { API密钥存储键 } from "./常量";

declare const GM_getValue: ((键: string, 默认值?: unknown) => unknown) | undefined;
declare const GM_setValue: ((键: string, 值: unknown) => void) | undefined;

function 可用GM存储(): boolean {
  return typeof GM_getValue === "function" && typeof GM_setValue === "function";
}

/**
 * API key 不放进设置对象：设置保存在论坛域名的 localStorage 中，论坛页面的其他脚本也能读取。
 * 优先存入 userscript 管理器自己的存储；只有在没有 GM 存储的环境才退回 localStorage。
 */
export function 读取API密钥(): string {
  try {
    if (可用GM存储()) return String(GM_getValue!(API密钥存储键, "") ?? "");
  } catch {
    /* 退回 localStorage。 */
  }
  return localStorage.getItem(API密钥存储键) ?? "";
}

export function 保存API密钥(密钥: string): void {
  const 值 = 密钥.trim();
  if (可用GM存储()) {
    GM_setValue!(API密钥存储键, 值);
    localStorage.removeItem(API密钥存储键);
    return;
  }
  if (值) localStorage.setItem(API密钥存储键, 值);
  else localStorage.removeItem(API密钥存储键);
}

export function API密钥存储位置(): string {
  return 可用GM存储() ? "userscript 管理器存储" : "论坛 localStorage（当前环境没有 GM 存储，论坛页面脚本可读取）";
}

export function 遮蔽密钥(密钥: string): string {
  if (!密钥) return "";
  return 密钥.length <= 8 ? "已保存" : `${密钥.slice(0, 3)}…${密钥.slice(-4)}`;
}
