export type 帖子状态 = "待定" | "待编辑" | "待删除" | "保留" | "已编辑" | "已删除" | "编辑失败" | "失败";
export type 帖子来源 = "同步" | "发帖监听" | "手动" | "旧队列";
export type 删帖方式 = "逐帖" | "批量";
export type 帖子种类 = "回帖" | "话题";
export type 同步类型 = 帖子种类 | "全部";
export type 同步目标 = "待定" | "重新待定" | "待编辑";
export type 审核顺序 = "从新到旧" | "从旧到新";
export type 远程审核失败策略 = "停止" | "跳过" | "重试后停止" | "重试后跳过";
export type 远程审核模式 = "OpenAI" | "自定义";
export type OpenAI接口类型 = "chat" | "responses";
export type OpenAI输出格式 = "json_schema" | "json_object" | "none";
export type 导出范围 = "待定" | "待编辑" | "待定和待编辑";
export type 决定动作 = "delete" | "edit" | "keep" | "ignore";
export type 决定来源 = "Agent" | "LLM" | "远程" | "手动";

/** 逐帖编辑计划：执行批量编辑时优先于编辑脚本。 */
export interface 编辑计划 {
  raw?: string;
  title?: string;
  /** 生成计划时看到的论坛正文；执行前会与当前正文比对，避免覆盖之后的修改。 */
  baseRaw?: string;
  baseTitle?: string;
  source: 决定来源;
  createdAt: number;
}

/** Agent 导入、LLM 和远程 endpoint 共用的单帖决定。 */
export interface 帖子决定 {
  id: number;
  action: 决定动作;
  reason?: string;
  newRaw?: string;
  newTitle?: string;
  baseRaw?: string;
  baseTitle?: string;
}

export interface 帖子记录 {
  key: string;
  id: number;
  ownerUsername: string;
  username: string;
  raw: string;
  cooked: string;
  topicId?: number;
  topicTitle: string;
  topicSlug: string;
  postNumber?: number;
  recordType?: 帖子种类;
  categoryId?: number;
  tags?: string[];
  createdAt: string;
  postUrl: string;
  status: 帖子状态;
  source: 帖子来源;
  lastError: string;
  updatedAt: number;
  replyToPostNumber?: number | null;
  /** raw 来自 GET /posts/:id 的完整正文时记录获取时间；同步得到的摘要没有这个字段。 */
  fullFetchedAt?: number;
  /** 最近一次自动或 Agent 决定的理由。 */
  note?: string;
  noteSource?: 决定来源;
  editPlan?: 编辑计划;
}

export type 新帖子记录 = Omit<帖子记录, "key" | "updatedAt">;

export interface 日志记录 {
  key: string;
  ownerUsername: string;
  time: number;
  level: "info" | "error";
  message: string;
  details?: unknown;
}

export interface 设置 {
  blockPosting: boolean;
  reviewOrder: 审核顺序;
  deleteMode: 删帖方式;
  singleDelayMs: number;
  batchDelayMs: number;
  batchSize: number;
  editDelayMs: number;
  editScript: string;
  topicTitleScript: string;
  fetchDelayMs: number;
  fetchType: 同步类型;
  fetchTarget: 同步目标;
  fetchMinId: string;
  fetchMaxId: string;
  remoteEndpoint: string;
  remoteOrder: 审核顺序;
  remoteFailurePolicy: 远程审核失败策略;
  remoteRetryCount: number;
  remoteDelayMs: number;
  remoteTimeoutMs: number;
  remoteMode: 远程审核模式;
  remoteConcurrency: number;
  reviewCriteria: string;
  editInstruction: string;
  editReason: string;
  openaiBaseUrl: string;
  openaiModel: string;
  openaiApi: OpenAI接口类型;
  openaiResponseFormat: OpenAI输出格式;
  openaiTemperature: string;
  openaiExtraHeaders: string;
  openaiExtraBody: string;
  openaiMaxChars: number;
  llmGenerateEdits: boolean;
  llmOverwritePlans: boolean;
  exportScope: 导出范围;
  exportLimit: number;
  exportFetchFull: boolean;
}

export interface 用户动态 {
  post_id?: number | null;
  username?: string;
  excerpt?: string;
  created_at?: string;
  topic_id?: number;
  title?: string;
  slug?: string;
  post_number?: number;
  category_id?: number;
  tags?: string[];
  [key: string]: unknown;
}

export interface 用户动态响应 {
  user_actions?: 用户动态[];
  load_more_user_actions_url?: string;
}

export interface Discourse帖子 {
  id?: number;
  username?: string;
  raw?: string;
  cooked?: string;
  topic_id?: number;
  topic_slug?: string;
  post_number?: number;
  created_at?: string;
  post_url?: string;
}

export interface 发帖响应 {
  success?: boolean;
  post?: Discourse帖子;
}

export interface 删帖结果 {
  ok: boolean;
  status: number;
  message: string;
  waitMs?: number;
}

export type 完整帖子JSON = Record<string, unknown> & {
  id?: number;
  raw?: string;
  cooked?: string;
  topic_id?: number;
  topic_slug?: string;
  post_number?: number;
  reply_to_post_number?: number | null;
  topic_title?: string;
  updated_at?: string;
};

export type 完整话题JSON = Record<string, unknown> & {
  id?: number;
  title?: string;
  slug?: string;
  category_id?: number;
  tags?: unknown[];
};

/** 原文：没有计划且不运行脚本，内容保持不变。 */
export type 内容来源 = "计划" | "脚本" | "原文";

export interface 编辑预览 {
  帖子: 帖子记录;
  完整数据: 完整帖子JSON;
  原文: string;
  新文: string;
  正文来源: 内容来源;
  完整话题数据?: 完整话题JSON;
  原标题?: string;
  新标题?: string;
  标题来源?: 内容来源;
}
