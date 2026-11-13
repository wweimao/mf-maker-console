# 事务画布与多 Agent（网关 2.0）

先看 `status.canvasStorage`。只有 `sqlite` 表示已启用本页协议；旧版网关需要先完成切换。不能仅凭浏览器已刷新判断迁移完成。

## CLI / MCP 不经过浏览器编辑画布

`canvases`、`canvas_get`、`canvas_read`、节点创建/更新/连线、分组/解组、布局整理和 `canvas_batch` 都直接在本机网关执行。`browserConnected=false` 不妨碍这些已确认目标的画布操作；不要求用户切到目标画布。

`projects`、`models`、`assets`、公司上传、实际图片/视频/超分生成仍使用已登录 Chrome 的公司接口连接。没有连接时仍可整理已确认项目的已存画布，不可声称已查询实时公司权限、模型或提交生成。视频超分的尺寸探测也需要新版浏览器桥接。

SQLite 保存当前节点、连线、分组、修订号、请求回执和任务记录。MinIO 保存素材、版本化画布快照及定期数据库备份。`canvas_get` 在新版读取当前事务数据，不是滞后的 MinIO 快照。浏览器只持有 IndexedDB 草稿。

## 目标、版本与并发

- 每次操作明确传已确认的 `projectId`、`canvasId`；不同 Agent 各自固定目标，不使用当前浏览器画布或共享默认目标代替。
- `expectedRevision` 来自该画布的 `canvas_read.revision`。不同画布的 revision 不通用。
- 网关可合并基于同一旧版本的独立节点或独立字段修改；同字段、分组成员/几何、引用顺序等真实依赖冲突拒绝执行。画布有新版本不等于整张画布都不能继续工作。
- 同一 Agent 仍按“读取→规划→提交→核对”组织逻辑。跨 Agent 独立操作可以并发；不主动添加子代理，也不保证所有生成同时获得公司算力。
- 布局/分组会读取涉及节点及成员关系；冲突时重新读取并重新规划，不能只换 revision 后机械覆盖坐标。
- 生成预检绑定具体提示词、参数和直接参考。其他无关节点的变化不需要重做本次生成；目标输入变化需要重新核对。

## 原子批量编辑

`canvas_batch({projectId,canvasId,requestId,expectedRevision,operations:[...]})` 支持每批 1–200 项：`create`、`update`、`connect`、`group`、`ungroup`、`arrange`。可以先建节点，再在同一批连接新节点。整个批次提交或全部回滚，不生成、不收费。

示意：

```json
{
  "projectId": "已确认项目ID",
  "canvasId": "已确认画布ID",
  "requestId": "本次稳定唯一编号",
  "expectedRevision": "读取到的版本",
  "operations": [
    { "operation": "create", "nodeId": "本次新节点ID", "kind": "prompt", "prompt": "本次文本", "position": { "x": 100, "y": 200 } },
    { "operation": "update", "nodeId": "已有节点ID", "title": "本次标题" }
  ]
}
```

占位值不可执行。先检查实际 schema、范围与授权。整理仍先用 `canvas_arrange(preview:true)` 查看位置，再用单项应用或批次的 `arrange` 原子应用；批次内的 arrange 是实际写入。

## 回执与恢复

写入成功表示修改与回执已共同提交数据库。响应丢失时，使用原 `requestId` 查询 `request_status`；节点编辑也能查询。编辑请求可以原 ID、完全相同参数重放以取得原回执，不创建新节点、不重复应用。

付费生成 `unknown` 继续只核对原请求，不换 ID 重发。公司端没有已核实的幂等能力，因此不声称跨服务严格 exactly-once。同节点已有进行中任务时，新生成请求会被拒绝。

409 需区分同 ID 参数不匹配、真实字段冲突、历史版本过旧。核对原回执和新状态，确认哪些已提交，再重新规划未提交部分；不要重做成功批次。浏览器草稿冲突保留双方，可另存草稿为新画布后采用服务端版本；不能假定本机或 MinIO 永远更新。

`pendingSnapshots` / `snapshotError` 表示 MinIO 快照备份进度，与事务是否提交分开。`databaseBackupAt` / `databaseBackupError` 表示完整数据库备份。归档原文件过期不等于画布冲突，不能为备份失败重新生成。
