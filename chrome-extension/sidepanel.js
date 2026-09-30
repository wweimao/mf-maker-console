const MF_ORIGIN = 'http://192.168.100.16:3000';

const state = {
  tabId: null,
  projects: [],
  projectId: '',
  models: { image: [], video: [] },
  assets: [],
  imageJobs: [],
  videoJobs: [],
  selectedReferenceIds: new Set(),
  videoSource: null,
  polling: null,
};

const $ = (selector) => document.querySelector(selector);

function setConnection(kind, text) {
  const dot = $('#connection-dot');
  dot.className = `status-dot ${kind === 'live' ? 'status-dot--live' : kind === 'error' ? 'status-dot--error' : 'status-dot--idle'}`;
  $('#connection-text').textContent = text;
}

function showToast(message, timeout = 3200) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(showToast.timer);
  showToast.timer = window.setTimeout(() => { toast.hidden = true; }, timeout);
}

function setBusy(button, busy, label) {
  if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent;
  button.disabled = busy;
  button.textContent = busy ? label : button.dataset.idleLabel;
}

function money(value) {
  return new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: 'CNY',
    minimumFractionDigits: 2,
    maximumFractionDigits: 3,
  }).format(Number(value || 0));
}

function today() {
  const now = new Date();
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

async function findMakerTab() {
  const tabs = await chrome.tabs.query({ url: `${MF_ORIGIN}/*` });
  const tab = tabs.find((item) => item.id && item.url && item.url.startsWith(MF_ORIGIN));
  if (!tab?.id) throw new Error('请先打开并登录 MF-Maker 页面');
  state.tabId = tab.id;
  return tab;
}

async function runInMakerPage(func, args = []) {
  if (!state.tabId) await findMakerTab();
  try {
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: state.tabId },
      world: 'MAIN',
      func,
      args,
    });
    return execution.result;
  } catch {
    state.tabId = null;
    await findMakerTab();
    const [execution] = await chrome.scripting.executeScript({
      target: { tabId: state.tabId },
      world: 'MAIN',
      func,
      args,
    });
    return execution.result;
  }
}

async function callApi(path, init = {}) {
  const result = await runInMakerPage(
    async (requestPath, requestInit) => {
      const response = await fetch(`/api${requestPath}`, {
        ...requestInit,
        credentials: 'include',
        headers: requestInit.body
          ? { 'Content-Type': 'application/json', ...requestInit.headers }
          : requestInit.headers,
      });
      const text = await response.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
      return { ok: response.ok, status: response.status, data };
    },
    [path, init],
  );

  if (!result?.ok) {
    const message = result?.data?.error?.message || result?.data?.message || `请求失败 (${result?.status || 'unknown'})`;
    throw new Error(message);
  }
  return result.data;
}

async function uploadAsset(projectId, file, tags) {
  if (file.size > 20 * 1024 * 1024) throw new Error('当前侧边栏上传暂限 20 MB');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  const base64 = btoa(binary);
  const result = await runInMakerPage(
    async (payload) => {
      const raw = atob(payload.base64);
      const data = new Uint8Array(raw.length);
      for (let index = 0; index < raw.length; index += 1) data[index] = raw.charCodeAt(index);
      const file = new File([data], payload.name, { type: payload.type });
      const form = new FormData();
      form.append('file', file, file.name);
      if (payload.tags) form.append('tags', payload.tags);
      const response = await fetch(`/api/projects/${payload.projectId}/assets`, {
        method: 'POST',
        credentials: 'include',
        body: form,
      });
      const body = await response.json().catch(() => null);
      return { ok: response.ok, status: response.status, data: body };
    },
    [{ projectId, name: file.name, type: file.type || 'application/octet-stream', base64, tags }],
  );
  if (!result?.ok) throw new Error(result?.data?.error?.message || `上传失败 (${result?.status})`);
  return result.data;
}

