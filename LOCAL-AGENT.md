# MinIO 与本地 Agent

## 事务画布 2.0（2026-10-22已切换）

以 `status.canvasStorage=sqlite` 为启用依据。新版 CLI/MCP 直接读写画布，不依赖浏览器执行编辑；当前状态、操作回执及任务记录持久保存在 SQLite，MinIO 保存媒体与定期快照/数据库备份。完整浏览器草稿改存 IndexedDB。公司接口仍需 Chrome 登录连接。

新增 `canvas_batch` 原子批量编辑，最多200项；独立节点/字段可并发合并，真实依赖冲突返回409，`request_status` 也能查询编辑回执。下载版2.1共29个MCP工具。详情及迁移、验证、切换说明见 [TRANSACTIONAL-CANVAS.md](TRANSACTIONAL-CANVAS.md)。下文旧版“本机与MinIO选择覆盖”的流程仅供历史排查，不适用于新版事务画布；不能自动覆盖任一副本。

## 已接入

- 打开 `http://localhost:3000/`，右上角显示 MinIO 保存状态。同一个公司项目可创建多张画布；“原画布”沿用原有浏览器和 MinIO 存储位置，新画布使用各自的独立存储位置与版本历史。画布保存、素材、任务和费用仍按公司项目隔离。
- 首次接入把当前打开项目的画布保存到 MinIO；其他项目在切换过去时保存。不读取未打开浏览器的历史存储。
- 当前画布用到的图片、视频、音频自动排队归档；新上传素材、Agent 生成结果也自动归档。不会整库下载公司素材，更不会移动/删除公司原件。
- 已归档媒体优先从本机播放，不再依赖公司的短期签名地址。公司删除素材不会同时删除 MinIO 副本；画布已标记“素材已删除”的节点仍要求替换。
- 本机画布与 MinIO 不同会暂停覆盖，点存储按钮选择“恢复 MinIO 画布”或“保留本机画布”。恢复前会在浏览器保留本机快照。
- 图片和视频由公司后台生成，费用仍按明确的 `projectId` 结算。MinIO 本身不是生成引擎。

## 连接条件

新增报错展示规则（待切换）：审核相关错误详情不再向画布、CLI/MCP透传，明确涉及图片显示“图片错误”，明确涉及文本显示“文本错误”，无法区分或同时涉及两者显示“生成错误”。普通网络、权限、模型、存储和版本冲突报错不改。失败/取消/unknown状态、任务ID、费用和用户提示词不改变，不自动重试，也不修改公司原始任务或批量清理历史存档。运行中的相关处理阶段显示“任务处理中”，不误标失败。旧节点错误在新版界面显示时同样转换。

2026-11-09验证：174项全量回归、TypeScript和相关静态检查通过；Chrome桥接响应与提交失败、API历史任务、旧节点显示均有覆盖。隔离网关实测CLI/MCP反馈为“文本错误”且状态仍failed、提示词保持原文；删除节点保护及30工具握手一并通过，未发起计费任务。前端容器补齐仅构建期Agent测试依赖，output目录仅从镜像构建排除，本机素材文件不删除。新版本仍需确认后切换。

Docker Desktop 运行；在装有原 Chrome 扩展的 Chrome 中打开公司网站并登录，同时保持本地画布页面打开。不需更新扩展，也不读取/复制 Cookie。浏览器休眠、关闭或断网时连接可能中断：读操作可重试，付费提交绝不自动重发。

网关重启后新版画布会自动续接本机会话。后台返回 `Remote deliverable has expired or is unavailable` 的素材已经无法由公司接口取回，不能声称已备份；这些项目保留错误记录并降低重试频率。媒体只允许从 `compose.yaml` 中列出的公司存储地址读取，不跟随任意重定向；新增云媒体域名应先确认来自公司素材接口，再按精确域名加入 `MEDIA_ORIGINS`。

仅监听本机 `127.0.0.1:3000`，地址不要改成其他端口或 LAN IP。MinIO S3 和管理控制台仅容器内部可达。随机凭据首次启动生成在 `local-secrets` Docker 卷中，不在源码、MCP 配置、命令参数或日志中。

## CLI

### 删除节点（待切换的新版本）

2026-11-09验证：169项自动测试、TypeScript和相关源码静态检查通过。新版gateway镜像构建完成；隔离环境中已实际验证CLI预览、MCP预览/执行、缺少确认拒绝、删除回执跨重启重放及30工具握手。仅删除隔离临时数据库中的测试节点，未删除任何用户节点、公司素材或MinIO媒体。生产网关尚未重启。

