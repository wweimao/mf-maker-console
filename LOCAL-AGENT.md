# MinIO 与本地 Agent

## 已接入

- 打开 `http://localhost:3000/`，右上角显示 MinIO 保存状态。同一个公司项目可创建多张画布；“原画布”沿用原有浏览器和 MinIO 存储位置，新画布使用各自的独立存储位置与版本历史。画布保存、素材、任务和费用仍按公司项目隔离。
- 首次接入把当前打开项目的画布保存到 MinIO；其他项目在切换过去时保存。不读取未打开浏览器的历史存储。
- 当前画布用到的图片、视频、音频自动排队归档；新上传素材、Agent 生成结果也自动归档。不会整库下载公司素材，更不会移动/删除公司原件。
- 已归档媒体优先从本机播放，不再依赖公司的短期签名地址。公司删除素材不会同时删除 MinIO 副本；画布已标记“素材已删除”的节点仍要求替换。
- 本机画布与 MinIO 不同会暂停覆盖，点存储按钮选择“恢复 MinIO 画布”或“保留本机画布”。恢复前会在浏览器保留本机快照。
- 图片和视频由公司后台生成，费用仍按明确的 `projectId` 结算。MinIO 本身不是生成引擎。

## 连接条件

Docker Desktop 运行；在装有原 Chrome 扩展的 Chrome 中打开公司网站并登录，同时保持本地画布页面打开。不需更新扩展，也不读取/复制 Cookie。浏览器休眠、关闭或断网时连接可能中断：读操作可重试，付费提交绝不自动重发。

网关重启后新版画布会自动续接本机会话。后台返回 `Remote deliverable has expired or is unavailable` 的素材已经无法由公司接口取回，不能声称已备份；这些项目保留错误记录并降低重试频率。媒体只允许从 `compose.yaml` 中列出的公司存储地址读取，不跟随任意重定向；新增云媒体域名应先确认来自公司素材接口，再按精确域名加入 `MEDIA_ORIGINS`。

仅监听本机 `127.0.0.1:3000`，地址不要改成其他端口或 LAN IP。MinIO S3 和管理控制台仅容器内部可达。随机凭据首次启动生成在 `local-secrets` Docker 卷中，不在源码、MCP 配置、命令参数或日志中。

## CLI

在项目目录执行（主机只需 Node 22+ 和 Docker，无需安装 Agent 依赖）：

```powershell
node scripts/agent.mjs status
node scripts/agent.mjs projects
node scripts/agent.mjs models
node scripts/agent.mjs assets --file assets-query.json
node scripts/agent.mjs generate_image --file image-request.json
node scripts/agent.mjs generate_video --file video-request.json
node scripts/agent.mjs request_status --file status-query.json
```

也支持 `--json '{...}'`。文件路径相对于当前目录，文件由本机读取后经标准输入传入容器，不需要共享本机文件夹。

图片请求示例（项目、模型、素材编号必须先用 `projects`、`models`、`assets` 查询，不可照抄占位值）：

```json
{
  "projectId": "实际项目编号",
  "requestId": "image-20260921-001",
  "confirmPaid": true,
  "model": "实际模型编号",
  "prompt": "将 @图片1 的人物置于雨后街道中",
  "parameters": {
    "resolution": "2K",
    "ratio": "1:1",
    "quality": "high",
    "referenceImageAssetIds": ["同项目图片素材编号"]
  }
}
```

不使用参考图时，删除引用文本并将参考数组设为空。分辨率、比例要使用 `models` 返回的选项。

视频请求将工具改为 `generate_video`，选择视频模型，参数例如：

```json
{
  "videoMode": "first_frame",
  "resolution": "720p",
  "ratio": "1:1",
  "duration": 5,
  "generateAudio": true,
  "firstFrameAssetId": "同项目图片素材编号"
}
```

`text_to_video` 不需素材；`first_last_frame` 需 `firstFrameAssetId` 和 `lastFrameAssetId`；`multimodal` 使用 `referenceImageAssetIds`、`referenceVideoAssetIds`、`referenceAudioAssetIds`。三种 @ 编号分别按各数组顺序从 1 开始，不改写提示词。不支持 `output_format` 等后台未开放参数。输入参考仍需是公司素材 ID，本机文件先用画布上传。

查询请求只需 `{ "projectId": "实际编号", "requestId": "image-20260921-001" }`。