function fillSelect(element, options, preferredValue) {
  element.replaceChildren();
  options.forEach((option) => {
    const node = document.createElement('option');
    node.value = String(option.value);
    node.textContent = String(option.label);
    element.append(node);
  });
  if (preferredValue && options.some((option) => String(option.value) === preferredValue)) element.value = preferredValue;
}

function selectedModel(type) {
  const id = $(`#${type}-model`).value;
  return state.models[type].find((model) => model.id === id) || state.models[type][0];
}

function updateModelFields(type) {
  const model = selectedModel(type);
  if (!model) return;
  if (type === 'image') {
    fillSelect($('#image-resolution'), (model.sizeOptions || ['2K']).map((value) => ({ value, label: value })), model.defaultSizeOption || '2K');
    fillSelect($('#image-ratio'), model.ratioOptions.map((value) => ({ value, label: value })), '1:1');
  } else {
    fillSelect($('#video-resolution'), (model.resolutionOptions || ['720p']).map((value) => ({ value, label: value })), '720p');
    fillSelect($('#video-ratio'), model.ratioOptions.filter((value) => value !== 'adaptive').map((value) => ({ value, label: value })), '1:1');
    const range = model.durationRange || { min: 4, max: 15, default: 5 };
    const duration = $('#video-duration');
    duration.min = String(range.min);
    duration.max = String(range.max);
    duration.value = String(range.default);
    $('#video-audio').checked = model.generateAudioDefault !== false;
  }
}

function renderModels() {
  fillSelect($('#image-model'), state.models.image.map((model) => ({ value: model.id, label: model.label })), 'seedream-5-pro');
  fillSelect($('#video-model'), state.models.video.map((model) => ({ value: model.id, label: model.label })), 'seedance-2-5');
  updateModelFields('image');
  updateModelFields('video');
}

function renderProjects() {
  const select = $('#project-select');
  fillSelect(select, state.projects.map((project) => ({ value: project.id, label: `${project.name} · ${project.memberRole === 'pm' ? '项目经理' : '创作者'}` })), state.projectId);
  select.disabled = state.projects.length === 0;
  if (!state.projectId && state.projects[0]) state.projectId = state.projects[0].id;
  select.value = state.projectId;
  $('#project-id').textContent = `PROJECT / ${state.projectId || '—'}`;
}

function assetImageUrl(asset) {
  return asset?.url || asset?.outputAsset?.url || '';
}

function createAssetCard(asset, { selected = false, onClick } = {}) {
  const article = document.createElement('article');
  article.className = `asset-card${selected ? ' is-selected' : ''}`;
  const button = document.createElement('button');
  button.type = 'button';
  if (onClick) button.addEventListener('click', onClick);
  const url = assetImageUrl(asset);
  if (url) {
    const image = document.createElement('img');
    image.src = url;
    image.alt = asset.name || '素材';
    image.loading = 'lazy';
    button.append(image);
  } else {
    const placeholder = document.createElement('div');
    placeholder.className = 'asset-placeholder';
    button.append(placeholder);
  }
  const name = document.createElement('p');
  name.textContent = asset.name || asset.id || '未命名素材';
  button.append(name);
  article.append(button);
  return article;
}

function renderReferenceAssets() {
  const grid = $('#image-reference-grid');
  grid.replaceChildren();
  const images = state.assets.filter((asset) => asset.type === 'image').slice(0, 15);
  if (!images.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '当前项目还没有可用图片';
    grid.append(empty);
  }
  images.forEach((asset) => {
    grid.append(createAssetCard(asset, {
      selected: state.selectedReferenceIds.has(asset.id),
      onClick: () => {
        if (state.selectedReferenceIds.has(asset.id)) state.selectedReferenceIds.delete(asset.id);
        else state.selectedReferenceIds.add(asset.id);
        renderReferenceAssets();
      },
    }));
  });
  $('#image-reference-count').textContent = `已选 ${state.selectedReferenceIds.size} 张`;
}

function renderAssetLibrary() {
  const grid = $('#asset-library-grid');
  grid.replaceChildren();
  if (!state.assets.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '当前筛选下没有素材';
    grid.append(empty);
  } else {
    state.assets.forEach((asset) => grid.append(createAssetCard(asset)));
  }
  $('#asset-count').textContent = `${state.assets.length} 个（本页）`;
}

