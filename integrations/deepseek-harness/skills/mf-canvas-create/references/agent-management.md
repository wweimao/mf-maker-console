# 素材上传、画布管理、真分组与整理

事务网关补充：先以 `status.canvasStorage=sqlite` 确认新版已切换，再按 [concurrent-canvas.md](concurrent-canvas.md) 操作。CLI/MCP 画布编辑不依赖浏览器；独立节点/字段可并发，关联多步可用 canvas_batch 原子提交。下文单步串行示例仍可使用，但不表示新版禁止独立并发。真实冲突保留双方，不以本机或 MinIO 整图自动覆盖。公司接口仍需 Chrome 登录连接。

仅在用户已确认目标项目（涉及节点时也确认画布）后使用。以运行中 MCP schema 为准；若缺少新工具，停止并请用户完成服务更新与 MCP 重连，不伪造调用。中文名称通过 projects/canvases 匹配，不要求用户背 ID。

## 上传素材

upload_asset 参数：projectId、稳定 requestId、filePath（本机绝对媒体路径）；可选 name、tags（字符串数组）。CLI 和 MCP 都必须由现有 host scripts/agent.mjs 启动，Docker 无法直接读取本机盘符。也支持 name+base64，但不要把大段 base64 放进提示词，优先 filePath。

单文件20 MiB；支持 PNG/JPEG/WebP/GIF/AVIF、MP4/MOV/WebM、MP3/WAV/M4A/OGG/FLAC/AAC，并核对基础文件头；不支持任意文档或远程下载 URL。只上传用户指定的文件，不搜索凭据。公司平台仍校验权限/格式。上传不触发生图/视频，但会占用公司与本机存储。

state=completed 表示公司上传返回并核对成功，assetId 可供 canvas_create_node(kind=assets,assetId=...) 使用；之后 canvas_connect 接到目标生成节点。MinIO 归档单独排队，用 archives 核对，不把“上传完成”当作“归档完成”。上传不会自动创建节点，不会自动生成。

超时、断线、网关重启导致 state=unknown 时，只查原 requestId 的 request_status 并核对素材库，不能换 ID 重传。相同 ID 与内容只执行一次；相同 ID 换内容或标签会拒绝。重试必须保持相同参数；台账不保存本机路径或文件 base64。

## 画布管理

- canvas_create：projectId、全新非default canvasId、title、requestId；新建空画布，旧画布不变。ID 应稳定且唯一。
- canvas_duplicate：projectId、来源 canvasId、全新 targetCanvasId、title、requestId、expectedStorageRevision。只复制 MinIO 已保存版本，不包含未保存本机编辑；存在运行中任务时拒绝。保留素材 ID、参考顺序及真分组，不复制文件字节、不发起生成。
- canvas_rename：projectId、canvasId、title、requestId、expectedRevision、expectedStorageRevision。不切换界面，不修改节点。
- canvas_delete_empty：仅在用户明确确认删除后，传 projectId、canvasId、requestId、expectedStorageRevision、confirmDelete=true。仅支持未被浏览、非default、非预设目标、实时与存储均为空的画布；保留备份。不能借此删除非空画布。

expectedRevision 是 canvas_read 的内容哈希；expectedStorageRevision 是 canvas_get 的 MinIO 修订号，不能互换。复制、删空画布前先 canvas_get；改名前两者都取。新建/复制返回的 revision 也是存储修订号，后续节点编辑仍先 canvas_read。管理请求不确定时查原 request_status，不改 ID 猜测重做。画布列表会后台刷新，不必切换当前画布。

## 真分组

canvas_group：projectId、canvasId、requestId、最新 expectedRevision、nodeId（全新组ID）、nodeIds（至少两个独立根节点）、title。创建真正的 canvasGroup 父节点；成员保存 parentId 和组内相对坐标，原屏幕位置不变，不是画一个无成员关系的装饰框。

移动/改名/改尺寸：canvas_update_node 对组ID设置 position、title 或 size:{width,height}。移动组时成员随动，组内坐标不变；尺寸不能裁掉成员。不要逐个移动组内所有成员造成双重位移。

canvas_ungroup：同一目标与修订信息、groupIds。仅移除组框，保留成员、生成结果及参考连线；内层解组恢复到仍存在的外层组，绝不把“取消分组”解释为删除成员。

## 整理画布

canvas_arrange：同一目标、requestId、最新 expectedRevision、arrange、preview。arrange 支持：
- layout:grid 或 flow；grid 默认4列，flow 按参考依赖从左向右分列；
- nodeIds 可只选部分节点，但必须属于同一父组；不传则整理顶层节点；
- parentId 指定只整理某个真分组的直接成员；
- columns、gapX、gapY、origin:{x,y}。

默认 preview=true，仅返回拟定位置，不写画布、不记录编辑台账。说明会移动哪些节点、组或范围，用户接受后重读 canvas_read，用新的应用 requestId 和 preview=false 应用。不能让工具的默认 origin=0,0 把选区挪到用户不想要的位置；结合现有布局选起点并先预览。组作为整体参与外部整理，成员相对坐标不变。组内整理会扩展组框以容纳成员。

布局只改位置/必要组框尺寸，不改提示词、模型、参数、任务、素材、组成员或参考顺序；依赖折叠后成环则 flow 拒绝，可预览 grid。应用后重读核对位置与连线。新版对独立节点/字段可合并并发修改，分组和布局依赖冲突需重新规划；相关多步可用 canvas_batch 原子提交，不因此自行启动子代理。
