# MF-Maker 接口结构（已验证）

## 项目是顶层隔离边界

所有业务数据都以 `projectId` 作为第一层路径：

- 项目：`GET /api/projects`
- 项目详情：`GET /api/projects/{projectId}`
- 项目成员：`GET /api/projects/{projectId}/members`
- 项目消耗：`GET /api/projects/{projectId}/consumption`
- 项目素材：`/api/projects/{projectId}/assets/*`
- 项目生成任务：`/api/projects/{projectId}/generation-jobs`
- 项目成品：`/api/projects/{projectId}/resources`

新前端切换项目时必须同时清空已选素材、分页游标、任务列表和费用数据，再用新的 `projectId` 重新加载。提交任务前应再次确认所有参考素材的 `asset.projectId` 与当前项目一致。

## 结算

`GET /api/projects/{projectId}/consumption` 支持以下筛选：

- `timeMode=day&date=YYYY-MM-DD`
- `timeMode=month&month=YYYY-MM`
- `timeMode=range&from=YYYY-MM-DD&to=YYYY-MM-DD`
- `creatorId`
- `type=image|video`

响应包含 `totals`、`byType`、`byCreator`。成功任务的实际费用也会写在生成任务的 `parameters.billing.costYuan` 中。

## 素材

- 浏览：`GET /api/projects/{projectId}/assets/browse?limit=40&type=image&libraryOnly=true`
- 单个素材：`GET /api/projects/{projectId}/assets/{assetId}`
- 临时访问地址：`GET /api/projects/{projectId}/assets/{assetId}/url`
- 上传：`POST /api/projects/{projectId}/assets`
  - `multipart/form-data`
  - `file`（必填）
  - `prompt`（可选）
  - `tags`（可选，逗号分隔）
- 修改标签：`PATCH /api/projects/{projectId}/assets/{assetId}`，JSON `{ "tags": "标签1,标签2" }`（后台要求字符串，最长 1000 字符）

素材返回 `id`、`projectId`、`type`、`source`、`inLibrary`、`tags`、`url`、`generationJobId` 等字段。生成结果也是素材，`source=generation`。

## 图片生成

`POST /api/projects/{projectId}/generation-jobs`

```json
{
  "type": "image",
  "prompt": "...",
  "model": "seedream-5-pro",
  "parameters": {
    "resolution": "2K",
    "ratio": "1:1",
    "quality": "high",
    "referenceImageAssetIds": ["asset-id"]
  }
}
```

图片输出格式由 MF-Maker 与所选模型决定。请求中不要发送 `output_format`、`input_fidelity` 或 `output_compression`，否则部分模型会以“不支持的生成参数”拒绝任务。

成功后任务返回 `outputAssetId`。这个 ID 就是后续视频任务可以直接引用的源图片，无需重新上传。

## 视频生成

同一个生成接口，`type=video`。主要参数：

- 模式：`text_to_video`、`first_frame`、`first_last_frame`、`multimodal`
- `resolution`、`ratio`、`duration`、`generateAudio`
- 首帧：`firstFrameAssetId`
- 尾帧：`lastFrameAssetId`
- 多模态：`referenceImageAssetIds`、`referenceVideoAssetIds`、`referenceAudioAssetIds`

普通 Seedance 模型最多支持 10 张参考图、3 个参考视频、3 个参考音频；Seedance 2.5 最多支持 30 张参考图、10 个参考视频、10 个参考音频。

“生成图片 → 生成视频”的最短链路：

1. 图片任务成功，读取 `outputAssetId`。
2. 创建视频任务，设置 `videoMode=first_frame`。
3. 把图片的 `outputAssetId` 填入 `firstFrameAssetId`。
4. 视频费用由接口路径中的同一个 `projectId` 结算。

## 登录与部署限制

原站接口使用登录 Cookie，并且跨域响应只允许原站来源。因此独立域名的前端不能直接复用当前登录状态。正式接入推荐把新界面部署到原站同源路径，或由原站反向代理到新前端；这样浏览器会自动携带现有登录状态，无需读取或复制 Cookie。