function sourceCandidates() {
  const generated = state.imageJobs
    .filter((job) => job.status === 'succeeded' && job.outputAssetId)
    .map((job) => ({
      id: job.outputAssetId,
      projectId: job.projectId,
      name: job.outputAsset?.name || `生成结果 ${job.id.slice(0, 8)}`,
      type: 'image',
      url: job.outputAsset?.url || '',
      fromJobId: job.id,
    }));
  const library = state.assets.filter((asset) => asset.type === 'image');
  const seen = new Set();
  return [...generated, ...library].filter((asset) => {
    if (seen.has(asset.id)) return false;
    seen.add(asset.id);
    return true;
  });
}

function renderSourcePicker() {
  const grid = $('#source-picker-grid');
  grid.replaceChildren();
  const candidates = sourceCandidates();
  if (!candidates.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '没有可用的图片结果';
    grid.append(empty);
  }
  candidates.forEach((asset) => {
    grid.append(createAssetCard(asset, {
      selected: state.videoSource?.id === asset.id,
      onClick: () => {
        state.videoSource = asset;
        $('#source-picker').hidden = true;
        renderVideoSource();
      },
    }));
  });
}

function renderVideoSource() {
  const card = $('#video-source-card');
  card.replaceChildren();
  if (!state.videoSource) {
    card.className = 'source-card source-card--empty';
    card.textContent = '尚未选择源图片';
    return;
  }
  card.className = 'source-card';
  const url = assetImageUrl(state.videoSource);
  if (url) {
    const image = document.createElement('img');
    image.src = url;
    image.alt = state.videoSource.name || '源图片';
    card.append(image);
  } else {
    const placeholder = document.createElement('div');
    placeholder.className = 'job-thumb';
    card.append(placeholder);
  }
  const copy = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = state.videoSource.name || '生成结果';
  const id = document.createElement('span');
  id.className = 'mono';
  id.textContent = state.videoSource.id;
  copy.append(title, id);
  card.append(copy);
}

function jobLabel(job) {
  const type = job.type === 'video' ? '视频' : '图片';
  const status = { succeeded: '已完成', failed: '失败', pending: '排队中', running: '生成中', cancelled: '已取消' }[job.status] || job.status;
  return `${type} · ${status}`;
}

function renderJobs() {
  const list = $('#jobs-list');
  list.replaceChildren();
  const jobs = [...state.imageJobs, ...state.videoJobs]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, 24);
  if (!jobs.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '当前项目还没有生成任务';
    list.append(empty);
  }
  jobs.forEach((job) => {
    const card = document.createElement('article');
    card.className = 'job-card';
    const url = job.outputAsset?.url || '';
    if (url) {
      const image = document.createElement('img');
      image.src = url;
      image.alt = job.outputAsset?.name || '任务结果';
      card.append(image);
    } else {
      const thumb = document.createElement('div');
      thumb.className = 'job-thumb';
      card.append(thumb);
    }
    const copy = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = job.prompt || job.outputAsset?.name || job.id;
    const status = document.createElement('span');
    status.className = `job-status--${job.status}`;
    const cost = job.parameters?.billing?.costYuan;
    status.textContent = `${jobLabel(job)}${typeof cost === 'number' ? ` · ${money(cost)}` : ''}`;
    const model = document.createElement('span');
    model.textContent = `${job.modelLabel || job.model} · ${new Date(job.createdAt).toLocaleString('zh-CN', { hour12: false })}`;
    copy.append(title, status, model);
    card.append(copy);

    const action = document.createElement('button');
    action.className = 'job-action';
    if (job.type === 'image' && job.status === 'succeeded' && job.outputAssetId) {
      action.textContent = '转视频';
      action.addEventListener('click', () => {
        state.videoSource = {
          id: job.outputAssetId,
          projectId: job.projectId,
          name: job.outputAsset?.name || `生成结果 ${job.id.slice(0, 8)}`,
          url: job.outputAsset?.url || '',
        };
        renderVideoSource();
        activateTab('video');
      });
    } else if (job.status === 'failed') {
      action.textContent = '重试';
      action.addEventListener('click', async () => {
        try {
          setBusy(action, true, '提交中');
          await callApi(`/generation-jobs/${job.id}/retry`, { method: 'POST' });
          showToast('已重新提交任务');
          await loadProject();
        } catch (error) { showToast(error.message); }
        finally { setBusy(action, false, '重试'); }
      });
    } else {
      action.textContent = '—';
      action.disabled = true;
    }
    card.append(action);
    list.append(card);
  });
}

