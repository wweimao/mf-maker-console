// Public wording only: keep task states/IDs and original server-side records intact.
const reviewError = /审核|审查|内容检测|内容(?:不合规|违规)|敏感(?:内容|信息)|moderation|content[_.\s-]*(?:filter|policy|safety|risk)|risk[_.\s-]*content|data[_.\s-]*inspection[_.\s-]*failed|safety[_.\s-]*(?:check|filter|violation)|sensitive[_.\s-]*(?:content|information)|privacy[_.\s-]*information|responsible[_.\s-]*ai|\bNSFW\b/i;

export function isReviewError(message) {
  return typeof message === 'string' && reviewError.test(message);
}

export function publicGenerationError(message) {
  if (!isReviewError(message)) return message;
  // Classify only explicit modality evidence; never infer from the chosen generation model.
  const image = /image|图片|图像|首帧|尾帧|参考图/i.test(message);
  const text = /text|prompt|文本|提示词|文字/i.test(message);
  return image && !text ? '图片错误' : text && !image ? '文本错误' : '生成错误';
}

/** Sanitize diagnostic fields, not user prompts, titles, tags, IDs or parameters. No mutation. */
export function publicErrorFields(value, diagnostic = false) {
  if (typeof value === 'string') return diagnostic ? publicGenerationError(value) : value;
  if (Array.isArray(value)) return value.map(item => publicErrorFields(item, diagnostic));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => {
    const active = ['pending', 'running'].includes(value.status);
    if (active && ['statusMessage', 'subtitle', 'stage'].includes(key) && isReviewError(item)) return [key, '任务处理中'];
    const errorField = /^(?:error|errors|errorMessage|errorCode|lastError|statusMessage|subtitle|stage)$/.test(key);
    return [key, publicErrorFields(item, diagnostic || errorField)];
  }));
}