### 避免重复计费

`requestId` 是一次逻辑生成的稳定编号：相同项目、相同编号、相同参数只提交一次，重试返回已存结果。更换参数但沿用编号会被拒绝。每个图片请求只提交一张。

- `state: submitted` 表示公司已返回任务，可每 10 秒调用 `request_status` 查看 `job.status`。`succeeded/failed/cancelled` 是终态。
- `state: unknown` 表示响应丢失或服务中断，不能判断后台是否已经接受；**不要换 requestId 重试**。先用 `jobs` 或公司网站核对。此版本不声称提供跨公司服务的 exactly-once 保证。
- 服务重启会恢复已知任务的状态同步、归档队列；未确认的提交只标记未知，绝不重发。
- 生成结果可从画布“历史生成”添加到画布，CLI/MCP 不擅自改动当前节点布局。

其他命令：`jobs`（projectId/type/cursor）、`archive_asset`（projectId/assetId）、`archives`（projectId）、`canvas_get`（projectId）。`assets` 支持 q、tag、type、cursor；人物参考图用 type=image、完整人物 tag 精确匹配，沿 nextCursor 读完，返回项的 id 用作 assetId。多张同标签图片必须进一步选定，不能默取第一张。`archives` 返回本机播放地址及失败原因。

## MCP

### 已安装的影流插件：节点优先

本机已创建并安装 `mf-canvas@personal`（影流画布），参考 LibTV 的“插件＋技能＋MCP”接入结构，但不使用其账号、服务器或计费。刷新 Chrome 画布并在 Codex 新建任务后使用插件。来源位于 `C:/Users/ZJ250701/plugins/mf-canvas`，不是 LibTV 官方插件。

默认流程是 `projects → canvases → 确认项目与画布 → canvas_read → canvas_create_node → canvas_connect → canvas_update_node → canvas_generate → request_status`。用户可说项目/画布中文名称，不必记 ID。结果留在原生成节点，可继续连到视频节点作为首帧。每步修改前重新 canvas_read，将返回的 revision 作为 expectedRevision，防止覆盖同时发生的人工修改。

- `canvases`：列出某项目所有画布及 Agent 预设目标。`canvas_set_target`：确认后设置 Agent 目标，不切换用户观看的画布。
- `canvas_read`：读取指定画布的节点、连线和参考编号；目标画布可以不是当前正在看的画布。
- `canvas_create_node`：需要 nodeId、kind（prompt/imageGen/videoGen/videoUpscale/assets）、requestId、expectedRevision；可带 title、prompt、position、parameters。素材节点需要同项目 assetId。
- `canvas_update_node`：指定 nodeId 修改 title/prompt/position/parameters。普通生成支持 model、resolution、ratio、quality、videoMode、duration、generateAudio；视频超分参数见下方。素材通过连线引用。
- `canvas_connect`：指定 source/target 建立输入连线，disconnect=true 只移除该连线。连线顺序决定引用编号。
- `canvas_generate`：指定 nodeId、projectId、canvasId、requestId、expectedRevision、confirmPaid=true，生成图片、视频或执行视频超分。参考从实时连线读取，提示词包含尚未失焦保存的输入草稿。提交前再次核对节点内容并锁定任务，结果只回到同一节点。

### Agent 视频超清／超分

创建 `kind=videoUpscale`，连接一个同项目、已完成的视频素材节点或视频生成结果，使用 `models.videoSuperResolution` 返回且已适配的模型。超分不需要提示词，也不重新生成源视频；不提供无节点的付费超分工具。

节点 parameters 支持：model；resolution（裁切 480p/720p）；ratio（source 或 16:9/9:16/1:1/4:3/3:4/21:9）；outputResolution（720p/1080p）；outputFps（整数 30–60）；outputBitrate（low/medium/high）；upscaleZoom、cropX、cropY（0–100，默认 0/50/50）；enhanceStyle（hd/natural）；scene（common/ugc/short_series/aigc/old_film）；bitDepth（8/10/12）。场景仅基础增强模型使用，色深仅专业增强模型使用；720p 裁切只能输出 1080p。

浏览器在 prepare 和 claim 时自动只读获取源视频尺寸，包括非当前可见的目标画布；Agent 不传素材 URL、裁切像素对象或 upscaleSourceMetadata。源视频不可读、过小、归属错误、模型未开放或节点已改变时不会提交。ratio=source 为沿用前端的最近预设比例，并非任意原始比例。