新增 `canvas_delete_nodes`，CLI和MCP参数一致，无需浏览器，切换后共30个MCP工具。先确认项目+画布并 `canvas_read`，再用最新revision预览：

```powershell
node scripts/agent.mjs canvas_delete_nodes --file delete-nodes.json
```

```json
{"projectId":"PROJECT_ID","canvasId":"CANVAS_ID","requestId":"delete-preview-001","expectedRevision":"READ_REVISION","nodeIds":["NODE_ID"],"preview":true}
```

预览返回 nodes、edges、affectedNodeIds、deletedNodeCount、deletedEdgeCount，未写画布。把确切范围给用户确认后，以同一版本、范围和独立稳定requestId提交 `preview:false, confirmDelete:true`；若其间画布改变，先重读重新预览。执行后 `request_status` 可查回执，原请求原样重试不会再次删除。

仅删除指定节点及相连边，不沿边删除文本/参考/下游，不删除公司素材、MinIO媒体或已提交任务。非空分组默认拒绝，可先解组后删空框，或明确 `includeChildren:true` 预览并删除全部嵌套成员；不按视觉框推断成员。选中组和全部成员也可显式逐项指定。执行中、提交待核对节点，或会被改变输入的正在执行下游会拒绝。删除输入可能改变后续 @ 编号，需重新核对引用，工具不会擅自重写提示词。暂不允许在canvas_batch中混入删除。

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

其他命令：`jobs`（projectId/type/cursor）、`archive_asset`（projectId/assetId）、`archives`（projectId）、`canvas_get`（projectId/canvasId）。`assets` 支持 q、tag、type、cursor；人物参考图用 type=image、完整人物 tag 精确匹配，沿 nextCursor 读完，返回项的 id 用作 assetId。多张同标签图片必须进一步选定，不能默取第一张。`archives` 返回本机播放地址及失败原因。

## CLI / MCP 下载到本机（2.1）

新增 `download_asset`（单个图片/视频/音频）和 `download_zip`（多个素材或画布选区打包）。通过本机 `scripts/agent.mjs` 调用，必须提供 `outputPath` 绝对文件路径；不覆盖已有文件，成功返回 `saved:true`、`bytes` 和 `sha256`。优先读取 MinIO，缺副本时才通过公司连接取回，不重新生成。

```powershell
node scripts/agent.mjs download_asset --file download-one.json
node scripts/agent.mjs download_zip --file download-batch.json
```

单文件请求示例（编号和路径需替换）：

```json
{"projectId":"PROJECT_ID","assetId":"ASSET_ID","outputPath":"F:/exports/图片.png"}
```

批量请求示例：

```json
{"projectId":"PROJECT_ID","assetIds":["ASSET_ID_1","ASSET_ID_2"],"outputPath":"F:/exports/本期结果.zip"}
```

也支持 `canvasId + nodeIds` 指定节点或真分组，不能与 `assetIds` 混用。完整参数、边界和验收规则见[下载参考](integrations/deepseek-harness/skills/mf-canvas-create/references/downloads.md)。下载版共29个MCP工具，配置不变，切换网关后重连发现新工具。网页下载仍跟随浏览器设置，未改动。

自检：`node scripts/check-downloads.mjs`，仅创建随机诊断命名空间中的微型测试图片及本机临时输出，结束后清理，不触碰现有画布或计费任务。

### 下载版验证记录（2026-10-22）

160项测试、TypeScript及新增文件静态检查通过，gateway镜像已构建。隔离网关中完成29工具握手、24并发事务与重启恢复检查；真实主机CLI/MCP完成中文路径单文件和两文件ZIP落盘、字节/SHA256、同名保护、并行status及错误清理检查。测试媒体及临时输出已清理；没有发起付费生成，也没有改现有画布。切换前应确认其他Agent停稳，再更新生产gateway；隔离验证不代表已切换。

不重启生产网关的主机联调方式（仅本项目的现有MinIO网络/凭据卷适用）：先运行 `docker compose -f agent/download-smoke.compose.yaml up -d --wait`，在独立PowerShell进程中把 `COMPOSE_FILE` 设为该文件的绝对路径后运行 `node scripts/check-downloads.mjs`，结束后仅对该测试compose文件执行 `down`。不要使用 `down -v`，也不要把测试环境变量留给日常Agent进程。

## MCP

### 已安装的影流插件：节点优先

本机已创建并安装 `mf-canvas@personal`（影流画布），参考 LibTV 的“插件＋技能＋MCP”接入结构，但不使用其账号、服务器或计费。刷新 Chrome 画布并在 Codex 新建任务后使用插件。来源位于 `C:/Users/ZJ250701/plugins/mf-canvas`，不是 LibTV 官方插件。

