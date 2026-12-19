export interface 差异行 {
  类型: "同" | "增" | "删";
  文本: string;
}

/** 超过这个规模（行数乘积）不做 LCS，避免大帖子卡住页面。 */
const 最大计算量 = 4_000_000;

/** 按行比较两段文本。规模过大时返回 null。 */
export function 行差异(旧文本: string, 新文本: string): 差异行[] | null {
  const 旧 = 旧文本.split("\n");
  const 新 = 新文本.split("\n");
  let 前缀 = 0;
  while (前缀 < 旧.length && 前缀 < 新.length && 旧[前缀] === 新[前缀]) 前缀 += 1;
  let 后缀 = 0;
  while (后缀 < 旧.length - 前缀 && 后缀 < 新.length - 前缀 && 旧[旧.length - 1 - 后缀] === 新[新.length - 1 - 后缀])
    后缀 += 1;
  const 旧中段 = 旧.slice(前缀, 旧.length - 后缀);
  const 新中段 = 新.slice(前缀, 新.length - 后缀);
  const 行数 = 旧中段.length;
  const 列数 = 新中段.length;
  if ((行数 + 1) * (列数 + 1) > 最大计算量) return null;

  // 自底向上的 LCS 长度表，随后正向回溯生成差异。
  const 宽 = 列数 + 1;
  const 表 = new Uint32Array((行数 + 1) * 宽);
  for (let i = 行数 - 1; i >= 0; i -= 1)
    for (let j = 列数 - 1; j >= 0; j -= 1)
      表[i * 宽 + j] =
        旧中段[i] === 新中段[j] ? 表[(i + 1) * 宽 + j + 1]! + 1 : Math.max(表[(i + 1) * 宽 + j]!, 表[i * 宽 + j + 1]!);

  const 结果: 差异行[] = 旧.slice(0, 前缀).map((文本) => ({ 类型: "同", 文本 }));
  let i = 0;
  let j = 0;
  while (i < 行数 && j < 列数) {
    if (旧中段[i] === 新中段[j]) {
      结果.push({ 类型: "同", 文本: 旧中段[i]! });
      i += 1;
      j += 1;
    } else if (表[(i + 1) * 宽 + j]! >= 表[i * 宽 + j + 1]!) {
      结果.push({ 类型: "删", 文本: 旧中段[i]! });
      i += 1;
    } else {
      结果.push({ 类型: "增", 文本: 新中段[j]! });
      j += 1;
    }
  }
  while (i < 行数) 结果.push({ 类型: "删", 文本: 旧中段[i++]! });
  while (j < 列数) 结果.push({ 类型: "增", 文本: 新中段[j++]! });
  for (const 文本 of 旧.slice(旧.length - 后缀)) 结果.push({ 类型: "同", 文本 });
  return 结果;
}

export type 折叠差异项 = 差异行 | { 类型: "省略"; 数量: number };

/** 只保留改动附近的上下文行，其余相同行折叠。 */
export function 折叠差异(差异: 差异行[], 上下文行数 = 3): 折叠差异项[] {
  const 保留 = new Array<boolean>(差异.length).fill(false);
  差异.forEach((行, 索引) => {
    if (行.类型 === "同") return;
    for (let k = Math.max(0, 索引 - 上下文行数); k <= Math.min(差异.length - 1, 索引 + 上下文行数); k += 1)
      保留[k] = true;
  });
  const 结果: 折叠差异项[] = [];
  let 省略 = 0;
  差异.forEach((行, 索引) => {
    if (保留[索引]) {
      if (省略) 结果.push({ 类型: "省略", 数量: 省略 });
      省略 = 0;
      结果.push(行);
    } else 省略 += 1;
  });
  if (省略) 结果.push({ 类型: "省略", 数量: 省略 });
  return 结果;
}
