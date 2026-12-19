import type { 设置 } from "./类型";

export const 导出格式 = "shantie-agent-export";
export const 决定格式 = "shantie-agent-decisions";
export const 导出格式版本 = 1;

const 默认审核标准 =
  "（用户没有填写审核标准。请保守判断：只有内容明显不适合继续公开时才选择 delete 或 edit，其余返回 ignore。）";
const 默认编辑要求 = "（用户没有填写编辑要求。只做审核标准中明确要求的最小修改；没有明确要求时不要改写。）";

function 审核标准(设置: Pick<设置, "reviewCriteria">): string {
  return 设置.reviewCriteria.trim() || 默认审核标准;
}

function 编辑要求(设置: Pick<设置, "editInstruction">): string {
  return 设置.editInstruction.trim() || 默认编辑要求;
}

/** 发送给 LLM 的单帖输入；字段名与 Agent 导出文件保持一致。 */
export interface LLM帖子输入 {
  id: string;
  type: "topic" | "post";
  url: string;
  created_at: string;
  topic_title: string;
  category_id: number | null;
  tags: string[];
  post_number: number | null;
  reply_to_post_number: number | null;
  raw: string;
  raw_truncated: boolean;
}

const 可空字符串 = { type: ["string", "null"] };

export const 审核Schema: Record<string, unknown> = {
  type: "object",
  properties: {
    action: { type: "string", enum: ["delete", "edit", "keep", "ignore"] },
    reason: { type: "string" },
    new_raw: 可空字符串,
    new_title: 可空字符串,
  },
  required: ["action", "reason", "new_raw", "new_title"],
  additionalProperties: false,
};

export const 编辑Schema: Record<string, unknown> = {
  type: "object",
  properties: {
    new_raw: 可空字符串,
    new_title: 可空字符串,
    reason: { type: "string" },
  },
  required: ["new_raw", "new_title", "reason"],
  additionalProperties: false,
};

const 改写规则 = `- new_raw 是修改后的**完整** Markdown 正文，不是片段或 diff。只改需要改的部分，其余字符（换行、引用块、链接、图片、代码块、表情短代码、@提及）逐字保留。
- 不需要改正文时 new_raw 为 null；不得返回空字符串，也不要添加原文没有的信息、解释或签名。
- new_title 仅在 type 为 topic 且标题需要修改时填写，否则为 null。
- raw_truncated 为 true 时看到的不是完整正文，new_raw 必须为 null。`;

export function 构造审核系统提示词(
  设置: Pick<设置, "reviewCriteria" | "editInstruction" | "llmGenerateEdits">,
): string {
  const 编辑部分 = 设置.llmGenerateEdits
    ? `## 编辑要求
${编辑要求(设置)}

action 为 edit 时同时给出修改后的内容：
${改写规则}`
    : `## 编辑
action 为 edit 时只需标记，不要生成新内容：new_raw 和 new_title 都为 null，用户会另行处理。`;
  return `你是论坛帖子审核助手，帮助作者整理自己在 USCardForum（美卡论坛）发表过的历史内容。每次审核一条帖子，输入是一个 JSON 对象。

## 审核标准
${审核标准(设置)}

## 可选决定
- delete：整帖删除。
- edit：保留帖子，但需要修改正文或话题标题。
- keep：内容没有问题，保留原样。
- ignore：信息不足或无法可靠判断，暂不决定。

${编辑部分}

## 输出
只输出一个 JSON 对象，不要使用 Markdown 代码块，不要附加解释：
{"action": "delete | edit | keep | ignore", "reason": "一句话中文理由", "new_raw": 字符串或 null, "new_title": 字符串或 null}
- action 为 delete、keep、ignore 时，new_raw 和 new_title 必须为 null。
- reason 不要复述帖子中的敏感信息。
- 无法可靠判断时返回 ignore。`;
}

