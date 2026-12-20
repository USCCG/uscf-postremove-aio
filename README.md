# USCardForum 帖子管理器

一个模块化 userscript，统一管理历史回帖/话题获取、普通/沉浸审核、LLM 自动审核、coding agent 协作、正文与话题标题批量编辑、逐帖/批量删除、发帖拦截和新帖自动记录。

## 开发

```bash
bun install
bun run check
bun run build
```

常用质量命令：

```bash
bun run lint         # ESLint 检查
bun run lint:fix     # 自动修复可修复的 lint 问题
bun run format       # Prettier 格式化
bun run format:check # 只检查格式
bun run typecheck    # TypeScript 类型检查
bun run syntax:check # 用 Bun 解析构建产物但不执行
```

`bun run check` 会依次执行 Prettier、ESLint 和 TypeScript 检查。

- 源码入口：`src/shantie.user.ts`
- 可安装产物：`dist/shantie.user.js`
- `src/` 中按职责拆分模块，由 Bun 运行构建脚本、esbuild 打包为一个 IIFE userscript。
- 不使用 `Bun.build`：当前 Bun 版本会截断中文标识符，可能导致作用域同名冲突。构建后会自动扫描这类回归。

## 界面

论坛页面只显示一个小型“帖子管理”入口。点击后打开同源的独立管理标签页，完整设置、审核、队列和日志都在该页中。

每条待定帖子都可以标记为“编辑”“删除”或“保留”。保留、编辑队列和删除队列中的帖子仍可随时改选；“沉浸审核”每次只显示一条帖子和三个决定按钮。

普通审核和沉浸审核共用审核顺序设置，可以随时切换“从新到旧”或“从旧到新”；选择会保存在当前浏览器中。

LLM、远程 endpoint 或 coding agent 给出的理由会显示在帖子卡片上；带有编辑计划的帖子会显示计划来源。设置页的输入框边输入边保存，后台任务刷新页面时不会丢失正在输入的内容和光标位置。

## 批量编辑

“编辑队列”页按以下顺序决定每条帖子的新内容：

1. **编辑计划**：帖子带有逐帖计划（来自 coding agent 导入、LLM 或手动改写）时，直接使用计划中的正文/标题。执行前会把论坛当前内容与计划生成时看到的内容比对，不一致就标记为编辑失败而不会覆盖。
2. **编辑脚本**：没有计划的字段才运行脚本。

页面顶部的“执行编辑计划”只处理带计划的帖子，不运行脚本，也不需要勾选脚本确认；没有计划的帖子留在队列中。需要脚本处理整个队列时，用下方“用脚本批量编辑”。“预览”在未勾选脚本确认时只预览计划。

任何帖子卡片上的“手动改写”都会打开计划编辑器：读取论坛最新正文，左右对照编辑，并显示逐行差异。保存后帖子进入编辑队列。

编辑队列还可以“用 LLM 生成编辑计划”：使用设置页的 OpenAI 兼容接口，按“编辑要求”为队列中还没有计划的帖子写出新内容，只保存为计划，不直接修改论坛。

脚本接受两个参数，返回字符串作为新内容，返回 `null` 表示保持原样（返回 `undefined` 或空字符串会报错，避免忘写 return 或误清空）：

```js
(orig_post_full_json, ctx) => {
  const 原文 = String(orig_post_full_json.raw ?? "");
  if (!原文.includes("旧内容")) return null;
  return 原文.replaceAll("旧内容", "新内容");
};
```

`ctx` 包含 `record`（本地记录副本）、`plan`（该帖的编辑计划或 null）、`topic`（话题首帖时为完整话题 JSON，否则为 null）和 `is_topic`。话题标题函数仅对话题首帖运行：

```js
(orig_topic_full_json, ctx) => {
  const 原标题 = String(orig_topic_full_json.title ?? "");
  return 原标题.replaceAll("旧标题", "新标题");
};
```

脚本会为每条待编辑帖子获取 `/posts/:id` 的完整对象，并把新正文通过 `PUT /posts/:id` 提交。表单字段按照浏览器 HAR 构造：`post[raw]`、`post[topic_id]`、`post[edit_reason]`、`post[locale]`，并将 `post[original_text]` 固定为空字符串。`post[edit_reason]` 使用页面上的“编辑原因”（可留空），会显示在论坛的编辑历史中。