function renderConsumption(consumption) {
  $('#stat-cost').textContent = money(consumption?.totals?.totalCostYuan || 0);
  $('#stat-jobs').textContent = String(consumption?.totals?.billedJobCount || 0);
  const image = consumption?.byType?.find((item) => item.type === 'image');
  const video = consumption?.byType?.find((item) => item.type === 'video');
  $('#stat-type').textContent = `图片 ${image?.billedJobCount || 0} · 视频 ${video?.billedJobCount || 0}`;
}

async function loadAssets(type = $('#asset-type-filter').value || 'image') {
  const response = await callApi(`/projects/${state.projectId}/assets/browse?limit=40&type=${encodeURIComponent(type)}&libraryOnly=true`);
  state.assets = response.items || [];
  renderAssetLibrary();
  if (type === 'image') {
    renderReferenceAssets();
    renderSourcePicker();
  }
}

async function loadProject() {
  if (!state.projectId) return;
  setConnection('idle', '正在读取当前项目…');
  state.selectedReferenceIds.clear();
  state.videoSource = null;
  renderVideoSource();
  $('#project-id').textContent = `PROJECT / ${state.projectId}`;
  const assetType = $('#asset-type-filter').value || 'image';
  const [consumption, assets, imageJobs, videoJobs] = await Promise.all([
    callApi(`/projects/${state.projectId}/consumption?timeMode=day&date=${today()}`),
    callApi(`/projects/${state.projectId}/assets/browse?limit=40&type=${encodeURIComponent(assetType)}&libraryOnly=true`),
    callApi(`/projects/${state.projectId}/generation-jobs?type=image`),
    callApi(`/projects/${state.projectId}/generation-jobs?type=video`),
  ]);
  state.assets = assets.items || [];
  state.imageJobs = imageJobs || [];
  state.videoJobs = videoJobs || [];
  renderConsumption(consumption);
  renderAssetLibrary();
  renderReferenceAssets();
  renderSourcePicker();
  renderJobs();
  setConnection('live', '已连接当前登录的 MF-Maker');
}

async function loadBase() {
  try {
    setConnection('idle', '正在查找已登录页面…');
    await findMakerTab();
    const [projects, models] = await Promise.all([callApi('/projects'), callApi('/generation/models')]);
    state.projects = projects || [];
    state.models = models || { image: [], video: [] };
    if (!state.projects.some((project) => project.id === state.projectId)) state.projectId = state.projects[0]?.id || '';
    renderProjects();
    renderModels();
    await loadProject();
    startPolling();
  } catch (error) {
    setConnection('error', error.message);
    showToast(error.message, 5000);
  }
}

function activateTab(name) {
  document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('is-active', tab.dataset.tab === name));
  document.querySelectorAll('.panel').forEach((panel) => panel.classList.remove('is-active'));
  $(`#panel-${name}`).classList.add('is-active');
}

function startPolling() {
  window.clearInterval(state.polling);
  state.polling = window.setInterval(async () => {
    if (document.hidden || !state.projectId) return;
    try {
      const [imageJobs, videoJobs, consumption] = await Promise.all([
        callApi(`/projects/${state.projectId}/generation-jobs?type=image`),
        callApi(`/projects/${state.projectId}/generation-jobs?type=video`),
        callApi(`/projects/${state.projectId}/consumption?timeMode=day&date=${today()}`),
      ]);
      state.imageJobs = imageJobs || [];
      state.videoJobs = videoJobs || [];
      renderJobs();
      renderSourcePicker();
      renderConsumption(consumption);
    } catch { /* next manual refresh will surface connection errors */ }
  }, 15000);
}

