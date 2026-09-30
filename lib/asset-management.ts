import type { Asset } from './mf-maker-api';

export type AssetEdit = { kind: 'rename'; oldTag: string; name: string } | { kind: 'add'; text: string };
export function editAssetTags(tags: string[], edit: AssetEdit) {
  const existing = [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
  if (edit.kind === 'add') {
    const added = edit.text.split(/[,，;；\n]+/).map((tag) => tag.trim()).filter(Boolean);
    if (!added.length) throw new Error('请输入至少一个标签');
    return [...new Set([...existing, ...added])];
  }
  const name = edit.name.trim();
  if (!name) throw new Error('请输入新标签名称');
  if (!existing.includes(edit.oldTag)) throw new Error('原标签已被修改，请关闭窗口并刷新素材库后重试');
  return [...new Set(existing.map((tag) => tag === edit.oldTag ? name : tag))];
}

export function tagPayload(tags: string[]) {
  const value = tags.join(',');
  if (value.length > 1000) throw new Error('标签总长度不能超过 1000 个字符');
  return value;
}

type Request = <T>(path: string, init?: { method?: string; body?: string }) => Promise<T>;
export function assetEndpoint(projectId: string, asset: Pick<Asset, 'id' | 'projectId'>) {
  if (!projectId || asset.projectId !== projectId) throw new Error('不能修改其他项目的素材');
  return `/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(asset.id)}`;
}

export async function saveAssetTags(request: Request, projectId: string, asset: Asset, edit: AssetEdit) {
  const path = assetEndpoint(projectId, asset);
  const latest = await request<Asset>(path);
  if (latest.id !== asset.id || latest.projectId !== projectId) throw new Error('素材身份不匹配，请刷新后重试');
  const tags = editAssetTags(latest.tags ?? [], edit);
  const result = await request<Asset>(path, { method: 'PATCH', body: JSON.stringify({ tags: tagPayload(tags) }) });
  if (!result || result.id !== asset.id || result.projectId !== projectId || !Array.isArray(result.tags)) {
    throw new Error('后台未返回有效的更新结果，请刷新素材库确认');
  }
  return { ...latest, ...result, url: result.url || latest.url || asset.url };
}

export function assetManagementError(error: unknown) {
  const message = error instanceof Error ? error.message : '操作失败';
  if (/403|forbidden|无权|权限不足|没有权限|permission denied/i.test(message)) return '当前账号没有操作这项素材的权限，后台已拒绝，本地素材未作更改。';
  if (/401|unauthorized|未登录/i.test(message)) return '公司网站登录已失效，请重新登录后再试。';
  return message;
}