例：创建节点时传 `parameters: {resolution: "480p", ratio: "source", outputResolution: "1080p", outputFps: 30, outputBitrate: "high"}`，再连源视频。每次操作前重读目标画布 revision；只有明确授权后调用 canvas_generate。用 request_status 跟踪原 requestId，或 jobs 的 `type=video_super_resolution` 分页核对；失败/进度/结果留在原节点，成功输出以 video 类型归档 MinIO。网关重启后继续查询已知任务，unknown 不换 ID 重试。

以上操作都须提供 projectId，目标项目必须正在 Chrome 画布中打开；不会自动切换或修改其他项目。目标画布按明确的 canvasId 读写 MinIO，不依赖当前可见画布。如果多个标签打开同一项目，会固定使用其中一个在线标签，避免命令散落到不同画布副本。请尽量只保留一个创作标签。

修改节点不计费；canvas_generate 会按公司项目计费。当前未提供通过 Agent 删除、分组或替换节点素材的工具。生成状态 unknown 仍需人工核对，不换 requestId 重发。

示例提示：

> 使用影流画布，在我指定的项目里创建三个分镜图片节点，连接现有角色参考，填好提示词和参数，先不要生成。

> 生成刚才的第一个分镜；完成后把它连到新建的视频节点作为首帧，视频节点先不要执行。

通用 stdio MCP 客户端配置（按实际路径调整；没有任何密码）：

```json
{
  "mcpServers": {
    "mf-canvas": {
      "command": "node",
      "args": ["C:/Users/ZJ250701/Documents/AI proxy/mf-maker-console/scripts/agent.mjs", "mcp"]
    }
  }
}
```

现提供 18 个工具：原有 11 个查询/后台工具，加上 canvases、canvas_set_target、canvas_read、canvas_create_node、canvas_update_node、canvas_connect、canvas_generate。通用 MCP 配置示例见 `mcp.local.example.json`；本机 Codex 已安装个人插件，无需重复添加相同 MCP。

给 Agent 的指令示例：

> 使用影流画布 mf-canvas，先列出我可访问的项目与当前模型。选择我明确指定的项目，先在画布中新建节点并连接参考；按我授权的数量执行节点，保持 requestId 不变，等待原节点显示结果并确认 archives 中的本机副本。不要修改或删除其他项目的数据。

## 部署与备份

见 DOCKER.md。数据在 `mf-maker-console_minio-data` 卷；凭据在 `mf-maker-console_local-secrets`。重建镜像/容器保留这些卷。不要运行 `docker compose down -v`。MinIO 对象版本历史会增长，需要定期把卷备份到另一块盘；同机副本不等于异地备份。

MinIO 社区项目已归档，当前锁定官方历史镜像及摘要，仅作本机单节点私有存储；不应把这一部署原样暴露到局域网/公网。若需长期团队服务，应另行评估受维护的 S3 实现及认证方案。

参考：[MinIO 官方仓库](https://github.com/minio/minio)、[MinIO JS SDK](https://github.com/minio/minio-js)、[MCP TypeScript SDK v1](https://github.com/modelcontextprotocol/typescript-sdk/tree/v1.x)。

## 验证记录（2026-09-21）

62 项自动测试、类型检查、生产构建通过。真实只读连接已读取 5 个公司项目及模型；首次归档已确认 1 份画布、35 张图片和 3 个视频共 146476381 字节持久化在 MinIO。容器重建后读回成功。

`node scripts/check-agent.mjs` 检查主机侧 MCP 握手、18 个工具及状态调用；`docker compose exec -T gateway node smoke.mjs` 检查版本化 JSON、冲突拒绝、媒体下载/读回、字节范围、请求认证及禁止任意媒体来源。集成测试仅使用随机隔离测试对象，结束后清理自身测试版本，不删除用户数据。尚未实测新的 CLI/MCP 付费生成，验证过程未提交付费任务。

节点测试覆盖创建/更新/连线、图片结果转视频首帧、跨项目/循环引用拒绝、实时内容冲突、标签路由、节点锁定与原节点结果回填、相同请求仅提交一次。付费生成链路使用模拟后台验证，未在公司平台发起收费测试。MCP 检查已更新为 18 个工具。