export function 构造审核用户消息(输入: LLM帖子输入): string {
  return `请审核下面这条帖子，按要求输出 JSON：\n${JSON.stringify(输入, null, 2)}`;
}

export function 构造编辑系统提示词(设置: Pick<设置, "reviewCriteria" | "editInstruction">): string {
  return `你是论坛帖子编辑助手，帮助作者按要求修改自己在 USCardForum（美卡论坛）发表过的帖子。每次处理一条帖子，输入是一个 JSON 对象。这条帖子已经确定要保留并编辑。

## 编辑要求
${编辑要求(设置)}

## 审核标准（供理解哪些内容需要修改）
${审核标准(设置)}

## 规则
${改写规则}
- 如果按要求不需要任何修改，new_raw 和 new_title 都返回 null。

## 输出
只输出一个 JSON 对象，不要使用 Markdown 代码块，不要附加解释：
{"new_raw": 字符串或 null, "new_title": 字符串或 null, "reason": "一句话说明改了什么"}`;
}

export function 构造编辑用户消息(输入: LLM帖子输入): string {
  return `请按编辑要求修改下面这条帖子，按要求输出 JSON：\n${JSON.stringify(输入, null, 2)}`;
}

/** 自定义 endpoint 协议：提供给 endpoint 后方的 LLM 或服务开发者。 */
export const 自定义协议提示词 = `你是帖子审核服务。你的 HTTP endpoint 会收到 JSON POST 请求，结构严格如下：
{
  "id": "帖子 ID 字符串",
  "type": "topic 或 post",
  "post_detail": "论坛 GET /posts/:id 返回的完整对象；取不到时为 null",
  "topic_defail": "论坛 GET /t/:topic_id.json 返回的完整话题对象"
}

请根据内容只返回一个 JSON 对象，不要使用 Markdown，不要添加解释：
{
  "id": "原样复制请求中的 id",
  "action": "delete、edit、keep 或 ignore 之一",
  "reason": "可选：一句话理由",
  "new_raw": "可选：action 为 edit 时修改后的完整 Markdown 正文，否则省略或为 null",
  "new_title": "可选：仅 type 为 topic 且需要改标题时填写，否则省略或为 null"
}

规则：
- id 必须是字符串，并与请求 id 完全一致；不得自行生成或转换。
- delete：加入删除队列。
- edit：加入编辑队列；给出 new_raw / new_title 时会保存为该帖的编辑计划。
- keep：标记为保留。
- ignore：本次不作决定，帖子继续留在待定队列。
- new_raw 必须是完整正文，不是片段；除需要修改的部分外逐字保留原文。
- 无法可靠判断时返回 ignore。`;

export interface Agent提示词参数 {
  帖子文件名: string;
  决定文件名: string;
  exportId: string;
  数量: number;
  待定数量: number;
  待编辑数量: number;
  不完整数量: number;
  审核标准: string;
  编辑要求: string;
}

