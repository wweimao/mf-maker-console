import { publicGenerationError, publicErrorFields } from './generation-errors.mjs';

export type AssetType = 'image' | 'video' | 'audio' | 'file';
export type GenerationType = 'image' | 'video' | 'video_super_resolution';
export type GenerationStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface Project {
  id: string;
  name: string;
  description: string | null;
  creatorId: string;
  memberRole: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConsumptionSlice {
  type?: GenerationType;
  typeLabel?: string;
  creatorId?: string;
  creatorName?: string;
  creatorEmail?: string;
  jobCount: number;
  billedJobCount: number;
  totalTokens: number;
  totalCostYuan: number;
  byType?: ConsumptionSlice[];
}

export interface ProjectConsumption {
  totals: ConsumptionSlice;
  byType: ConsumptionSlice[];
  byCreator: ConsumptionSlice[];
}

export interface Asset {
  id: string;
  projectId: string;
  creatorId: string;
  type: AssetType;
  name: string;
  mimeType: string;
  sizeBytes: number;
  source: string;
  inLibrary: boolean;
  tags: string[];
  url?: string;
  prompt?: string | null;
  generationJobId?: string | null;
  createdAt: string;
}

export interface BrowseAssetsResponse {
  items: Asset[];
  nextCursor?: string | null;
}

export interface ImageGenerationParameters {
  resolution: string;
  ratio: string;
  quality?: 'low' | 'medium' | 'high';
  referenceImageAssetIds?: string[];
}

export type VideoMode = 'text_to_video' | 'first_frame' | 'first_last_frame' | 'multimodal';

export interface VideoGenerationParameters {
  videoMode: VideoMode;
  resolution: string;
  ratio: string;
  duration: number;
  generateAudio: boolean;
  firstFrameAssetId?: string;
  lastFrameAssetId?: string;
  referenceImageAssetIds?: string[];
  referenceVideoAssetIds?: string[];
  referenceAudioAssetIds?: string[];
  omniReferenceTaskType?: 'auto' | 'reference' | 'edit' | 'extend';
  outputFormat?: 'mp4' | 'mov';
}

export interface GenerationJob {
  id: string;
  projectId: string;
  creatorId: string;
  type: GenerationType;
  status: GenerationStatus;
  prompt: string;
  model: string;
  parameters: Record<string, unknown> & {
    billing?: {
      kind: GenerationType;
      costYuan: number;
      currency: string;
    };
  };
  sourceAssetId: string | null;
  outputAssetId: string | null;
  outputAsset?: Asset | null;
  errorMessage: string | null;
  progress: number | null;
  stage: string | null;
  statusMessage: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
}

export interface GenerationModel {
  id: string;
  label: string;
  description: string;
  sizeOptions?: string[];
  defaultSizeOption?: string;
  resolutionOptions?: string[];
  ratioOptions: string[];
  durationRange?: { min: number; max: number; default: number };
  generateAudioDefault?: boolean;
}

export interface GenerationModels {
  image: GenerationModel[];
  video: GenerationModel[];
  videoSuperResolution?: GenerationModel[];
}

export interface ConsumptionQuery {
  timeMode?: 'all' | 'day' | 'month' | 'range';
  date?: string;
  month?: string;
  from?: string;
  to?: string;
  creatorId?: string;
  type?: 'all' | GenerationType;
}

export interface AssetBrowseQuery {
  cursor?: string;
  limit?: number;
  type?: AssetType;
  tag?: string;
  q?: string;
  libraryOnly?: boolean;
}

export interface UploadAssetOptions {
  prompt?: string;
  tags?: string;
}

export class MfMakerApi {
  private readonly apiRoot: string;
  constructor(apiRoot = '/api') { this.apiRoot = apiRoot; }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    if (!(init?.body instanceof FormData)) headers.set('Content-Type', 'application/json');
    const response = await fetch(`${this.apiRoot}${path}`, {
      ...init,
      credentials: 'include',
      headers,
    });

    if (!response.ok) {
      const detail = await response.json().catch(() => null) as { error?: { message?: string }; message?: string } | null;
      const message = detail?.error?.message ?? detail?.message ?? `请求失败 (${response.status})`;
      throw new Error(publicGenerationError(message));
    }

    return publicErrorFields(await response.json()) as T;
  }

  listProjects() {
    return this.request<Project[]>('/projects');
  }

  getProject(projectId: string) {
    return this.request<Project>(`/projects/${encodeURIComponent(projectId)}`);
  }

  getProjectConsumption(projectId: string, query: ConsumptionQuery = {}) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== '' && value !== 'all') params.set(key, String(value));
    }
    const suffix = params.size ? `?${params.toString()}` : '';
    return this.request<ProjectConsumption>(`/projects/${encodeURIComponent(projectId)}/consumption${suffix}`);
  }

  browseAssets(projectId: string, query: AssetBrowseQuery = {}) {
    const params = new URLSearchParams();
    if (query.cursor) params.set('cursor', query.cursor);
    if (query.limit) params.set('limit', String(query.limit));
    if (query.type) params.set('type', query.type);
    if (query.tag) params.set('tag', query.tag);
    if (query.q) params.set('q', query.q);
    if (query.libraryOnly) params.set('libraryOnly', 'true');
    const suffix = params.size ? `?${params.toString()}` : '';
    return this.request<BrowseAssetsResponse>(`/projects/${encodeURIComponent(projectId)}/assets/browse${suffix}`);
  }

  getAsset(projectId: string, assetId: string) {
    return this.request<Asset>(`/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}`);
  }

  getAssetUrl(projectId: string, assetId: string) {
    return this.request<{ url: string }>(`/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}/url`);
  }

  uploadAsset(projectId: string, file: File, options: UploadAssetOptions = {}) {
    const body = new FormData();
    body.append('file', file, file.name);
    if (options.prompt?.trim()) body.append('prompt', options.prompt.trim());
    if (options.tags?.trim()) body.append('tags', options.tags.trim());
    return this.request<Asset>(`/projects/${encodeURIComponent(projectId)}/assets`, { method: 'POST', body });
  }

  updateAssetTags(projectId: string, assetId: string, tags: string[]) {
    return this.request<Asset>(`/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ tags: tags.join(',') }),
    });
  }

  listGenerationModels() {
    return this.request<GenerationModels>('/generation/models');
  }

  listGenerationJobs(projectId: string, type: GenerationType) {
    return this.request<GenerationJob[]>(`/projects/${encodeURIComponent(projectId)}/generation-jobs?type=${type}`);
  }

  createImageJob(projectId: string, prompt: string, model: string, parameters: ImageGenerationParameters) {
    return this.request<GenerationJob>(`/projects/${encodeURIComponent(projectId)}/generation-jobs`, {
      method: 'POST',
      body: JSON.stringify({ type: 'image', prompt, model, parameters }),
    });
  }

  createVideoJob(projectId: string, prompt: string, model: string, parameters: VideoGenerationParameters) {
    return this.request<GenerationJob>(`/projects/${encodeURIComponent(projectId)}/generation-jobs`, {
      method: 'POST',
      body: JSON.stringify({ type: 'video', prompt, model, parameters }),
    });
  }

  createVideoFromImage(
    projectId: string,
    prompt: string,
    model: string,
    outputAssetId: string,
    overrides: Partial<VideoGenerationParameters> = {},
  ) {
    return this.createVideoJob(projectId, prompt, model, {
      videoMode: 'first_frame',
      resolution: '720p',
      ratio: 'adaptive',
      duration: 5,
      generateAudio: true,
      firstFrameAssetId: outputAssetId,
      ...overrides,
    });
  }

  cancelGenerationJob(jobId: string) {
    return this.request<GenerationJob>(`/generation-jobs/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' });
  }

  retryGenerationJob(jobId: string) {
    return this.request<GenerationJob>(`/generation-jobs/${encodeURIComponent(jobId)}/retry`, { method: 'POST' });
  }

  hideGenerationJob(jobId: string) {
    return this.request<GenerationJob>(`/generation-jobs/${encodeURIComponent(jobId)}/hide`, { method: 'POST' });
  }
}

export function canUseSameOriginMfMakerApi() {
  if (typeof window === 'undefined') return false;
  return window.location.hostname === '192.168.100.16' && window.location.port === '3000';
}