默认流程是 `projects → canvases → 确认项目与画布 → canvas_read → canvas_create_node → canvas_connect → canvas_update_node → canvas_generate → request_status`。用户可说项目/画布中文名称，不必记 ID。结果留在原生成节点，可继续连到视频节点作为首帧。每步修改前重新 canvas_read，将返回的 revision 作为 expectedRevision，防止覆盖同时发生的人工修改。

- `canvases`：列出某项目所有画布及历史预设目标。`canvas_set_target` 仅保留预设元数据；不能代替各 Agent 显式传 canvasId。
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

以上节点读取和修改均须显式提供 projectId、canvasId；不再回退到共享预设，避免多个 Agent 改错目标。保持至少一个已连接新版 Chrome 画布及已登录公司页面；已存 MinIO 的其他项目/画布可后台操作，无需用户切换观看。不会擅自更换项目、画布或费用归属。

### 多 Agent 并行（2026-10-20）

- 每个 Agent 在用户确认项目名+画布名后，固定该组 ID；节点工具必须每次显式传入，原画布也传 canvasId=default。requestId 在同项目内应唯一，建议加 Agent/画布前缀；同一次逻辑请求重试仍复用原 ID。
- 请求优先路由到正在查看该项目+画布的标签，读取实时编辑状态；其次同项目标签，最后支持跨项目后台处理的新标签。已认领的请求不转交或重放。只有旧版标签时，其他项目仍需先打开或刷新新版。
- 网关及浏览器按项目+画布分别排队；不同目标并行，同目标依次执行。并行 Agent 读取同一旧 revision 后修改，同样只允许先提交者成功，其他必须重读后重新规划，不自动覆盖。
- 后台画布与当前画布采用相同的三方核对：本机仍等于已同步基线时，读取较新 MinIO；仅本机修改时读取本机工作稿，下次 CAS 保存一并保留；双方都修改则阻止操作并提示用户选择。只读 canvas_read 不写存储，也不切换界面。缺失基线且内容不同仍需人工处理，不能猜测覆盖。
- 后台写入成功后同时更新本机副本、确认版本与同步基线；PUT 等待期间发生的本机新编辑不覆盖。任务结果最多四路交付，不因另一项目暂时不通而全部停住。
- status 新增 connectedCanvases（在线标签的项目/画布及后台能力）、activeCanvasCommands（已进入浏览器队列的画布命令数），用于判断连接；不包含浏览器外等待的全部 Agent 操作。
- 更新需要重启网关、刷新所有保留的创作标签，并让各 Agent 重连 MCP 重新获取工具 schema。正在提交任务时不要重启；历史未知提交不会自动重发。本次不通过收费生成验证并发。

修改节点不计费；canvas_generate 会按公司项目计费。节点删除见前述 canvas_delete_nodes，分组用 canvas_group/canvas_ungroup；仍不提供替换节点素材工具。生成状态 unknown 仍需人工核对，不换 requestId 重发。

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

管理接口版本提供26个工具：原有18个，加上 upload_asset、canvas_create、canvas_duplicate、canvas_rename、canvas_delete_empty、canvas_group、canvas_ungroup、canvas_arrange。事务画布再增 canvas_batch，下载版再增 download_asset、download_zip，当前共29个。CLI 与 MCP 共用实现。完整参数、版本区别和安全边界见 [Agent 管理接口](integrations/deepseek-harness/skills/mf-canvas-create/references/agent-management.md)。

CLI 上传示例（先确认真实 projectId；在 Windows PowerShell 中可用单引号包 JSON）：

```powershell
node scripts/agent.mjs upload_asset --json '{"projectId":"已确认项目ID","requestId":"agentA_upload_001","filePath":"E:/素材/人物参考.png","tags":["人物参考"]}'
```

返回 assetId 后，再在已确认画布创建 assets 节点并连线。MCP 对应调用 upload_asset，参数相同；必须继续使用 host scripts/agent.mjs mcp 启动以支持本机路径。支持 name+base64 但不推荐在模型上下文传大文件。20 MiB 上限沿用前端，文件不会挂载进容器。unknown 查原 request_status，不自动重传。

分组与布局操作使用 canvas_read.revision；改名同时需要 canvas_get.revision 作为 expectedStorageRevision。canvas_arrange 默认 preview=true，接受预览后用最新 revision 和新的应用 requestId、preview=false 保存。移动组通过 canvas_update_node 对组设置 position，成员会随父组移动。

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