async function submitImage() {
  const button = $('#create-image');
  const prompt = $('#image-prompt').value.trim();
  if (!prompt) return showToast('请先填写画面描述');
  const model = $('#image-model').value;
  try {
    setBusy(button, true, '正在提交…');
    await callApi(`/projects/${state.projectId}/generation-jobs`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'image',
        prompt,
        model,
        parameters: {
          resolution: $('#image-resolution').value,
          ratio: $('#image-ratio').value,
          quality: $('#image-quality').value,
          referenceImageAssetIds: [...state.selectedReferenceIds],
        },
      }),
    });
    showToast('图片任务已创建');
    activateTab('jobs');
    await loadProject();
  } catch (error) { showToast(error.message, 5000); }
  finally { setBusy(button, false, '生成图片'); }
}

async function submitVideo() {
  const button = $('#create-video');
  if (!state.videoSource?.id) return showToast('请先选择一张源图片');
  if (state.videoSource.projectId && state.videoSource.projectId !== state.projectId) return showToast('源图片不属于当前项目，请重新选择');
  const model = $('#video-model').value;
  try {
    setBusy(button, true, '正在提交…');
    await callApi(`/projects/${state.projectId}/generation-jobs`, {
      method: 'POST',
      body: JSON.stringify({
        type: 'video',
        prompt: $('#video-prompt').value.trim(),
        model,
        parameters: {
          videoMode: 'first_frame',
          resolution: $('#video-resolution').value,
          ratio: model === 'seedance-2-5' ? 'adaptive' : $('#video-ratio').value,
          duration: Number($('#video-duration').value),
          generateAudio: $('#video-audio').checked,
          firstFrameAssetId: state.videoSource.id,
          referenceImageAssetIds: [],
          referenceVideoAssetIds: [],
          referenceAudioAssetIds: [],
        },
      }),
    });
    showToast('视频任务已创建');
    activateTab('jobs');
    await loadProject();
  } catch (error) { showToast(error.message, 5000); }
  finally { setBusy(button, false, '生成视频'); }
}

async function handleUpload() {
  const button = $('#upload-asset');
  const file = $('#asset-file').files[0];
  if (!file) return showToast('请先选择文件');
  try {
    setBusy(button, true, '正在上传…');
    await uploadAsset(state.projectId, file, $('#asset-tags').value.trim());
    showToast('素材上传成功');
    $('#asset-file').value = '';
    await loadAssets();
  } catch (error) { showToast(error.message, 5000); }
  finally { setBusy(button, false, '上传到当前项目'); }
}

document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => activateTab(tab.dataset.tab)));
$('#refresh-all').addEventListener('click', () => void loadBase());
$('#project-select').addEventListener('change', async (event) => {
  state.projectId = event.target.value;
  renderProjects();
  try { await loadProject(); } catch (error) { setConnection('error', error.message); showToast(error.message); }
});
$('#image-model').addEventListener('change', () => updateModelFields('image'));
$('#video-model').addEventListener('change', () => updateModelFields('video'));
$('#clear-references').addEventListener('click', () => { state.selectedReferenceIds.clear(); renderReferenceAssets(); });
$('#choose-video-source').addEventListener('click', () => { renderSourcePicker(); $('#source-picker').hidden = false; });
$('#close-source-picker').addEventListener('click', () => { $('#source-picker').hidden = true; });
$('#asset-type-filter').addEventListener('change', async () => {
  try { await loadAssets(); } catch (error) { showToast(error.message); }
});
$('#create-image').addEventListener('click', () => void submitImage());
$('#create-video').addEventListener('click', () => void submitVideo());
$('#upload-asset').addEventListener('click', () => void handleUpload());

void loadBase();
