import type { GenerationJob } from './mf-maker-api';
import { publicGenerationError, isReviewError } from './generation-errors.mjs';

export function jobPatch(job: GenerationJob) {
  const common = { jobId: job.id, agentPending: false, cost: job.parameters?.billing?.costYuan, progress: undefined as number | undefined, error: undefined as string | undefined };
  if (job.status === 'failed' || job.status === 'cancelled') return { ...common, status: 'failed' as const, subtitle: job.status === 'cancelled' ? '任务已取消' : '生成失败', error: publicGenerationError(job.errorMessage || job.statusMessage || '任务未完成') as string };
  if (job.status === 'succeeded') return { ...common, status: 'succeeded' as const, subtitle: '任务已完成', progress: 100, mediaDeleted: false, outputAssetId: job.outputAssetId || undefined, outputUrl: job.outputAsset?.url, outputAssetType: job.outputAsset?.type || (job.type === 'video_super_resolution' ? 'video' : job.type) };
  return { ...common, status: 'running' as const, subtitle: isReviewError(job.statusMessage) ? '任务处理中' : job.statusMessage || (job.status === 'pending' ? '正在排队' : '正在生成'), progress: job.progress ?? undefined };
}

/** Accept existing array responses and cursor-paginated lists without losing older jobs. */
export async function readWatchedJobs(read: (path: string) => Promise<unknown>, projectId: string, type: 'image' | 'video' | 'video_super_resolution', ids: string[]) {
  const found = new Map<string, GenerationJob>();
  const wanted = new Set(ids);
  const cursors = new Set<string>();
  let cursor = '';
  do {
    const response = await read(`/projects/${encodeURIComponent(projectId)}/generation-jobs?type=${type}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`) as GenerationJob[] | { items: GenerationJob[]; nextCursor?: string };
    const jobs = Array.isArray(response) ? response : response?.items;
    if (!Array.isArray(jobs)) throw new Error('平台任务列表格式不正确');
    for (const job of jobs) if (job.projectId === projectId && job.type === type && wanted.has(job.id)) found.set(job.id, job);
    if (found.size === wanted.size) break;
    cursor = Array.isArray(response) ? '' : response.nextCursor || '';
    if (cursor && cursors.has(cursor)) throw new Error('平台任务分页游标重复');
    if (cursor) cursors.add(cursor);
  } while (cursor);
  return found;
}

export function needsJobSync(data: { jobId?: string; status?: string; subtitle?: string }) {
  return Boolean(data.jobId && (data.status === 'running' || data.status === 'waiting' || data.subtitle === '读取状态失败'));
}
