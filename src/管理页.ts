import {
  导出待决帖子,
  生成导出提示词,
  范围状态,
  解析决定文件,
  应用导入,
  type 导出信息,
  type 导入预览,
} from "./Agent协作";
import { 密钥占位符, 解析OpenAI目标 } from "./OpenAI接口";
import { 默认设置, 脚本名称 } from "./常量";
import { 删帖器 } from "./删帖器";
import { 计划有内容 } from "./决定";
import { 折叠差异, 行差异 } from "./差异";
import { 编辑器, 编译编辑脚本, 预览编辑, type 编辑脚本组 } from "./编辑器";
import { API密钥存储位置, 保存API密钥, 读取API密钥, 遮蔽密钥 } from "./密钥";
import { 保存设置, 读取设置 } from "./设置";
import {
  保存完整内容,
  保存帖子,
  修改帖子,
  写日志,
  更新帖子状态,
  监听数据变化,
  读取单个帖子,
  读取帖子,
  读取日志,
} from "./存储";
import { 同步所有帖子 } from "./帖子同步";
import { 获取帖子JSON, 获取话题JSON, 话题编号 } from "./论坛接口";
import { 构造审核系统提示词 } from "./提示词";
import type { 内容来源, 审核顺序, 同步目标, 同步类型, 帖子记录, 帖子状态, 日志记录, 编辑计划, 设置 } from "./类型";
import { 提取错误, 解析帖子编号, 转义HTML } from "./工具";
import { 排序帖子, 远程审核器, 远程审核提示词 } from "./远程审核";

type 页签 = "review" | "focus" | "decided" | "edit" | "delete" | "agent" | "sync" | "logs" | "settings";

interface 页面数据 {
  全部: 帖子记录[];
  待定: 帖子记录[];
  已处理: 帖子记录[];
  待编辑: 帖子记录[];
  编辑失败: 帖子记录[];
  待删除: 帖子记录[];
  失败: 帖子记录[];
  日志: 日志记录[];
  设置: 设置;
}

interface 预览视图 {
  id: number;
  原文: string;
  新文: string;
  正文来源: 内容来源;
  原标题?: string;
  新标题?: string;
  标题来源?: 内容来源;
}

interface 计划编辑状态 {
  id: number;
  加载中: boolean;
  是话题: boolean;
  原文: string;
  新文: string;
  原标题: string;
  新标题: string;
  旧计划?: 编辑计划;
  冲突: boolean;
}

interface 焦点信息 {
  id: string;
  起点: number | null;
  终点: number | null;
  滚动: number;
}