对于话题首帖，还会获取 `/t/:topic_id.json`，并通过 `PUT /t/:slug/:topic_id` 提交标题、原始标题、标签和分类。两个默认脚本都位于 `src/默认编辑脚本.js`，默认保持原内容不变。预览可以指定任意帖子 ID 或逐条“预览下一条”，显示逐行差异以及正文/标题分别来自计划还是脚本。

这是一个刻意开放的高级接口：粘贴的代码与 userscript 拥有相同页面权限。只运行你自己编写或完整审阅过的脚本。

## Coding agent 协作

“Agent 协作”页可以把待决帖子交给 Claude Code、Codex 等本地 coding agent 处理：

1. 选择导出范围（待定、待编辑或两者）和数量，点击“导出并生成提示词”。同步得到的回帖只有摘要，默认会先逐条请求 `/posts/:id` 补全完整正文并缓存，之后的导出不再重复请求。
2. 把下载的 `shantie-<时间>-posts.json` 放进一个空文件夹，在该文件夹中启动 coding agent，发送页面上生成的提示词。提示词包含输入/输出格式、页面上填写的“审核标准”和“编辑要求”、校验规则和建议的工作方式，并会随标准的修改实时更新。
3. agent 写出 `shantie-<时间>-decisions.json` 后，在同一页选择文件或粘贴内容，先解析预览再应用。

决定文件格式：

```json
{
  "format": "shantie-agent-decisions",
  "version": 1,
  "export_id": "与导出文件一致",
  "decisions": [
    { "id": "123", "action": "delete", "reason": "一句话理由" },
    { "id": "456", "action": "edit", "reason": "…", "new_raw": "完整的新正文", "new_title": null },
    { "id": "789", "action": "keep", "reason": "…" }
  ]
}
```

导入会逐条校验：id 必须存在且不重复，action 合法，`new_raw` 不能为空，回帖不接受 `new_title`。本地只有摘要的帖子也接受 `new_raw`（会整体替换论坛正文），预览中会提示数量。默认只修改仍处于待定/待编辑的帖子，避免覆盖导出后作出的人工决定；已删除的帖子始终不会被修改。导入只调整队列并保存编辑计划，删除和编辑仍需在对应页面手动开始。

## 获取历史内容

“获取帖子”页可以选择仅回帖、仅话题或两者都获取。回帖使用 Discourse user action `reply (5)`，话题使用 `new_topic (4)`。本站的话题动态只返回 `topic_id`，不返回首帖 `post_id`，因此脚本会继续读取每个 `/t/:topic_id.json`，解析真正的首帖后放入统一队列。话题因此可以使用同一套编辑、删除和保留操作。

获取结果可以仅把新记录放入待定（保留已有决定）、把所有命中记录重新放回待定，或直接加入编辑队列。后两项是明确的批量重排操作。需要重新审核旧话题时选择“仅话题 + 命中记录全部重新进入待定”；需要批量修改旧话题时选择“仅话题 + 命中记录全部加入编辑队列”。

同步完成后会分别显示接口实际读取数、本地 ID 范围与去重后的命中数，以及命中记录最终所在的队列。已保存的最小/最大 `post_id` 会醒目提示，也可一键清空，避免把本地筛选后的数量误认为 API 只返回了少量记录。

## LLM 自动审核

“设置”页可以把待定帖子按所选顺序逐条交给 LLM 判断，结果只负责移动队列：`delete`、`edit`、`keep` 分别移入删除队列、编辑队列和保留列表，`ignore` 留在待定队列。审核期间你手动改过的帖子不会被覆盖。审核标准与 coding agent 提示词共用。

### OpenAI 兼容接口（默认）

