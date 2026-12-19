/**
 * 管理页首次打开时展示的默认脚本。
 *
 * 第一个参数是 GET /posts/:id 返回的完整帖子对象；第二个参数 ctx 包含：
 *   ctx.record   本地记录副本（topicTitle、recordType、note 等）
 *   ctx.plan     该帖的编辑计划；有计划的字段不会运行脚本
 *   ctx.topic    话题首帖时为 GET /t/:topic_id.json 的完整对象，否则为 null
 *   ctx.is_topic 是否为话题首帖
 * 返回编辑后的 Markdown 字符串；返回 null 表示保持原样。
 * 默认保持原文不变，避免用户在没有修改脚本时误编辑整个队列。
 */
export const 默认编辑脚本文本 = `(orig_post_full_json, ctx) => {
  const 原文 = String(orig_post_full_json.raw ?? "");

  // 在这里编写替换规则，例如：
  // return 原文.replaceAll("旧内容", "新内容");
  // 不想修改某条时返回 null：
  // if (!原文.includes("旧内容")) return null;
  return 原文;
}`;

/** 仅在编辑话题首帖时运行；普通回帖不会执行这个函数。 */
export const 默认标题编辑脚本文本 = `(orig_topic_full_json, ctx) => {
  const 原标题 = String(orig_topic_full_json.title ?? "");

  // 在这里编写标题替换规则，例如：
  // return 原标题.replaceAll("旧标题", "新标题");
  return 原标题;
}`;