export function 启动管理页(用户名: string): void {
  document.title = `${脚本名称} · ${用户名}`;
  document.body.innerHTML = `<main id="shantie-manager"><div class="loading">正在载入帖子数据……</div></main>`;
  const 根 = document.querySelector<HTMLElement>("#shantie-manager")!;
  const 样式 = document.createElement("style");
  样式.textContent = 管理页样式;
  document.head.append(样式);

  const 最近导出存储键 = `shantie-v3-last-export:${用户名}`;
  let 当前页签: 页签 = "review";
  let 审核页码 = 1;
  let 已处理页码 = 1;
  const 每页审核数 = 40;
  let 运行状态 = "就绪";
  let 渲染序号 = 0;
  let 编辑预览内容: 预览视图 | null = null;
  let 计划编辑: 计划编辑状态 | null = null;
  let 已确认脚本 = false;
  let 测试输出: string | null = null;
  let 同步控制器: AbortController | null = null;
  let 导出控制器: AbortController | null = null;
  let 最近导出: 导出信息 | null = 读取最近导出();
  let 最近导出内容: string | null = null;
  let 导入来源文本 = "";
  let 导入来源名 = "";
  let 导入预览内容: 导入预览 | null = null;
  let 导入允许覆盖 = false;
  let 刷新定时器: number | null = null;
  /** 尚未保存的输入：全量重绘时用它恢复，避免后台任务刷新页面时丢失正在输入的内容。 */
  const 草稿 = new Map<string, string>();
  const 展开的详情 = new Set<string>();

  const 状态回调 = (消息: string): void => {
    运行状态 = 消息;
    void 渲染();
  };
  const 删帖器实例 = new 删帖器(用户名, 状态回调);
  const 编辑器实例 = new 编辑器(用户名, 状态回调);
  const 远程审核器实例 = new 远程审核器(用户名, 状态回调);

  监听数据变化(() => {
    if (刷新定时器 !== null) window.clearTimeout(刷新定时器);
    刷新定时器 = window.setTimeout(() => void 渲染(), 80);
  });
  根.addEventListener("click", (event) => void 处理点击(event));
  根.addEventListener("change", (event) => void 处理变更(event));
  根.addEventListener("input", 处理输入);
  // toggle 事件不冒泡，只能在捕获阶段监听。
  根.addEventListener(
    "toggle",
    (event) => {
      const 元素 = event.target;
      if (!(元素 instanceof HTMLDetailsElement) || !元素.id) return;
      if (元素.open) 展开的详情.add(元素.id);
      else 展开的详情.delete(元素.id);
    },
    true,
  );
  void 渲染();

  async function 渲染(): Promise<void> {
    const 序号 = ++渲染序号;
    const [全部, 日志] = await Promise.all([
      读取帖子(用户名),
      ["edit", "delete", "logs"].includes(当前页签) ? 读取日志(用户名) : Promise.resolve([]),
    ]);
    // 较早发起的渲染晚于新渲染完成时，丢弃旧结果。
    if (序号 !== 渲染序号) return;
    const 设置 = 读取设置();
    const 分组 = (状态: 帖子状态): 帖子记录[] => 全部.filter((帖子) => 帖子.status === 状态);
    const 数据: 页面数据 = {
      全部,
      待定: 排序帖子(分组("待定"), 设置.reviewOrder),
      已处理: 全部
        .filter((帖子) => 帖子.status === "保留" || 帖子.status === "已编辑")
        .sort((左, 右) => 右.updatedAt - 左.updatedAt),
      待编辑: 分组("待编辑"),
      编辑失败: 分组("编辑失败"),
      待删除: 分组("待删除"),
      失败: 分组("失败"),
      日志,
      设置,
    };
    const 焦点 = 记录焦点();
    根.innerHTML = `
      <header class="topbar">
        <div><h1>${转义HTML(脚本名称)}</h1><p>${转义HTML(用户名)} · 已记录 ${全部.length} 条 · ${转义HTML(运行状态)}</p></div>
        <a class="forum-link" href="/" target="_blank" rel="noopener">返回论坛 ↗</a>
      </header>
      <nav class="tabs">
        ${页签按钮("review", `待定审核 <b>${数据.待定.length}</b>`)}
        ${页签按钮("focus", `沉浸审核 <b>${数据.待定.length}</b>`)}
        ${页签按钮("decided", `已处理 <b>${数据.已处理.length}</b>`)}
        ${页签按钮("edit", `编辑队列 <b>${数据.待编辑.length}</b>`)}
        ${页签按钮("delete", `删帖队列 <b>${数据.待删除.length}</b>`)}
        ${页签按钮("agent", "Agent 协作")}
        ${页签按钮("sync", "获取帖子")}
        ${页签按钮("logs", "日志")}
        ${页签按钮("settings", `设置${设置.blockPosting ? " · 已拦截发帖" : ""}`)}
      </nav>
      <section class="content">${渲染页签(数据)}</section>`;
    恢复焦点(焦点);
    准备帖子HTML();
  }

  function 记录焦点(): 焦点信息 | null {
    const 元素 = document.activeElement;
    if (!(元素 instanceof HTMLElement) || !元素.id || !根.contains(元素)) return null;
    const 信息: 焦点信息 = { id: 元素.id, 起点: null, 终点: null, 滚动: 0 };
    if (元素 instanceof HTMLInputElement || 元素 instanceof HTMLTextAreaElement) {
      try {
        信息.起点 = 元素.selectionStart;
        信息.终点 = 元素.selectionEnd;
      } catch {
        /* number 等输入框不支持选区。 */
      }
      if (元素 instanceof HTMLTextAreaElement) 信息.滚动 = 元素.scrollTop;
    }
    return 信息;
  }

  function 恢复焦点(信息: 焦点信息 | null): void {
    if (!信息) return;
    const 元素 = document.getElementById(信息.id);
    if (!元素 || !根.contains(元素)) return;
    元素.focus({ preventScroll: true });
    if ((元素 instanceof HTMLInputElement || 元素 instanceof HTMLTextAreaElement) && 信息.起点 !== null) {
      try {
        元素.setSelectionRange(信息.起点, 信息.终点 ?? 信息.起点);
      } catch {
        /* 同上。 */
      }
    }
    if (元素 instanceof HTMLTextAreaElement) 元素.scrollTop = 信息.滚动;
  }

  function 页签按钮(页签: 页签, 文案: string): string {
    return `<button class="tab ${当前页签 === 页签 ? "active" : ""}" data-tab="${页签}">${文案}</button>`;
  }

  function 渲染页签(数据: 页面数据): string {
    if (当前页签 === "review") return 渲染审核(数据.待定, 数据.设置.reviewOrder);
    if (当前页签 === "focus") return 渲染沉浸审核(数据.待定, 数据.设置.reviewOrder);
    if (当前页签 === "decided") return 渲染已处理(数据.已处理);
    if (当前页签 === "edit") return 渲染编辑(数据);
    if (当前页签 === "delete") return 渲染删帖(数据);
    if (当前页签 === "agent") return 渲染Agent(数据);
    if (当前页签 === "sync") return 渲染同步(数据.设置);
    if (当前页签 === "logs") return 渲染日志(数据.日志);
    return 渲染设置(数据);
  }

  function 草稿值(id: string, 默认值: string): string {
    return 草稿.get(id) ?? 默认值;
  }

  function 选项(值: string, 当前值: string, 文案: string): string {
    return `<option value="${转义HTML(值)}" ${值 === 当前值 ? "selected" : ""}>${转义HTML(文案)}</option>`;
  }

  function 详情(id: string, 摘要: string, 内容: string, 类名 = ""): string {
    return `<details id="${id}" class="${类名}" ${展开的详情.has(id) ? "open" : ""}><summary>${摘要}</summary>${内容}</details>`;
  }

  function 渲染审核(帖子: 帖子记录[], 顺序: 审核顺序): string {
    const 总页数 = Math.max(1, Math.ceil(帖子.length / 每页审核数));
    审核页码 = Math.min(审核页码, 总页数);
    const 起始 = (审核页码 - 1) * 每页审核数;
    const 本页帖子 = 帖子.slice(起始, 起始 + 每页审核数);
    const 分页 = 帖子.length
      ? `<div class="pagination"><button data-action="review-prev" ${审核页码 <= 1 ? "disabled" : ""}>上一页</button><span>第 ${审核页码} / ${总页数} 页 · 共 ${帖子.length} 条</span><button data-action="review-next" ${审核页码 >= 总页数 ? "disabled" : ""}>下一页</button></div>`
      : "";
    const 待定内容 = 帖子.length
      ? `${分页}<div class="post-list">${本页帖子.map((项) => 帖子卡片(项)).join("")}</div>${分页}`
      : 空状态("没有待定帖子", "可以去“获取帖子”同步历史帖。之后的新发帖也会自动进入这里。");
    return `<div class="section-head"><div><h2>待定审核</h2><p>当前${顺序}；没有发布时间时使用 post_id 排序。帖子很多时可以用“Agent 协作”导出给 coding agent，或在设置页使用 LLM 自动审核。</p></div>${渲染审核顺序选择(顺序)}</div>${待定内容}`;
  }

  function 渲染已处理(帖子: 帖子记录[]): string {
    const 总页数 = Math.max(1, Math.ceil(帖子.length / 每页审核数));
    已处理页码 = Math.min(已处理页码, 总页数);
    const 起始 = (已处理页码 - 1) * 每页审核数;
    const 本页帖子 = 帖子.slice(起始, 起始 + 每页审核数);
    const 分页 = 帖子.length
      ? `<div class="pagination"><button data-action="decided-prev" ${已处理页码 <= 1 ? "disabled" : ""}>上一页</button><span>第 ${已处理页码} / ${总页数} 页 · 共 ${帖子.length} 条</span><button data-action="decided-next" ${已处理页码 >= 总页数 ? "disabled" : ""}>下一页</button></div>`
      : "";
    const 内容 = 帖子.length
      ? `${分页}<div class="post-list">${本页帖子.map((项) => 帖子卡片(项)).join("")}</div>${分页}`
      : 空状态("还没有已处理帖子", "审核时选择保留，或成功编辑后，帖子会出现在这里。");
    return `<div class="section-head"><div><h2>已处理帖子</h2><p>保留和已编辑的帖子都可重新选择编辑、删除或保留。</p></div></div>${内容}`;
  }

  function 渲染沉浸审核(帖子: 帖子记录[], 顺序: 审核顺序): string {
    const 当前帖子 = 帖子[0];
    if (!当前帖子)
      return `<div class="focus-shell">${空状态("待定队列已经审核完", "可以去“获取帖子”同步历史帖，或返回普通审核页查看保留项目。")}</div>`;
    return `<div class="focus-shell">
      <div class="section-head"><div><h2>沉浸审核</h2><p>一次只处理一条；作出决定后按${顺序}显示下一条。还剩 ${帖子.length} 条。</p></div>${渲染审核顺序选择(顺序)}</div>
      <article class="post-card focus-card">
        <div class="post-meta"><a href="${转义HTML(当前帖子.postUrl || `/posts/${当前帖子.id}`)}" target="_blank" rel="noopener">#${当前帖子.id}</a><span>${转义HTML(当前帖子.topicTitle)}</span><time>${当前帖子.createdAt ? new Date(当前帖子.createdAt).toLocaleString() : ""}</time></div>
        ${渲染帖子正文(当前帖子)}
        ${渲染备注(当前帖子)}
        <div class="focus-actions">
          <button class="edit" data-decision="待编辑" data-id="${当前帖子.id}">编辑</button>
          <button class="danger" data-decision="待删除" data-id="${当前帖子.id}">删除</button>
          <button class="keep" data-decision="保留" data-id="${当前帖子.id}">保留</button>
        </div>
      </article>
    </div>`;
  }

  function 渲染编辑(数据: 页面数据): string {
    const { 待编辑: 队列, 编辑失败: 失败, 日志, 设置 } = 数据;
    const 有计划 = 队列.filter((帖子) => 计划有内容(帖子.editPlan)).length;
    const 待生成 = 设置.llmOverwritePlans ? 队列.length : 队列.length - 有计划;
    const 远程忙 = 远程审核器实例.运行中;
    const 模型说明 = 设置.openaiModel.trim()
      ? `当前模型 <code>${转义HTML(设置.openaiModel)}</code>`
      : `<span class="error-text">尚未配置模型，请先在设置页填写 OpenAI 兼容接口</span>`;
    const 编辑中 = 编辑器实例.运行中;
    return `${渲染计划编辑器()}
    <article class="card editor-card run-card">
      <h2>执行编辑</h2>
      <p>编辑队列 ${队列.length} 条：<b>${有计划}</b> 条有编辑计划（来自 coding agent、LLM 或手动改写），${队列.length - 有计划} 条没有。</p>
      <p class="muted">“执行编辑计划”只把计划中的新正文/标题提交到论坛，不运行脚本，也不需要勾选脚本确认；没有计划的帖子留在队列中不动。计划基于完整正文生成时，会先确认论坛上的内容在此之后没有被改过。可以先点“预览”核对差异。</p>
      <div class="actions"><button class="edit" data-action="start-plan-edit" ${编辑中 || !有计划 ? "disabled" : ""}>执行 ${有计划} 条编辑计划</button><button data-action="preview-edit">预览</button><button data-action="preview-next" ${队列.length ? "" : "disabled"}>预览下一条</button><button data-action="stop-edit" ${编辑中 ? "" : "disabled"}>停止</button></div>
      ${渲染编辑预览()}
    </article>
    <article class="card editor-card">
      <h2>用脚本批量编辑</h2>
      <p>处理整个编辑队列：帖子有编辑计划时仍优先使用计划，没有计划的字段运行下面的脚本。只想执行计划时不需要这里，用上方“执行编辑计划”。</p>
      <p class="warning">高级功能：脚本会在已登录论坛页面的权限下运行。不要粘贴来源不可信的脚本。返回字符串作为新内容，返回 null 表示保持原样。</p>
      <label class="script-label">正文脚本 <code>(orig_post_full_json, ctx) =&gt; string | null</code>：第一个参数是 GET /posts/:id 的完整帖子 JSON；ctx 含 record（本地记录）、plan、topic（仅话题首帖）、is_topic。</label>
      <textarea id="edit-script" data-draft class="code-editor" spellcheck="false">${转义HTML(草稿值("edit-script", 设置.editScript))}</textarea>
      <label class="script-label">话题标题脚本 <code>(orig_topic_full_json, ctx) =&gt; string | null</code>：参数是 GET /t/:topic_id.json 的完整话题 JSON；仅话题首帖执行。</label>
      <textarea id="topic-title-script" data-draft class="code-editor title-editor" spellcheck="false">${转义HTML(草稿值("topic-title-script", 设置.topicTitleScript))}</textarea>
      <div class="form-row edit-form">
        <label>每帖间隔（ms）<input id="edit-delay" type="number" min="500" data-setting="editDelayMs" value="${设置.editDelayMs}"></label>
        <label>编辑原因（显示在论坛编辑历史中，可留空）<input id="edit-reason" type="text" data-setting="editReason" value="${转义HTML(设置.editReason)}"></label>
        <label>预览帖子 ID（留空为队列第一条）<input id="preview-id" type="text" inputmode="numeric" data-draft value="${转义HTML(草稿值("preview-id", ""))}"></label>
      </div>
      <label class="danger-confirm"><input id="edit-confirm" type="checkbox" ${已确认脚本 ? "checked" : ""}> 我确认已经阅读脚本，并允许它在论坛页面环境中执行</label>
      <div class="actions"><button data-action="save-edit-script">保存脚本</button><button class="edit" data-action="start-edit" ${编辑中 ? "disabled" : ""}>用脚本编辑全部 ${队列.length} 条</button><button data-action="stop-edit" ${编辑中 ? "" : "disabled"}>停止</button></div>
      <p class="muted">勾选上方确认后，“预览”也会运行脚本；不勾选时只预览编辑计划。</p>
    </article>
    <article class="card editor-card">
      <h2>用 LLM 生成编辑计划</h2>
      <p>使用设置页的 OpenAI 兼容接口（${模型说明}），按“编辑要求”为编辑队列中的帖子逐条写出新正文/标题，保存为编辑计划；<b>不会直接修改论坛</b>。生成后可在下方逐条“查看/修改计划”或预览差异，再点“执行编辑计划”。并发、限流和失败策略沿用设置页的远程审核配置。</p>
      <label class="script-label">编辑要求（同时写入 coding agent 提示词）</label>
      <textarea id="edit-instruction" class="criteria" data-setting="editInstruction" placeholder="例如：删除帖子中的具体城市、雇主名称和推荐链接，其余内容保持不变。">${转义HTML(设置.editInstruction)}</textarea>
      <label class="inline-check"><input id="llm-overwrite" type="checkbox" data-setting="llmOverwritePlans" data-rerender ${设置.llmOverwritePlans ? "checked" : ""}> 覆盖已有的编辑计划</label>
      <div class="actions"><button class="primary" data-action="start-llm-plan" ${远程忙 || !待生成 ? "disabled" : ""}>为 ${待生成} 条生成编辑计划</button><button data-action="stop-remote-review" ${远程审核器实例.任务 === "编辑计划" ? "" : "disabled"}>停止</button></div>
    </article>
    <div class="section-head secondary"><div><h2>待编辑 ${队列.length} 条</h2><p>失败 ${失败.length} 条。正文请求使用 HAR 中的表单字段，post[original_text] 固定为空；话题标题使用独立 JSON 请求。</p></div></div>
    <div class="compact-list">${
      [...失败, ...队列]
        .slice(0, 100)
        .map((项) => 帖子卡片(项))
        .join("") || 空状态("编辑队列为空", "在普通审核或沉浸审核中选择“编辑”。")
    }</div>
    <div class="section-head secondary"><div><h2>编辑日志</h2><p>最近 50 条。</p></div></div>${渲染日志列表(日志.slice(0, 50))}`;
  }

  function 渲染编辑预览(): string {
    if (!编辑预览内容) return `<p class="muted">点击“预览”后，这里会显示逐行差异和完整内容，不会修改论坛帖子。</p>`;
    const 预览 = 编辑预览内容;
    const 标题部分 =
      预览.原标题 === undefined
        ? ""
        : `<p class="title-change"><b>标题（来自${预览.标题来源 ?? "脚本"}）</b>${
            预览.原标题 === 预览.新标题
              ? `${转义HTML(预览.原标题)}（不变）`
              : `<del>${转义HTML(预览.原标题)}</del> → <ins>${转义HTML(预览.新标题 ?? "")}</ins>`
          }</p>`;
    return `<div class="preview-box">
      <h3>预览 #${预览.id} · 正文来自${预览.正文来源}${预览.原文 === 预览.新文 ? " · 正文不变" : ""}</h3>
      ${标题部分}
      ${渲染差异(预览.原文, 预览.新文)}
      ${详情("preview-full", "并排查看完整原文和新正文", `<div class="preview-grid"><div><h3>原文</h3><pre>${转义HTML(预览.原文)}</pre></div><div><h3>新正文</h3><pre>${转义HTML(预览.新文)}</pre></div></div>`)}
    </div>`;
  }

  function 渲染计划编辑器(): string {
    const 状态 = 计划编辑;
    if (!状态) return "";
    if (状态.加载中)
      return `<article class="card editor-card plan-card"><h2>编辑计划 · #${状态.id}</h2><p>正在读取论坛上的最新内容……</p></article>`;
    const 新文 = 草稿值("plan-raw", 状态.新文);
    const 新标题 = 草稿值("plan-title", 状态.新标题);
    const 旧计划说明 = 状态.旧计划
      ? `已有计划来自${状态.旧计划.source}（${new Date(状态.旧计划.createdAt).toLocaleString()}）。`
      : "这条帖子还没有编辑计划。";
    return `<article class="card editor-card plan-card">
      <div class="section-head"><div><h2>编辑计划 · #${状态.id}</h2><p>${旧计划说明}保存后帖子进入编辑队列；执行批量编辑时直接使用这里的内容，不再运行脚本。</p></div><button data-action="close-plan">关闭</button></div>
      ${状态.冲突 ? `<p class="warning">已有计划基于旧版本的论坛内容，论坛上的内容在那之后已经变化。请对照下方“论坛当前正文”确认；保存后将以当前论坛内容为基准。</p>` : ""}
      ${状态.是话题 ? `<label class="script-label">话题标题（论坛当前：${转义HTML(状态.原标题)}）</label><input id="plan-title" type="text" data-draft value="${转义HTML(新标题)}">` : ""}
      <div class="preview-grid"><div><h3>论坛当前正文</h3><pre class="plan-original">${转义HTML(状态.原文)}</pre></div><div><h3>计划正文（可编辑）</h3><textarea id="plan-raw" data-draft class="code-editor plan-editor" spellcheck="false">${转义HTML(新文)}</textarea></div></div>
      <div class="actions"><button class="edit" data-action="save-plan">保存计划并加入编辑队列</button><button data-action="refresh-plan-diff">刷新差异</button><button data-action="clear-plan" ${状态.旧计划 ? "" : "disabled"}>清除计划</button></div>
      <h3>差异</h3>${渲染差异(状态.原文, 新文)}
    </article>`;
  }

  function 渲染差异(旧文本: string, 新文本: string): string {
    if (旧文本 === 新文本) return `<p class="muted">没有差异。</p>`;
    const 差异 = 行差异(旧文本, 新文本);
    if (!差异) return `<p class="muted">内容过长，未计算逐行差异；请展开完整内容对照。</p>`;
    const 行 = 折叠差异(差异).map((项) => {
      if (项.类型 === "省略") return `<span class="fold">⋯ ${项.数量} 行相同 ⋯</span>`;
      const 类名 = 项.类型 === "增" ? "add" : 项.类型 === "删" ? "del" : "same";
      const 前缀 = 项.类型 === "增" ? "+ " : 项.类型 === "删" ? "- " : "  ";
      return `<span class="${类名}">${前缀}${转义HTML(项.文本)}</span>`;
    });
    return `<pre class="diff">${行.join("")}</pre>`;
  }

  function 渲染删帖(数据: 页面数据): string {
    const { 待删除: 队列, 失败, 日志, 设置 } = 数据;
    return `<div class="grid two">
      <article class="card"><h2>加入删帖队列</h2><textarea id="manual-ids" data-draft placeholder="123456, 123457">${转义HTML(草稿值("manual-ids", ""))}</textarea><button class="primary" data-action="add-ids">加入待删除</button></article>
      <article class="card"><h2>删帖执行</h2>
        <div class="segmented"><label><input type="radio" name="delete-mode" value="逐帖" ${设置.deleteMode === "逐帖" ? "checked" : ""}>逐帖</label><label><input type="radio" name="delete-mode" value="批量" ${设置.deleteMode === "批量" ? "checked" : ""}>批量</label></div>
        <div class="form-row"><label>逐帖间隔 <input id="single-delay" type="number" min="5000" data-setting="singleDelayMs" value="${设置.singleDelayMs}"></label><label>批量大小 <input id="batch-size" type="number" min="2" max="100" data-setting="batchSize" value="${设置.batchSize}"></label><label>批次间隔 <input id="batch-delay" type="number" min="1000" data-setting="batchDelayMs" value="${设置.batchDelayMs}"></label></div>
        <div class="actions"><button class="danger" data-action="start-delete">开始删除</button><button data-action="stop-delete">停止</button></div>
      </article></div>
      <div class="section-head"><div><h2>待删除 ${队列.length} 条</h2><p>失败 ${失败.length} 条。批量失败时会自动二分定位。</p></div></div>
      <div class="compact-list">${
        [...失败, ...队列]
          .slice(0, 100)
          .map((项) => 帖子卡片(项))
          .join("") || 空状态("队列为空", "在审核页选择删除，或手动输入 ID。")
      }</div>
      <div class="section-head secondary"><div><h2>删帖日志</h2><p>最近 50 条；“日志”页保留更多。</p></div></div>${渲染日志列表(日志.slice(0, 50))}`;
  }

  function 渲染Agent(数据: 页面数据): string {
    const 设置 = 数据.设置;
    let 候选 = 排序帖子(
      数据.全部.filter((帖子) => 范围状态(设置.exportScope).includes(帖子.status)),
      设置.reviewOrder,
    );
    if (设置.exportLimit > 0) 候选 = 候选.slice(0, 设置.exportLimit);
    const 缺正文 = 候选.filter((帖子) => !帖子.fullFetchedAt).length;
    const 导出中 = 导出控制器 !== null;
    return `<div class="settings-stack">
      <article class="card narrow">
        <h2>导出待决帖子给 coding agent</h2>
        <p>把帖子导出为 JSON，并生成一份提示词交给 Claude Code、Codex 等 coding agent。agent 写出决定文件后在下方导入：导入只会调整队列、保存逐帖的编辑计划，真正的删除和编辑仍需你在对应页面复核后执行。</p>
        <div class="form-row agent-form">
          <label>导出范围<select id="export-scope" data-setting="exportScope" data-rerender>${选项("待定", 设置.exportScope, `待定（${数据.待定.length}）`)}${选项("待编辑", 设置.exportScope, `待编辑（${数据.待编辑.length}，只需写新内容）`)}${选项("待定和待编辑", 设置.exportScope, `待定和待编辑（${数据.待定.length + 数据.待编辑.length}）`)}</select></label>
          <label>最多导出条数（0 为全部）<input id="export-limit" type="number" min="0" data-setting="exportLimit" value="${设置.exportLimit}"></label>
          <label>补全正文请求间隔（ms）<input id="export-delay" type="number" min="0" data-setting="fetchDelayMs" value="${设置.fetchDelayMs}"></label>
        </div>
        <label class="inline-check"><input id="export-full" type="checkbox" data-setting="exportFetchFull" data-rerender ${设置.exportFetchFull ? "checked" : ""}> 导出前补全完整正文（推荐：同步得到的回帖只是摘要）</label>
        <p class="muted">将按${设置.reviewOrder}导出 ${候选.length} 条，其中 ${缺正文} 条本地只有摘要${缺正文 ? (设置.exportFetchFull ? "，导出前会逐条请求 /posts/:id 补全" : "；不补全时 agent 看到的只是摘要，改写结果会整体替换论坛正文") : ""}。</p>
        <div class="actions"><button class="primary" data-action="start-export" ${导出中 || !候选.length ? "disabled" : ""}>导出并生成提示词</button><button data-action="stop-export" ${导出中 ? "" : "disabled"}>停止</button></div>
      </article>
      ${渲染标准卡片(设置)}
      ${渲染最近导出(设置)}
      ${渲染导入()}
    </div>`;
  }

  function 渲染标准卡片(设置: 设置): string {
    return `<article class="card narrow">
      <h2>审核标准与编辑要求</h2>
      <p>同时用于 coding agent 提示词和 LLM 自动审核，修改后立即生效。写得越具体，结果越可靠。</p>
      <label class="script-label">审核标准：什么样的帖子应该删除、编辑或保留</label>
      <textarea id="review-criteria" class="criteria" data-setting="reviewCriteria" placeholder="${转义HTML(审核标准示例)}">${转义HTML(设置.reviewCriteria)}</textarea>
      <label class="script-label">编辑要求：需要编辑时如何改写</label>
      <textarea id="agent-edit-instruction" class="criteria" data-setting="editInstruction" placeholder="例如：删除帖子中的具体城市、雇主名称和推荐链接，其余内容保持不变。">${转义HTML(设置.editInstruction)}</textarea>
    </article>`;
  }

  function 渲染最近导出(设置: 设置): string {
    if (!最近导出) return "";
    const 信息 = 最近导出;
    return `<article class="card narrow">
      <h2>最近一次导出</h2>
      <p>${new Date(信息.时间).toLocaleString()} · ${信息.数量} 条 · 导出 ID <code>${转义HTML(信息.exportId)}</code>${信息.不完整 ? ` · ${信息.不完整} 条只有摘要` : ""}${信息.跳过 ? ` · 跳过 404 ${信息.跳过} 条` : ""}</p>
      <ol class="steps">
        <li>新建一个空文件夹，把 <code>${转义HTML(信息.帖子文件名)}</code> 放进去${最近导出内容 ? "" : "（帖子文件只保留在导出时的页面中；刷新后如需重新下载，请重新导出）"}。</li>
        <li>在该文件夹中启动 coding agent（如 Claude Code、Codex），把下面的提示词发给它。</li>
        <li>agent 写出 <code>${转义HTML(信息.决定文件名)}</code> 后，在下方“导入 agent 决定”中选择它。</li>
      </ol>
      <div class="actions"><button data-action="download-posts" ${最近导出内容 ? "" : "disabled"}>重新下载帖子文件</button><button class="primary" data-copy="agent-prompt">复制提示词</button><button data-action="download-prompt">下载提示词</button></div>
      <textarea id="agent-prompt" class="code-editor remote-prompt" readonly>${转义HTML(生成导出提示词(信息, 设置))}</textarea>
      <p class="muted">提示词随上方的审核标准和编辑要求实时更新，无需重新导出。</p>
    </article>`;
  }

  function 渲染导入(): string {
    const 预览 = 导入预览内容;
    return `<article class="card narrow">
      <h2>导入 agent 决定</h2>
      <p>选择 agent 写出的决定文件，或直接粘贴 JSON。先解析并检查预览，确认后再应用。</p>
      <label class="script-label">选择文件</label><input id="agent-import-file" type="file" accept=".json,.jsonl,application/json">
      <label class="script-label">或粘贴内容</label>
      <textarea id="agent-import-text" data-draft class="code-editor import-editor" spellcheck="false" placeholder='{"format": "shantie-agent-decisions", "export_id": "…", "decisions": [ … ]}'>${转义HTML(草稿值("agent-import-text", ""))}</textarea>
      <label class="inline-check"><input id="agent-import-override" type="checkbox" ${导入允许覆盖 ? "checked" : ""}> 允许覆盖已不在待定/待编辑的帖子（例如导出后你又手动作了决定；已删除的帖子始终不会被修改）</label>
      <div class="actions"><button data-action="parse-import">解析粘贴内容</button><button class="primary" data-action="apply-import" ${预览?.有效.length ? "" : "disabled"}>应用 ${预览?.有效.length ?? 0} 条决定</button><button data-action="clear-import" ${预览 || 导入来源文本 ? "" : "disabled"}>清空</button></div>
      ${预览 ? 渲染导入预览(预览) : ""}
    </article>`;
  }

  function 渲染导入预览(预览: 导入预览): string {
    const 列表 = (标题: string, 项目: string[], id: string, 类名: string): string =>
      项目.length
        ? 详情(
            id,
            `${标题} ${项目.length} 条`,
            `<ul class="issue-list ${类名}">${项目
              .slice(0, 100)
              .map((项) => `<li>${转义HTML(项)}</li>`)
              .join("")}${项目.length > 100 ? `<li>…另有 ${项目.length - 100} 条</li>` : ""}</ul>`,
          )
        : "";
    const 统计 = 预览.统计;
    return `<div class="import-summary">
      <p><b>${转义HTML(导入来源名)}</b> · 共 ${预览.总数} 条${预览.exportId ? ` · export_id <code>${转义HTML(预览.exportId)}</code>` : ""}</p>
      <div class="stat-row"><span class="stat delete">删除 ${统计.delete}</span><span class="stat edit">编辑 ${统计.edit}（含计划 ${预览.计划数}）</span><span class="stat keep">保留 ${统计.keep}</span><span class="stat">忽略 ${统计.ignore}</span>${预览.跳过.length ? `<span class="stat">跳过 ${预览.跳过.length}</span>` : ""}${预览.错误.length ? `<span class="stat bad">错误 ${预览.错误.length}</span>` : ""}</div>
      ${预览.错误.length ? `<p class="error-text">有错误的条目不会被应用；其余条目可以正常导入。</p>` : ""}
      ${列表("错误", 预览.错误, "import-errors", "bad")}
      ${列表("跳过", 预览.跳过, "import-skipped", "")}
      ${列表("提示", 预览.警告, "import-warnings", "")}
    </div>`;
  }

  function 渲染同步(设置: 设置): string {
    const 有范围 = Boolean(设置.fetchMinId || 设置.fetchMaxId);
    const 范围说明 = 有范围
      ? `<p class="warning">当前启用了 post_id 范围：${转义HTML(设置.fetchMinId || "不限")} ～ ${转义HTML(设置.fetchMaxId || "不限")}。范围外的帖子不会进入队列。</p>`
      : "";
    return `<article class="card narrow"><h2>批量获取历史回帖和话题</h2><p>分别通过用户动态的 reply(5) 和 new_topic(4) 分页获取。话题以首帖进入统一队列；“新记录进入待定”不会覆盖已有的删除、编辑或保留决定。</p>
      ${范围说明}
      <div class="form-row sync-form"><label>获取类型<select id="fetch-type">${选项("全部", 设置.fetchType, "回帖和话题")}${选项("回帖", 设置.fetchType, "仅回帖")}${选项("话题", 设置.fetchType, "仅话题")}</select></label><label>获取后操作<select id="fetch-target">${选项("待定", 设置.fetchTarget, "仅新记录进入待定（保留旧决定）")}${选项("重新待定", 设置.fetchTarget, "命中记录全部重新进入待定")}${选项("待编辑", 设置.fetchTarget, "命中记录全部加入编辑队列")}</select></label><label>最小 post_id（可空）<input id="fetch-min" type="number" value="${转义HTML(设置.fetchMinId)}"></label><label>最大 post_id（可空）<input id="fetch-max" type="number" value="${转义HTML(设置.fetchMaxId)}"></label><label>请求间隔<input id="fetch-delay" type="number" min="0" value="${设置.fetchDelayMs}"></label></div>
      <div class="actions"><button class="primary" data-action="start-sync" ${同步控制器 ? "disabled" : ""}>开始获取</button><button data-action="stop-sync" ${同步控制器 ? "" : "disabled"}>停止</button><button data-action="clear-fetch-range" ${同步控制器 ? "disabled" : ""}>清空 ID 范围</button></div></article>`;
  }

  function 渲染日志(日志: 日志记录[]): string {
    return `<div class="section-head"><div><h2>最近日志</h2><p>最新的 200 条。</p></div></div>${渲染日志列表(日志)}`;
  }

  function 渲染日志列表(日志: 日志记录[]): string {
    return `<div class="logs">${
      日志
        .map(
          (项) =>
            `<div class="log ${项.level}"><time>${new Date(项.time).toLocaleString()}</time><span>${转义HTML(项.message)}</span></div>`,
        )
        .join("") || 空状态("暂无日志", "")
    }</div>`;
  }

  function 渲染设置(数据: 页面数据): string {
    const 设置 = 数据.设置;
    const 待定数量 = 数据.待定.length;
    const 远程忙 = 远程审核器实例.运行中;
    const 是OpenAI = 设置.remoteMode === "OpenAI";
    return `<div class="settings-stack">
      <article class="card narrow"><h2>发帖保护</h2><label class="switch"><input id="block-posting" type="checkbox" ${设置.blockPosting ? "checked" : ""}><span></span><b>阻止当前浏览器发帖</b></label><p>开启后会在页面环境拦截 Fetch 和 XMLHttpRequest 的 POST /posts。关闭时，成功发帖的响应会自动写入待定队列。</p></article>
      <article class="card narrow"><h2>LLM 自动审核</h2>
        <p class="warning">启动后会把帖子内容发送到你配置的服务。请只使用你信任的服务；审核结果只负责移动队列（删除→删帖队列、编辑→编辑队列、保留→已处理），不会立即删除或编辑论坛内容。</p>
        <div class="form-row remote-form">
          <label>接入方式<select id="remote-mode" data-setting="remoteMode" data-rerender>${选项("OpenAI", 设置.remoteMode, "OpenAI 兼容接口")}${选项("自定义", 设置.remoteMode, "自定义 endpoint 协议")}</select></label>
          <label>请求顺序<select id="remote-order" data-setting="remoteOrder">${选项("从新到旧", 设置.remoteOrder, "从新到旧")}${选项("从旧到新", 设置.remoteOrder, "从旧到新")}</select></label>
          <label>并发数（1～8）<input id="remote-concurrency" type="number" min="1" max="8" data-setting="remoteConcurrency" value="${设置.remoteConcurrency}"></label>
          <label>失败策略<select id="remote-failure-policy" data-setting="remoteFailurePolicy">${选项("停止", 设置.remoteFailurePolicy, "立即停止")}${选项("跳过", 设置.remoteFailurePolicy, "跳过并继续")}${选项("重试后停止", 设置.remoteFailurePolicy, "重试耗尽后停止")}${选项("重试后跳过", 设置.remoteFailurePolicy, "重试耗尽后跳过")}</select></label>
          <label>重试次数<input id="remote-retry-count" type="number" min="0" max="10" data-setting="remoteRetryCount" value="${设置.remoteRetryCount}"></label>
          <label>每帖间隔（ms）<input id="remote-delay" type="number" min="0" data-setting="remoteDelayMs" value="${设置.remoteDelayMs}"></label>
          <label>请求超时（ms）<input id="remote-timeout" type="number" min="1000" max="600000" data-setting="remoteTimeoutMs" value="${设置.remoteTimeoutMs}"></label>
        </div>
        ${是OpenAI ? 渲染OpenAI设置(设置) : 渲染自定义设置(设置)}
        <label class="script-label">审核标准（与 coding agent 提示词共用）</label>
        <textarea id="review-criteria" class="criteria" data-setting="reviewCriteria" placeholder="${转义HTML(审核标准示例)}">${转义HTML(设置.reviewCriteria)}</textarea>
        <p>待定队列当前有 ${待定数量} 条。<code>ignore</code> 会让帖子留在待定队列；审核期间你手动改过的帖子不会被覆盖。429 限流会按 Retry-After 自动等待且不计入失败次数；认证、地址、模型或额度错误会立即停止。</p>
        <div class="actions"><button data-action="test-remote" ${远程忙 || !待定数量 ? "disabled" : ""}>测试第一条（不改变队列）</button><button class="primary" data-action="start-remote-review" ${远程忙 || !待定数量 ? "disabled" : ""}>开始自动审核</button><button data-action="stop-remote-review" ${远程忙 ? "" : "disabled"}>停止</button></div>
        ${测试输出 === null ? "" : `<label class="script-label">测试结果</label><pre class="result-box">${转义HTML(测试输出)}</pre>`}
        ${是OpenAI ? 详情("system-prompt", "查看发送给模型的系统提示词", `<pre class="result-box">${转义HTML(构造审核系统提示词(设置))}</pre>`) : ""}
      </article>
    </div>`;
  }

  function 渲染OpenAI设置(设置: 设置): string {
    const 密钥 = 读取API密钥();
    return `<div class="form-row openai-form">
        <label class="span-2">Base URL<input id="openai-base-url" type="url" autocomplete="off" data-setting="openaiBaseUrl" placeholder="https://api.openai.com/v1" value="${转义HTML(设置.openaiBaseUrl)}"></label>
        <label>模型<input id="openai-model" type="text" autocomplete="off" data-setting="openaiModel" placeholder="服务商提供的模型名" value="${转义HTML(设置.openaiModel)}"></label>
        <label>接口类型<select id="openai-api" data-setting="openaiApi" data-rerender>${选项("chat", 设置.openaiApi, "Chat Completions")}${选项("responses", 设置.openaiApi, "Responses")}</select></label>
        <label>输出格式<select id="openai-format" data-setting="openaiResponseFormat">${选项("json_schema", 设置.openaiResponseFormat, "json_schema 结构化输出（推荐）")}${选项("json_object", 设置.openaiResponseFormat, "json_object JSON 模式")}${选项("none", 设置.openaiResponseFormat, "不限制，从文本中解析")}</select></label>
        <label>temperature（留空不发送）<input id="openai-temperature" type="text" inputmode="decimal" data-setting="openaiTemperature" value="${转义HTML(设置.openaiTemperature)}"></label>
        <label>正文最大字符数<input id="openai-max-chars" type="number" min="1000" data-setting="openaiMaxChars" value="${设置.openaiMaxChars}"></label>
      </div>
      <p class="muted">实际请求：<code id="openai-resolved-url">${转义HTML(OpenAI地址说明(设置))}</code></p>
      <label class="script-label">API key（${密钥 ? `已保存 ${转义HTML(遮蔽密钥(密钥))}` : "未设置；本地模型可以留空"}，存于${转义HTML(API密钥存储位置())}；不会写入设置或导出文件）</label>
      <div class="key-row"><input id="openai-api-key" type="password" autocomplete="off" placeholder="${密钥 ? "输入新 key 后按回车或移开焦点即替换" : "粘贴 API key 后按回车或移开焦点保存"}"><button data-action="clear-api-key" ${密钥 ? "" : "disabled"}>清除</button></div>
      <label class="inline-check"><input id="llm-generate-edits" type="checkbox" data-setting="llmGenerateEdits" ${设置.llmGenerateEdits ? "checked" : ""}> 判定为 edit 时让模型同时写出新正文/标题（按“编辑要求”，保存为编辑计划，执行前仍可预览和修改）</label>
      ${详情(
        "openai-advanced",
        "高级：额外请求头 / 请求参数",
        `<label class="script-label">额外请求头（JSON 对象）。值中的 <code>${密钥占位符}</code> 会替换为上方保存的 key，此时不再发送默认的 Authorization 头。</label>
        <textarea id="openai-extra-headers" class="code-editor json-editor" data-setting="openaiExtraHeaders" spellcheck="false" placeholder='{"api-key": "${密钥占位符}"}'>${转义HTML(设置.openaiExtraHeaders)}</textarea>
        <label class="script-label">额外请求参数（JSON 对象，合并进请求体并可覆盖默认字段）</label>
        <textarea id="openai-extra-body" class="code-editor json-editor" data-setting="openaiExtraBody" spellcheck="false" placeholder='{"max_completion_tokens": 4096, "reasoning_effort": "low"}'>${转义HTML(设置.openaiExtraBody)}</textarea>
        <p class="muted">Base URL 也可以直接填完整的 …/chat/completions 或 …/responses 地址（可带 query）。Azure OpenAI 示例：填写 …/openai/deployments/&lt;部署名&gt;/chat/completions?api-version=…，额外请求头用 <code>{"api-key": "${密钥占位符}"}</code>。</p>`,
      )}`;
  }

  function 渲染自定义设置(设置: 设置): string {
    return `<label class="script-label">自定义 endpoint（HTTP(S)）</label><input id="remote-endpoint" type="url" autocomplete="off" data-setting="remoteEndpoint" placeholder="https://example.com/review" value="${转义HTML(设置.remoteEndpoint)}">
      <p class="muted">endpoint 会收到帖子和话题的完整 JSON；响应 id 必须与请求 id 完全一致，否则视为请求失败。</p>
      <label class="script-label">提供给 endpoint 后方服务的协议说明</label>
      <textarea id="remote-prompt" class="code-editor remote-prompt" readonly>${转义HTML(远程审核提示词)}</textarea>
      <div class="actions"><button data-copy="remote-prompt">复制协议说明</button></div>`;
  }

  function OpenAI地址说明(设置: 设置): string {
    try {
      const 目标 = 解析OpenAI目标(设置);
      return `POST ${目标.url}（${目标.api === "responses" ? "Responses API" : "Chat Completions"}）`;
    } catch (错误) {
      return 提取错误(错误);
    }
  }

  function 帖子卡片(帖子: 帖子记录): string {
    const 计划 = 计划有内容(帖子.editPlan) ? 帖子.editPlan : undefined;
    return `<article class="post-card"><div class="post-meta"><a href="${转义HTML(帖子.postUrl || `/posts/${帖子.id}`)}" target="_blank" rel="noopener">#${帖子.id}</a><span>${转义HTML(帖子.topicTitle)}</span><time>${帖子.createdAt ? new Date(帖子.createdAt).toLocaleString() : ""}</time><em>${转义HTML(帖子.recordType ?? (帖子.postNumber === 1 ? "话题" : "回帖"))} · ${转义HTML(帖子.source)} · ${转义HTML(帖子.status)}</em></div>${渲染帖子正文(帖子)}${渲染备注(帖子)}${帖子.lastError ? `<p class="error-text">${转义HTML(帖子.lastError)}</p>` : ""}<div class="post-actions"><button class="edit" data-decision="待编辑" data-id="${帖子.id}">编辑</button><button class="danger" data-decision="待删除" data-id="${帖子.id}">删除</button><button class="keep" data-decision="保留" data-id="${帖子.id}">保留</button>${帖子.status !== "待定" ? `<button data-decision="待定" data-id="${帖子.id}">移回待定</button>` : ""}<button data-action="open-plan" data-id="${帖子.id}">${计划 ? "查看/修改计划" : "手动改写"}</button></div></article>`;
  }

  function 渲染备注(帖子: 帖子记录): string {
    const 计划 = 计划有内容(帖子.editPlan) ? 帖子.editPlan : undefined;
    const 备注 = 帖子.note
      ? `<p class="note"><b>${转义HTML(帖子.noteSource ?? "备注")}</b>${转义HTML(帖子.note)}</p>`
      : "";
    if (!计划) return 备注;
    const 内容 = [
      计划.raw !== undefined ? "新正文" : "",
      计划.title !== undefined ? `新标题「${转义HTML(计划.title)}」` : "",
    ]
      .filter(Boolean)
      .join("、");
    return `${备注}<p class="plan-badge"><b>编辑计划 · ${转义HTML(计划.source)}</b>${内容}</p>`;
  }

  function 渲染帖子正文(帖子: 帖子记录): string {
    // cooked 来自已登录的论坛接口；按用户要求视为可信 HTML，并保留图片、链接和论坛排版。
    if (帖子.cooked.trim()) return `<div class="post-content">${帖子.cooked}</div>`;
    const 原文 = 帖子.raw || "（未获取到内容）";
    return `<pre class="post-content-raw">${转义HTML(原文)}</pre>`;
  }

  function 准备帖子HTML(): void {
    for (const 链接 of 根.querySelectorAll<HTMLAnchorElement>(".post-content a")) {
      链接.target = "_blank";
      链接.rel = "noopener noreferrer";
      if (是缺少预览的图片链接(链接)) {
        const 图片 = document.createElement("img");
        图片.src = 链接.href;
        图片.alt = 链接.title || 链接.textContent?.trim() || "帖子图片";
        图片.loading = "lazy";
        图片.decoding = "async";
        链接.replaceChildren(图片);
      }
    }
    for (const 图片 of 根.querySelectorAll<HTMLImageElement>(".post-content img")) {
      图片.loading = "lazy";
      图片.decoding = "async";
    }
  }

  function 是缺少预览的图片链接(链接: HTMLAnchorElement): boolean {
    if (链接.querySelector("img")) return false;
    if (链接.classList.contains("lightbox")) return true;
    try {
      return /\.(?:avif|gif|jpe?g|png|webp)(?:$|[?#])/i.test(new URL(链接.href, location.href).pathname);
    } catch {
      return false;
    }
  }

  function 空状态(标题: string, 说明: string): string {
    return `<div class="empty"><h3>${转义HTML(标题)}</h3><p>${转义HTML(说明)}</p></div>`;
  }

  function 渲染审核顺序选择(顺序: 审核顺序): string {
    return `<label class="order-control">审核顺序<select id="review-order">${选项("从新到旧", 顺序, "从新到旧")}${选项("从旧到新", 顺序, "从旧到新")}</select></label>`;
  }

  function 设置状态(消息: string): void {
    运行状态 = 消息;
    void 渲染();
  }

  function 有任务冲突(...任务: Array<"删帖" | "编辑" | "远程" | "同步">): boolean {
    const 运行中 = [
      任务.includes("删帖") && 删帖器实例.运行中 ? "删帖" : "",
      任务.includes("编辑") && 编辑器实例.运行中 ? "批量编辑" : "",
      任务.includes("远程") && 远程审核器实例.运行中 ? "LLM/远程任务" : "",
      任务.includes("同步") && 同步控制器 ? "同步" : "",
    ].filter(Boolean);
    if (!运行中.length) return false;
    设置状态(`${运行中.join("、")}正在运行，请先停止。`);
    return true;
  }

  async function 处理点击(event: MouseEvent): Promise<void> {
    const 目标 =
      event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>("[data-tab],[data-action],[data-decision],[data-copy]")
        : null;
    if (!目标) return;
    if (目标.dataset.tab) {
      当前页签 = 目标.dataset.tab as 页签;
      return void 渲染();
    }
    if (目标.dataset.decision) {
      const id = Number(目标.dataset.id);
      const 决定 = 目标.dataset.decision as 帖子状态;
      await 更新帖子状态(用户名, [id], 决定);
      await 写日志(用户名, `帖子 ${id} 已标记为${决定}。`);
      return;
    }
    if (目标.dataset.copy) return 复制文本框(目标.dataset.copy);
    const id = Number(目标.dataset.id);
    switch (目标.dataset.action) {
      case "add-ids":
        return 加入手动编号();
      case "review-prev":
        审核页码 = Math.max(1, 审核页码 - 1);
        return 渲染();
      case "review-next":
        审核页码 += 1;
        return 渲染();
      case "decided-prev":
        已处理页码 = Math.max(1, 已处理页码 - 1);
        return 渲染();
      case "decided-next":
        已处理页码 += 1;
        return 渲染();
      case "save-edit-script":
        try {
          保存编辑脚本();
          return 设置状态("编辑脚本已保存并通过语法检查，尚未执行。");
        } catch (错误) {
          return 设置状态(`保存失败：${提取错误(错误)}`);
        }
      case "preview-edit":
        return 运行编辑预览(false);
      case "preview-next":
        return 运行编辑预览(true);
      case "start-plan-edit":
        if (有任务冲突("删帖", "远程")) return;
        void 编辑器实例.开始(null);
        return;
      case "start-edit":
        if (!确认执行编辑脚本() || 有任务冲突("删帖", "远程")) return;
        try {
          void 编辑器实例.开始(保存编辑脚本());
        } catch (错误) {
          设置状态(提取错误(错误));
        }
        return;
      case "stop-edit":
        return 编辑器实例.停止();
      case "start-delete":
        if (有任务冲突("编辑", "远程")) return;
        void 删帖器实例.开始();
        return;
      case "stop-delete":
        return 删帖器实例.停止();
      case "start-sync":
        if (有任务冲突("远程")) return;
        return 开始同步();
      case "stop-sync":
        return 同步控制器?.abort();
      case "clear-fetch-range":
        保存设置({ ...读取设置(), fetchMinId: "", fetchMaxId: "" });
        return 设置状态("已清空帖子 ID 范围；下次同步不会按 ID 过滤。");
      case "test-remote":
        if (有任务冲突("删帖", "编辑", "同步", "远程")) return;
        测试输出 = null;
        try {
          测试输出 = await 远程审核器实例.测试(读取设置());
        } catch (错误) {
          测试输出 = `测试失败：${提取错误(错误)}`;
          运行状态 = 测试输出;
        }
        return 渲染();
      case "start-remote-review":
        if (有任务冲突("删帖", "编辑", "同步")) return;
        void 远程审核器实例.开始(读取设置(), "审核");
        return;
      case "start-llm-plan":
        if (有任务冲突("删帖", "编辑", "同步")) return;
        void 远程审核器实例.开始(读取设置(), "编辑计划");
        return;
      case "stop-remote-review":
        return 远程审核器实例.停止();
      case "clear-api-key":
        保存API密钥("");
        return 设置状态("已清除 API key。");
      case "open-plan":
        return 打开计划编辑器(id);
      case "close-plan":
        计划编辑 = null;
        草稿.delete("plan-raw");
        草稿.delete("plan-title");
        return 渲染();
      case "refresh-plan-diff":
        return 渲染();
      case "save-plan":
        return 保存计划();
      case "clear-plan":
        return 清除计划();
      case "start-export":
        return 开始导出();
      case "stop-export":
        return 导出控制器?.abort();
      case "download-posts":
        if (最近导出 && 最近导出内容) 下载文本(最近导出.帖子文件名, 最近导出内容, "application/json");
        return;
      case "download-prompt":
        if (最近导出) 下载文本(最近导出.提示词文件名, 生成导出提示词(最近导出, 读取设置()), "text/markdown");
        return;
      case "parse-import": {
        const 文本 = 草稿值("agent-import-text", "");
        if (!文本.trim()) return 设置状态("请先粘贴决定文件内容，或选择文件。");
        return 解析导入(文本, "粘贴内容");
      }
      case "apply-import":
        return 应用导入预览();
      case "clear-import":
        导入预览内容 = null;
        导入来源文本 = "";
        导入来源名 = "";
        草稿.delete("agent-import-text");
        return 渲染();
    }
  }

  async function 处理变更(event: Event): Promise<void> {
    const 输入 = event.target;
    if (!(输入 instanceof HTMLInputElement || 输入 instanceof HTMLSelectElement || 输入 instanceof HTMLTextAreaElement))
      return;
    if (输入.dataset.setting) {
      保存绑定设置(输入);
      if (输入.hasAttribute("data-rerender")) void 渲染();
      return;
    }
    if (输入.id === "review-order") {
      const reviewOrder: 审核顺序 = 输入.value === "从旧到新" ? "从旧到新" : "从新到旧";
      审核页码 = 1;
      保存设置({ ...读取设置(), reviewOrder });
      return 设置状态(`审核顺序已切换为${reviewOrder}。`);
    }
    if (!(输入 instanceof HTMLInputElement)) return;
    if (输入.id === "block-posting") {
      保存设置({ ...读取设置(), blockPosting: 输入.checked });
      await 写日志(用户名, `发帖拦截已${输入.checked ? "开启" : "关闭"}。`);
      return;
    }
    if (输入.id === "edit-confirm") {
      已确认脚本 = 输入.checked;
      return;
    }
    if (输入.id === "openai-api-key") {
      const 密钥 = 输入.value.trim();
      输入.value = "";
      if (!密钥) return;
      保存API密钥(密钥);
      return 设置状态(`API key 已保存到${API密钥存储位置()}。`);
    }
    if (输入.id === "agent-import-file") {
      const 文件 = 输入.files?.[0];
      输入.value = "";
      if (!文件) return;
      return 解析导入(await 文件.text(), `文件 ${文件.name}`);
    }
    if (输入.id === "agent-import-override") {
      导入允许覆盖 = 输入.checked;
      return 导入来源文本 ? 解析导入(导入来源文本, 导入来源名) : 渲染();
    }
    if (输入.name === "delete-mode") 保存设置({ ...读取设置(), deleteMode: 输入.value === "逐帖" ? "逐帖" : "批量" });
  }

  function 处理输入(event: Event): void {
    const 输入 = event.target;
    if (!(输入 instanceof HTMLInputElement || 输入 instanceof HTMLTextAreaElement)) return;
    if (输入.hasAttribute("data-draft")) 草稿.set(输入.id, 输入.value);
    // 文本类设置边输入边保存；数字和勾选框在 change 时保存，避免保存输入到一半的数字。
    if (输入.dataset.setting && 输入.type !== "number" && 输入.type !== "checkbox") 保存绑定设置(输入);
    if (输入.id === "openai-base-url") {
      const 显示 = document.getElementById("openai-resolved-url");
      if (显示) 显示.textContent = OpenAI地址说明(读取设置());
    }
  }

  function 保存绑定设置(元素: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): void {
    const 键 = 元素.dataset.setting as keyof 设置;
    if (!(键 in 默认设置)) return;
    const 当前 = 读取设置();
    const 原值 = 当前[键];
    let 值: unknown;
    if (typeof 原值 === "boolean") 值 = 元素 instanceof HTMLInputElement && 元素.checked;
    else if (typeof 原值 === "number") {
      if (!元素.value.trim() || !Number.isFinite(Number(元素.value))) return;
      值 = Number(元素.value);
    } else 值 = 元素.value;
    // 读取设置会对数值范围和枚举做规范化，所以先写入再读回。
    保存设置({ ...当前, [键]: 值 } as 设置);
    保存设置(读取设置());
  }

  async function 复制文本框(元素ID: string): Promise<void> {
    const 元素 = document.getElementById(元素ID);
    if (!(元素 instanceof HTMLTextAreaElement)) return;
    try {
      await navigator.clipboard.writeText(元素.value);
      设置状态("已复制到剪贴板。");
    } catch (错误) {
      元素.focus();
      元素.select();
      运行状态 = `无法自动复制（${提取错误(错误)}），已选中全文，请按 Ctrl+C / ⌘C 复制。`;
      const 标题 = 根.querySelector(".topbar p");
      if (标题) 标题.textContent = `${用户名} · ${运行状态}`;
    }
  }

  function 保存编辑脚本(): 编辑脚本组 {
    const 正文脚本 = 草稿值("edit-script", 读取设置().editScript).trim();
    const 标题脚本 = 草稿值("topic-title-script", 读取设置().topicTitleScript).trim();
    if (!正文脚本 || !标题脚本) throw new Error("正文脚本和标题脚本都不能为空。");
    编译编辑脚本(正文脚本, "正文");
    编译编辑脚本(标题脚本, "标题");
    保存设置({ ...读取设置(), editScript: 正文脚本, topicTitleScript: 标题脚本 });
    草稿.delete("edit-script");
    草稿.delete("topic-title-script");
    return { 正文脚本, 标题脚本 };
  }

  function 确认执行编辑脚本(): boolean {
    if (已确认脚本) return true;
    设置状态("请先勾选脚本执行确认。");
    return false;
  }

  async function 运行编辑预览(下一条: boolean): Promise<void> {
    // 没勾选脚本确认时只预览编辑计划，不运行任何脚本。
    const 仅计划 = !已确认脚本;
    try {
      const 脚本组 = 仅计划 ? null : 保存编辑脚本();
      const 帖子 = await 选择预览帖子(下一条, 仅计划);
      设置状态(`正在获取帖子 ${帖子.id} 的完整内容并${仅计划 ? "预览编辑计划" : "运行预览"}……`);
      const 结果 = await 预览编辑(帖子, 脚本组);
      编辑预览内容 = {
        id: 帖子.id,
        原文: 结果.原文,
        新文: 结果.新文,
        正文来源: 结果.正文来源,
        原标题: 结果.原标题,
        新标题: 结果.新标题,
        标题来源: 结果.标题来源,
      };
      const 没有变化 = 结果.原文 === 结果.新文 && 结果.原标题 === 结果.新标题;
      运行状态 = 没有变化
        ? `预览 #${帖子.id} 完成：结果与原内容相同${仅计划 && !计划有内容(帖子.editPlan) ? "（这条没有编辑计划；未勾选脚本确认，所以没有运行脚本）" : ""}。`
        : `预览 #${帖子.id} 完成，尚未修改论坛帖子。`;
    } catch (错误) {
      编辑预览内容 = null;
      运行状态 = `预览失败：${提取错误(错误)}`;
    }
    void 渲染();
  }

  async function 选择预览帖子(下一条: boolean, 仅计划: boolean): Promise<帖子记录> {
    const 全部 = await 读取帖子(用户名, "待编辑");
    // 只预览计划时跳过没有计划的帖子，否则“预览下一条”会停在不会被修改的帖子上。
    const 有计划 = 全部.filter((帖子) => 计划有内容(帖子.editPlan));
    const 队列 = 仅计划 && 有计划.length ? 有计划 : 全部;
    if (下一条) {
      if (!队列.length) throw new Error("编辑队列为空。");
      const 当前位置 = 编辑预览内容 ? 队列.findIndex((帖子) => 帖子.id === 编辑预览内容!.id) : -1;
      const 帖子 = 队列[(当前位置 + 1) % 队列.length]!;
      草稿.set("preview-id", String(帖子.id));
      return 帖子;
    }
    const 指定 = 草稿值("preview-id", "").trim();
    if (!指定) {
      if (!队列[0]) throw new Error("编辑队列为空；可以在“预览帖子 ID”中指定任意已记录的帖子。");
      return 队列[0];
    }
    const id = Number(指定);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`帖子 ID 无效：${指定}`);
    const 帖子 = await 读取单个帖子(用户名, id);
    if (!帖子) throw new Error(`本地没有帖子 ${id}。`);
    return 帖子;
  }

  async function 打开计划编辑器(id: number): Promise<void> {
    if (!Number.isSafeInteger(id) || id <= 0) return;
    当前页签 = "edit";
    计划编辑 = { id, 加载中: true, 是话题: false, 原文: "", 新文: "", 原标题: "", 新标题: "", 冲突: false };
    草稿.delete("plan-raw");
    草稿.delete("plan-title");
    void 渲染();
    根.scrollTop = 0;
    try {
      const 记录 = await 读取单个帖子(用户名, id);
      if (!记录) throw new Error("本地没有这条帖子。");
      const 帖子JSON = await 获取帖子JSON(id);
      if (typeof 帖子JSON.raw !== "string") throw new Error("论坛没有返回帖子原文。");
      await 保存完整内容(用户名, id, 帖子JSON);
      const 是话题 = 记录.recordType === "话题" || Number(帖子JSON.post_number) === 1;
      let 原标题 = 记录.topicTitle;
      const topicId = 话题编号(帖子JSON, 记录.topicId);
      if (是话题 && topicId) 原标题 = String((await 获取话题JSON(topicId)).title ?? 原标题);
      const 旧计划 = 计划有内容(记录.editPlan) ? 记录.editPlan : undefined;
      const 冲突 = Boolean(
        旧计划 &&
        ((旧计划.raw !== undefined && 旧计划.baseRaw !== undefined && 旧计划.baseRaw !== 帖子JSON.raw) ||
          (旧计划.title !== undefined && 旧计划.baseTitle !== undefined && 旧计划.baseTitle !== 原标题)),
      );
      // 读取期间用户可能已关闭或打开了另一条。
      if (计划编辑?.id !== id) return;
      计划编辑 = {
        id,
        加载中: false,
        是话题,
        原文: 帖子JSON.raw,
        新文: 旧计划?.raw ?? 帖子JSON.raw,
        原标题,
        新标题: 旧计划?.title ?? 原标题,
        旧计划,
        冲突,
      };
    } catch (错误) {
      if (计划编辑?.id === id) 计划编辑 = null;
      运行状态 = `打开编辑计划失败：${提取错误(错误)}`;
    }
    void 渲染();
  }

  async function 保存计划(): Promise<void> {
    const 状态 = 计划编辑;
    if (!状态 || 状态.加载中) return;
    const 新文 = 草稿值("plan-raw", 状态.新文);
    const 新标题 = 状态.是话题 ? 草稿值("plan-title", 状态.新标题).trim() : 状态.原标题;
    if (!新文.trim()) return 设置状态("计划正文不能为空；如需删除整帖，请使用“删除”。");
    if (状态.是话题 && !新标题) return 设置状态("话题标题不能为空。");
    const raw = 新文 !== 状态.原文 ? 新文 : undefined;
    const title = 状态.是话题 && 新标题 !== 状态.原标题 ? 新标题 : undefined;
    if (raw === undefined && title === undefined)
      return 设置状态("计划与论坛当前内容相同，没有保存；如需去掉旧计划请点击“清除计划”。");
    await 修改帖子(用户名, [状态.id], (记录) => ({
      ...记录,
      status: "待编辑",
      lastError: "",
      editPlan: {
        raw,
        title,
        baseRaw: raw === undefined ? undefined : 状态.原文,
        baseTitle: title === undefined ? undefined : 状态.原标题,
        source: "手动",
        createdAt: Date.now(),
      },
    }));
    await 写日志(用户名, `帖子 ${状态.id} 的编辑计划已手动保存，并加入编辑队列。`);
    计划编辑 = null;
    草稿.delete("plan-raw");
    草稿.delete("plan-title");
    设置状态(`帖子 ${状态.id} 的编辑计划已保存。`);
  }

  async function 清除计划(): Promise<void> {
    const 状态 = 计划编辑;
    if (!状态) return;
    await 修改帖子(用户名, [状态.id], (记录) => ({ ...记录, editPlan: undefined }));
    await 写日志(用户名, `帖子 ${状态.id} 的编辑计划已清除。`);
    计划编辑 = null;
    草稿.delete("plan-raw");
    草稿.delete("plan-title");
    设置状态(`已清除帖子 ${状态.id} 的编辑计划；执行编辑时将改用脚本。`);
  }

  async function 开始导出(): Promise<void> {
    if (导出控制器) return;
    导出控制器 = new AbortController();
    设置状态("正在准备导出……");
    try {
      const { 内容, ...信息 } = await 导出待决帖子({
        用户名,
        设置: 读取设置(),
        信号: 导出控制器.signal,
        进度: 状态回调,
      });
      最近导出 = 信息;
      最近导出内容 = 内容;
      localStorage.setItem(最近导出存储键, JSON.stringify(信息));
      下载文本(信息.帖子文件名, 内容, "application/json");
      运行状态 = `已导出 ${信息.数量} 条到 ${信息.帖子文件名}；请把下方提示词交给 coding agent。`;
    } catch (错误) {
      运行状态 =
        错误 instanceof DOMException && 错误.name === "AbortError" ? "导出已停止。" : `导出失败：${提取错误(错误)}`;
    } finally {
      导出控制器 = null;
      void 渲染();
    }
  }

  function 读取最近导出(): 导出信息 | null {
    try {
      const 数据 = JSON.parse(localStorage.getItem(最近导出存储键) ?? "null") as 导出信息 | null;
      return 数据 && typeof 数据.exportId === "string" && typeof 数据.帖子文件名 === "string" ? 数据 : null;
    } catch {
      return null;
    }
  }

  async function 解析导入(文本: string, 来源: string): Promise<void> {
    导入来源文本 = 文本;
    导入来源名 = 来源;
    try {
      const 预览 = await 解析决定文件(用户名, 文本, {
        允许覆盖: 导入允许覆盖,
        期望ExportId: 最近导出?.exportId,
      });
      导入预览内容 = 预览;
      运行状态 = `已解析${来源}：可应用 ${预览.有效.length} 条${预览.跳过.length ? `，跳过 ${预览.跳过.length} 条` : ""}${预览.错误.length ? `，错误 ${预览.错误.length} 条` : ""}。确认后点击“应用”。`;
    } catch (错误) {
      导入预览内容 = null;
      运行状态 = `解析${来源}失败：${提取错误(错误)}`;
    }
    void 渲染();
  }

  async function 应用导入预览(): Promise<void> {
    const 预览 = 导入预览内容;
    if (!预览?.有效.length) return;
    // 正在运行的编辑或删帖会立即处理新进入队列的帖子，导入前先要求停止。
    if (有任务冲突("删帖", "编辑", "远程")) return;
    try {
      const 结果 = await 应用导入(用户名, 预览, 导入允许覆盖);
      导入预览内容 = null;
      导入来源文本 = "";
      导入来源名 = "";
      草稿.delete("agent-import-text");
      设置状态(
        `已应用 ${结果.已应用} 条 agent 决定${结果.跳过.length ? `，跳过 ${结果.跳过.length} 条（状态已变化）` : ""}。删除和编辑仍需在对应页面手动开始。`,
      );
    } catch (错误) {
      设置状态(`应用失败：${提取错误(错误)}`);
    }
  }

  async function 加入手动编号(): Promise<void> {
    const ids = 解析帖子编号(草稿值("manual-ids", ""));
    const 已有编号 = new Set((await 读取帖子(用户名)).map((帖子) => 帖子.id));
    const 已有 = ids.filter((id) => 已有编号.has(id));
    const 新增 = ids.filter((id) => !已有编号.has(id));
    await 更新帖子状态(用户名, 已有, "待删除");
    for (const id of 新增)
      await 保存帖子(
        {
          id,
          ownerUsername: 用户名,
          username: 用户名,
          raw: "",
          cooked: "",
          topicTitle: "",
          topicSlug: "",
          createdAt: "",
          postUrl: `/posts/${id}`,
          status: "待删除",
          source: "手动",
          lastError: "",
        },
        false,
      );
    草稿.delete("manual-ids");
    await 写日志(用户名, `手动加入 ${ids.length} 个帖子 ID。`);
  }

  async function 开始同步(): Promise<void> {
    if (同步控制器) return;
    const 旧设置 = 读取设置();
    const min = 输入值("fetch-min").trim();
    const max = 输入值("fetch-max").trim();
    const minId = min ? Number(min) : null;
    const maxId = max ? Number(max) : null;
    if (
      (minId !== null && (!Number.isSafeInteger(minId) || minId <= 0)) ||
      (maxId !== null && (!Number.isSafeInteger(maxId) || maxId <= 0)) ||
      (minId !== null && maxId !== null && minId > maxId)
    ) {
      return 设置状态("帖子 ID 范围无效。");
    }
    const 间隔 = Number(输入值("fetch-delay"));
    const delay = Number.isFinite(间隔) ? Math.min(60_000, Math.max(0, Math.floor(间隔))) : 旧设置.fetchDelayMs;
    const 类型输入 = 输入值("fetch-type");
    const type: 同步类型 = 类型输入 === "回帖" || 类型输入 === "话题" ? 类型输入 : "全部";
    const 目标输入 = 输入值("fetch-target");
    const target: 同步目标 = 目标输入 === "待编辑" || 目标输入 === "重新待定" ? 目标输入 : "待定";
    保存设置({
      ...旧设置,
      fetchMinId: min,
      fetchMaxId: max,
      fetchDelayMs: delay,
      fetchType: type,
      fetchTarget: target,
    });
    同步控制器 = new AbortController();
    void 渲染();
    try {
      const 结果 = await 同步所有帖子({
        username: 用户名,
        minId,
        maxId,
        delayMs: delay,
        type,
        target,
        signal: 同步控制器.signal,
        onProgress: 状态回调,
      });
      const 全部帖子 = await 读取帖子(用户名);
      const 命中编号 = new Set(结果.命中编号);
      const 目标状态 = target === "重新待定" ? "待定" : target;
      const 位于目标队列 = 全部帖子.filter((帖子) => 命中编号.has(帖子.id) && 帖子.status === 目标状态).length;
      const 保留旧状态 = Math.max(0, 结果.命中条数 - 位于目标队列);
      const 分类文案 = 结果.分类.map((统计) => `${统计.类型} ${统计.接口条数}/${统计.命中条数}`).join("，");
      运行状态 = `同步完成：接口读取 ${结果.接口条数} 条（${分类文案}），ID 范围及去重后命中 ${结果.命中条数} 条；当前位于${目标状态}队列 ${位于目标队列} 条${保留旧状态 ? `，另有 ${保留旧状态} 条保留原决定` : ""}。数据库共 ${全部帖子.length} 条。`;
    } catch (错误) {
      运行状态 =
        错误 instanceof DOMException && 错误.name === "AbortError" ? "同步已停止。" : `同步失败：${提取错误(错误)}`;
    } finally {
      同步控制器 = null;
      void 渲染();
    }
  }

  function 输入值(id: string): string {
    return (
      (document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null)?.value ?? ""
    );
  }
}

function 下载文本(文件名: string, 内容: string, 类型: string): void {
  const 地址 = URL.createObjectURL(new Blob([内容], { type: `${类型};charset=utf-8` }));
  const 链接 = document.createElement("a");
  链接.href = 地址;
  链接.download = 文件名;
  链接.style.display = "none";
  document.body.append(链接);
  链接.click();
  链接.remove();
  window.setTimeout(() => URL.revokeObjectURL(地址), 30_000);
}

const 审核标准示例 = `例如：
- 含真实姓名、住址、电话、雇主、签证或报税细节的帖子：只有个别句子涉及时选择编辑并去掉这些信息；通篇都是时删除。
- 纯推荐链接、DP 链接帖：删除。
- 普通讨论、问答和数据点分享：保留。`;

const 管理页样式 = `
  #shantie-manager, #shantie-manager *{box-sizing:border-box}body{margin:0!important;background:#f5f7fb!important;color:#172033!important;font:14px/1.55 system-ui,-apple-system,sans-serif!important}
  #shantie-manager{position:fixed;inset:0;z-index:2147483647;overflow:auto;background:#f5f7fb}.topbar{display:flex;align-items:center;justify-content:space-between;padding:24px max(24px,calc((100vw - 1180px)/2));background:#10233f;color:white}.topbar h1{margin:0;font-size:24px}.topbar p{margin:4px 0 0;color:#aec3dd}.forum-link{color:white;text-decoration:none;border:1px solid #57708e;border-radius:9px;padding:8px 12px}
  .tabs{position:sticky;top:0;z-index:2;display:flex;gap:4px;padding:10px max(24px,calc((100vw - 1180px)/2));overflow:auto;background:white;border-bottom:1px solid #dce3ed}.tab{white-space:nowrap;border:0;border-radius:8px;padding:10px 14px;background:transparent;color:#52647a;cursor:pointer}.tab.active{background:#e8f0ff;color:#1754b5}.tab b{display:inline-block;margin-left:5px;padding:1px 7px;border-radius:999px;background:#dce9ff}
  .content{max-width:1180px;margin:0 auto;padding:24px}.section-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:14px}.section-head.secondary{margin-top:30px}.section-head h2,.card h2{margin:0 0 5px;font-size:18px}.section-head p,.card p{margin:0;color:#66758a}.card p+p{margin-top:8px}.grid.two{display:grid;grid-template-columns:1fr 1.5fr;gap:16px;margin-bottom:24px}.card,.post-card,.empty{padding:18px;border:1px solid #dce3ed;border-radius:13px;background:white;box-shadow:0 3px 14px rgba(33,51,78,.04)}.card.narrow{max-width:800px;margin:auto}.order-control{flex:0 0 150px;color:#5d6d82;font-size:12px}.order-control select{margin-top:5px}
  textarea,input,select{width:100%;border:1px solid #c9d3e0;border-radius:8px;padding:9px 10px;background:white;color:#172033}textarea{height:90px;margin:10px 0}.form-row{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:14px 0}.form-row label{color:#5d6d82;font-size:12px}.form-row input,.form-row select{margin-top:5px}.actions,.post-actions,.focus-actions{display:flex;gap:8px;margin-top:12px;flex-wrap:wrap}button{border:1px solid #c9d3e0;border-radius:8px;padding:9px 13px;background:white;cursor:pointer}button.primary{border-color:#2563eb;background:#2563eb;color:white}button.danger{border-color:#dc2626;background:#dc2626;color:white}button.keep{border-color:#16845b;background:#16845b;color:white}button.edit{border-color:#7c3aed;background:#7c3aed;color:white}button:disabled{opacity:.45;cursor:not-allowed}
  .segmented{display:flex;gap:15px;margin:10px 0}.segmented label{display:flex;align-items:center;gap:5px}.segmented input,.switch input,.danger-confirm input,.inline-check input{width:auto}.pagination{display:flex;align-items:center;justify-content:center;gap:14px;margin:0 0 14px}.pagination+.post-list{margin-bottom:14px}.post-list,.compact-list,.logs{display:grid;gap:12px}.post-meta{display:flex;gap:10px;align-items:center;flex-wrap:wrap;color:#718096;font-size:12px}.post-meta a{font-weight:700;color:#1754b5}.post-meta span{font-weight:600;color:#34445a}.post-meta em{margin-left:auto}.post-content,.post-content-raw{margin:12px 0 0;color:#26364b;font:14px/1.6 system-ui;overflow-wrap:anywhere}.post-content-raw{white-space:pre-wrap}.post-content img{max-width:100%;height:auto;border-radius:8px}.post-content pre{max-width:100%;overflow:auto;padding:10px;border-radius:8px;background:#f3f5f8;white-space:pre-wrap}.post-content blockquote{margin:12px 0;padding:4px 14px;border-left:4px solid #c9d3e0;color:#52647a}.post-content a{color:#1754b5}.error-text{color:#b42318}.compact-list .post-content,.compact-list .post-content-raw{max-height:160px;overflow:auto}.empty{text-align:center;color:#718096}.empty h3{margin:0;color:#34445a}.empty p{margin:5px 0 0}.log{display:flex;gap:16px;padding:11px 14px;border-radius:8px;background:white;border:1px solid #e0e6ee}.log time{flex:0 0 180px;color:#718096}.log.error span{color:#b42318}.switch{display:flex;gap:10px;align-items:center;margin:18px 0}.switch b{font-size:16px}.loading{padding:60px;text-align:center}
  .focus-shell{max-width:900px;margin:auto}.focus-card{padding:28px}.focus-card .post-content,.focus-card .post-content-raw{min-height:240px;font-size:17px;line-height:1.8}.focus-actions{justify-content:center;margin-top:24px}.focus-actions button{min-width:130px;padding:13px 20px;font-size:15px}.editor-card{max-width:1040px;margin:auto}.editor-card+.editor-card{margin-top:18px}.code-editor{height:280px;background:#111827;color:#e5e7eb;font:13px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace}.editor-card .title-editor{height:190px}.script-label{display:block;margin-top:16px;font-weight:700}.warning{margin:10px 0!important;padding:12px;border-left:4px solid #dc2626;background:#fff1f2;color:#9f1239!important}.danger-confirm{display:flex;align-items:center;gap:8px;color:#9f1239}.inline-check{display:flex;align-items:center;gap:8px;margin:12px 0;color:#34445a}.edit-form{grid-template-columns:minmax(140px,180px) 1fr minmax(180px,240px)}.sync-form,.remote-form{grid-template-columns:repeat(4,1fr)}.openai-form{grid-template-columns:repeat(3,1fr)}.agent-form{grid-template-columns:1.4fr 1fr 1fr}.span-2{grid-column:span 2}.settings-stack{display:grid;gap:18px}.settings-stack .card.narrow{width:100%}.remote-prompt{height:360px}.json-editor{height:110px}.import-editor{height:150px}.plan-editor{height:360px;margin:0}.criteria{height:130px}.key-row{display:flex;gap:8px;align-items:center;margin-top:8px}.key-row button{flex:0 0 auto}
  .preview-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}.preview-grid>div{min-width:0;padding:14px;border:1px solid #dce3ed;border-radius:10px}.preview-grid h3,.plan-card h3,.preview-box h3{margin:0 0 8px;font-size:15px}.preview-grid pre{max-height:360px;overflow:auto;white-space:pre-wrap;word-break:break-word}.plan-original{margin:0}.preview-box{margin-top:18px}.title-change{color:#34445a!important}.title-change b{margin-right:8px}.title-change del{color:#991b1b}.title-change ins{color:#14532d;text-decoration:none;font-weight:600}.muted{margin-top:12px!important;color:#718096!important}
  .diff{max-height:420px;overflow:auto;margin:8px 0 0;padding:10px 0;border:1px solid #dce3ed;border-radius:10px;background:#fbfcfe;font:12.5px/1.6 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;word-break:break-word}.diff span{display:block;padding:0 12px}.diff .add{background:#e7f8ee;color:#14532d}.diff .del{background:#fdecec;color:#991b1b}.diff .same{color:#52647a}.diff .fold{color:#94a3b8;text-align:center;font-style:italic}
  details{margin-top:14px}details>summary{cursor:pointer;color:#1754b5;font-weight:600}.result-box{max-height:420px;overflow:auto;margin:8px 0 0;padding:12px;border-radius:10px;background:#111827;color:#e5e7eb;font:12.5px/1.55 ui-monospace,SFMono-Regular,Consolas,monospace;white-space:pre-wrap;word-break:break-word}
  .note,.plan-badge{margin:10px 0 0!important;padding:8px 10px;border-radius:8px;font-size:13px}.note{background:#f1f5f9;color:#34445a!important}.plan-badge{background:#f3e8ff;color:#5b21b6!important}.note b,.plan-badge b{margin-right:8px}
  .steps{margin:12px 0;padding-left:22px;color:#34445a}.steps li+li{margin-top:4px}.import-summary{margin-top:16px;padding-top:14px;border-top:1px solid #e0e6ee}.stat-row{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0}.stat{padding:4px 10px;border-radius:999px;background:#eef2f7;color:#34445a;font-size:13px}.stat.delete{background:#fee2e2;color:#991b1b}.stat.edit{background:#ede9fe;color:#5b21b6}.stat.keep{background:#dcfce7;color:#14532d}.stat.bad{background:#b42318;color:white}.issue-list{max-height:260px;overflow:auto;margin:8px 0 0;padding-left:20px;font-size:13px;color:#52647a}.issue-list.bad{color:#b42318}
  code{padding:1px 5px;border-radius:5px;background:#eef2f7;font:12.5px ui-monospace,SFMono-Regular,Consolas,monospace;word-break:break-all}
  @media(max-width:760px){.grid.two,.form-row,.preview-grid,.edit-form,.openai-form,.agent-form,.remote-form,.sync-form{grid-template-columns:1fr}.span-2{grid-column:auto}.topbar{padding:18px}.content{padding:14px}.tabs{padding:8px 14px}.post-meta em{margin-left:0}.log{display:block}.log time{display:block;margin-bottom:4px}.focus-card{padding:18px}.focus-card .post-content,.focus-card .post-content-raw{min-height:160px}.focus-actions button{flex:1;min-width:90px}}
`;