- **Base URL**：例如 `https://api.openai.com/v1`、`http://localhost:11434/v1`；只填域名时自动补 `/v1`。也可以直接填写完整的 `…/chat/completions` 或 `…/responses` 地址（可带 query，适用于 Azure）。
- **接口类型**：Chat Completions 或 Responses API。
- **输出格式**：`json_schema` 结构化输出（strict）、`json_object` JSON 模式，或不限制并从文本中解析（兼容会输出 `<think>` 块或代码围栏的模型）。
- **API key**：以 `Authorization: Bearer` 发送；保存在 userscript 管理器的存储中，不写入设置和导出文件。本地模型可以留空。
- **额外请求头 / 请求参数**：JSON 对象，分别合并进请求头和请求体，例如 `{"max_completion_tokens": 4096, "reasoning_effort": "low"}`。请求头的值中可以写 `{{API_KEY}}` 代入已保存的 key（此时不再发送默认的 Bearer 头），例如 Azure 的 `{"api-key": "{{API_KEY}}"}`。
- **temperature**、正文最大字符数（超出时截断发送，且不接受模型改写）。
- 勾选“让模型同时写出新正文/标题”后，判定为 `edit` 的帖子会附带编辑计划。

模型输出 `{"action", "reason", "new_raw", "new_title"}`。429 会按 `Retry-After` / `Retry-After-Ms` 等待或指数退避并自动重试，不计入失败次数；401/403/404 和额度不足属于配置错误，无论失败策略如何都会立即停止。“测试第一条”会对第一条待定帖子发送一次真实请求并显示解析结果和原始输出，不改变队列；“查看发送给模型的系统提示词”可以检查完整提示词。

### 自定义 endpoint 协议

旧版本已经配置过 endpoint 的用户会自动保持这一模式。请求结构固定为：

```ts
{
  id: string;
  type: "topic" | "post";
  post_detail: object | null;
  topic_defail: object;
}
```

`topic_defail` 保留协议中约定的拼写。endpoint 必须返回：

```ts
{
  id: string;
  action: "delete" | "edit" | "keep" | "ignore";
  reason?: string;
  new_raw?: string | null; // action 为 edit 时可附带完整新正文
  new_title?: string | null; // 仅话题首帖
}
```

响应中的 `id` 必须是字符串，并与请求完全一致；否则视为请求失败。

两种模式共用请求顺序、并发数（1～8）、每帖间隔、超时、重试次数和四种失败策略。任意域名通过 userscript 的 `GM_xmlhttpRequest` 请求（不携带 Cookie），因此安装或更新脚本时会申请 `@connect *` 权限。服务会收到帖子内容，只能配置你信任的服务。

## 使用 GitHub App bot 推送

本项目默认阻止普通 `git push`，避免 credential helper 意外使用个人 GitHub 账号。推送时由本地脚本为 GitHub App 生成短期 installation token；token 不会写入 remote URL 或 Git credential helper。`bot:setup` 还会把本仓库的本地 commit 身份设置为 GitHub App bot，避免作者和提交者元数据泄露个人身份。

首次设置：

1. 创建或复用一个 GitHub App，并为目标仓库授予 **Contents: Read and write** 权限。
2. 把 App 安装到目标仓库，下载私钥并保存为项目根目录的 `.secret`。
3. 复制 `.env.example` 为 `.env`，填写 App ID 和 `owner/repository`。
4. 限制私钥权限并启用仓库 hook：

```bash
chmod 600 .secret
bun run bot:setup
```

之后照常创建本地 commit，但推送必须使用：

```bash
bun run bot:push
```

需要传递 Git push 选项时，可追加在命令后，例如 `bun run bot:push -- --dry-run`。`.env`、`.secret` 和 PEM 私钥都已被 `.gitignore` 排除。

`bun run privacy:check` 会扫描所有 Git 跟踪文件和当前分支的完整 commit 历史，拒绝私钥、GitHub token、凭据 URL、个人主目录和 Gmail 地址。其他邮箱域名可以使用；如果邮箱以 `users.noreply.github.com` 结尾，则姓名和邮箱身份必须属于 `wlf-bot`。该检查同时在 `bun run check`、pre-push hook 和 GitHub Actions 中执行。

## 自动构建

`.github/workflows/build.yml` 会在 `master`/`main` push、Pull Request 和手动触发时：

1. 通过锁文件安装依赖；
2. 执行 Prettier、ESLint 和 TypeScript 检查；
3. 构建 `dist/shantie.user.js`；
4. 验证仓库中的构建产物没有过期，并上传为 Actions artifact。

使用 `v` 开头的 tag（例如 `v1.0.2`）推送后，工作流会在上述检查全部通过后创建同名 GitHub Release，并把 `dist/shantie.user.js` 作为 Release asset 上传。

```bash
git tag v1.0.2
bun run bot:push -- --follow-tags
```
