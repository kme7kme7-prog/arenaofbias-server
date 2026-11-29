// Categories decide the formats a question can accept.
import { fail } from './http.mjs';

// 游戏 takes one HTML page like 静态网页 and 建模, and is judged by blind vote.
export const CATEGORIES = ['文学', '推理', '静态网页', '建模', '游戏', '音乐'];
export const BACKEND_CATEGORY = '后端';
export const TEXT_CATEGORIES = new Set(['文学', '推理']);
export const AUDIO_CATEGORIES = new Set(['音乐']);
export const TRIAL_CATEGORIES = new Set(['音乐']);
export const AI_JUDGED = new Set(['推理']);
export const isAiJudgedTask = (task) => AI_JUDGED.has(task?.category);
// Domains say what a question is about. They scope browsing and the leaderboard, never formats.
export const DOMAIN_GROUPS = [
  { title: '理工与健康', domains: ['数学', '物理', '化学', '生物', '天文', '计算机技术', '工程技术', '医学健康', '地理环境'] },
  { title: '人文与社会', domains: ['文学艺术', '哲学', '历史文化', '教育学习', '经济金融', '商业管理', '法律政务', '社会生活'] },
  { title: '空间与产品', domains: ['建筑', '自然景观', '交通与机械', '产品与品牌'] },
  { title: '生活与娱乐', domains: ['游戏娱乐', '生活服务', '餐饮美食', '旅游出行', '运动体育'] },
];
export const DOMAINS = DOMAIN_GROUPS.flatMap((group) => group.domains);
export const GUIDED_DOMAIN_GROUPS = [
  ...DOMAIN_GROUPS,
  { title: '其他', domains: ['其他'] },
];
export const GUIDED_DOMAINS = GUIDED_DOMAIN_GROUPS.flatMap((group) => group.domains);
export const MAX_DOMAINS = 2;
export const isTrialCategory = (category) => TRIAL_CATEGORIES.has(category);
export const isTrialTask = (task) => isTrialCategory(task?.category);
export const defaultTemplates = (category) => TEXT_CATEGORIES.has(category) ? ['text'] : AUDIO_CATEGORIES.has(category) ? ['audio'] : ['static', 'vite'];
export const isPdfTask = (task) => Boolean(task && (task.subcategory === 'PDF' || (Array.isArray(task.templates) && task.templates.length === 1 && task.templates[0] === 'pdf')));
export const templatesOf = (task) => isPdfTask(task) ? ['pdf'] : task?.templates?.length ? task.templates : defaultTemplates(task?.category);
// Community text questions have templates but no kind field.
export const isTextTask = (task) => Boolean(task && (task.kind === 'text' || templatesOf(task).every((type) => type === 'text')));
export const isAudioTask = (task) => Boolean(task && (AUDIO_CATEGORIES.has(task.category) || templatesOf(task).every((type) => type === 'audio')));
export const compatibleTemplates = (category, templates) => Array.isArray(templates) && templates.length > 0
  && (TEXT_CATEGORIES.has(category) ? templates.length === 1 && templates[0] === 'text'
    : AUDIO_CATEGORIES.has(category) ? templates.length === 1 && templates[0] === 'audio'
    : category === '静态网页' && templates.includes('pdf') ? templates.length === 1 && templates[0] === 'pdf'
    : templates.every((type) => ['static', 'vite'].includes(type)));

export function requireCategory(category) {
  if (!CATEGORIES.includes(category)) fail(400, '请选择题目分类');
  return category;
}

// One or two listed domains, duplicates folded.
export function requireDomains(domains) {
  const unique = Array.isArray(domains) ? [...new Set(domains)] : [];
  if (!unique.length) fail(400, '请选择所属领域');
  if (unique.length > MAX_DOMAINS || unique.some((domain) => !GUIDED_DOMAINS.includes(domain))) fail(400, `所属领域为 1–${MAX_DOMAINS} 个，且须在列表内`);
  return unique;
}