export function 构造Agent提示词(参数: Agent提示词参数): string {
  const 规模 = [
    `共 ${参数.数量} 条`,
    参数.待定数量 ? `${参数.待定数量} 条尚未决定（queue=pending）` : "",
    参数.待编辑数量 ? `${参数.待编辑数量} 条我已决定要编辑（queue=edit）` : "",
    参数.不完整数量 ? `${参数.不完整数量} 条只有摘要（raw_complete=false）` : "",
  ]
    .filter(Boolean)
    .join("，");
  return `# 任务：审核并整理我的论坛历史帖子

你是在本地工作目录中运行的 coding agent。工作目录里有一个由「USCardForum 帖子管理器」导出的文件，请根据下面的标准为每条帖子作出决定，并写出一个结果文件。我会把结果文件导回帖子管理器：导入只会调整队列并保存编辑计划，真正的删除和编辑仍由我在管理器中复核后执行。

- 输入文件：\`${参数.帖子文件名}\`（${规模}）
- 输出文件：\`${参数.决定文件名}\`（写在输入文件旁边）
- 导出 ID：\`${参数.exportId}\`

## 审核标准
${参数.审核标准.trim() || 默认审核标准}

## 编辑要求
${参数.编辑要求.trim() || 默认编辑要求}

## 输入格式
UTF-8 JSON，顶层字段：\`format\`（固定为 "${导出格式}"）、\`version\`、\`export_id\`、\`posts\`。\`posts\` 中每一项：

| 字段 | 说明 |
| --- | --- |
| id | 帖子 ID 字符串，作为主键原样使用 |
| type | \`topic\` 是话题首帖（可以改标题）；\`post\` 是回帖 |
| queue | \`pending\` 尚未决定；\`edit\` 我已决定要编辑，主要需要你写出新内容 |
| url / created_at | 帖子地址和发布时间 |
| topic_id / topic_title / category_id / tags | 所在话题的信息 |
| post_number / reply_to_post_number | 楼层号和所回复的楼层 |
| raw | 帖子 Markdown 原文 |
| raw_complete | \`false\` 表示 raw 只是摘要，不能为它写 new_raw |
| existing_plan | 已有的编辑计划 \`{ new_raw, new_title }\`，可参考或覆盖；没有时为 null |

## 每条帖子的 action
- \`delete\`：整帖删除。
- \`edit\`：保留帖子但修改内容，必须给出 \`new_raw\` 和/或 \`new_title\`（new_title 只能用于 type=topic）。
- \`keep\`：确认保留，不需要修改。
- \`ignore\`：暂不决定，帖子留在原队列。无法可靠判断时使用。

queue=edit 的帖子：按编辑要求给出 edit 和新内容；确实不需要修改时返回 keep；只有审核标准明确要求时才返回 delete。

## 输出格式
\`\`\`json
{
  "format": "${决定格式}",
  "version": ${导出格式版本},
  "export_id": "${参数.exportId}",
  "decisions": [
    { "id": "123", "action": "delete", "reason": "一句话理由" },
    { "id": "456", "action": "edit", "reason": "去掉了具体住址", "new_raw": "修改后的完整 Markdown 正文", "new_title": null },
    { "id": "789", "action": "keep", "reason": "普通讨论，无需处理" }
  ]
}
\`\`\`

规则：
1. \`id\` 必须是输入中出现过的字符串，每个 id 最多出现一次；不处理的帖子可以省略（等同 ignore）。
2. \`new_raw\` 是替换后的**完整**正文，不是 diff 或片段。除需要修改的部分外，换行、引用块、链接、图片、代码块、表情短代码、@提及等全部逐字保留。
3. 不需要改正文时 \`new_raw\` 为 null，不需要改标题时 \`new_title\` 为 null；两者都不能是空字符串。
4. \`raw_complete\` 为 false 的帖子不能给出 new_raw；type=post 的帖子不能给出 new_title。
5. \`reason\` 用一句中文说明依据，便于我复核；不要在 reason 里复述敏感信息。
6. 不要修改输入文件，不要联网，不要编造帖子中没有的内容。

## 建议的工作方式
1. 先用脚本（Python 或 Node.js）读取输入，统计条数、长度分布和 queue 分布；不要一次把整个文件读进上下文。
2. 规则明确、可机械判断的部分写脚本批量处理；需要理解语义的帖子分批阅读后逐条决定，把中间结果保存到文件，避免丢失进度。
3. 写 new_raw 时以 raw 为基础做最小修改，并用脚本对比修改前后，确认只改动了预期的部分。
4. 写一个校验脚本检查输出：JSON 可解析；format、version、export_id 正确；id 都存在且不重复；action 合法；edit 至少有一项新内容；字段类型和上面的规则一致。
5. 完成后汇报：各 action 的数量、几条有代表性的例子，以及你选择 ignore 的帖子数量和原因。`;
}
