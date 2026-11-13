# 事务画布 2.0

启用标志：`status.canvasStorage === "sqlite"`。仅构建镜像、刷新网页或重连 MCP 均不代表网关已经完成切换。

## 数据与连接

- 网关使用 Node 内置 SQLite，`WAL`、`synchronous=FULL`，短事务提交。数据库为 `/data/canvas.sqlite`，持久卷为 `canvas-database`。只运行一个拥有该数据库的网关；不在多个容器中共享同一数据库文件。
- 节点和连线按实体存储；只更新改变的实体。分组是节点父子关系。浏览器/CLI/MCP 共用服务端状态。
- 操作、事件及回执同事务提交；生成的节点认领与提交前任务记录也同事务提交。网络请求不放进数据库事务。
- Chrome 仍承接公司的登录接口、素材上传和视频尺寸探测。已存画布的读取、节点编辑、分组、整理及已知本机项目的画布管理不需要浏览器。新公司项目权限、实时模型/素材和付费生成需要公司连接。
- 浏览器草稿、待发变更及迁移备份进入 `mf-canvas-drafts` IndexedDB。完整画布不再写 localStorage。旧 localStorage 内容保留，迁移不会清理浏览器数据。

## 并发协议

工具参数继续使用明确的 projectId、canvasId、稳定 requestId、expectedRevision。新版修订号属于特定画布，不能跨画布复用。

基于旧版本的命令先恢复其基线，计算操作的字段变化，并核对依赖范围。独立节点及独立字段可以合并；同字段、参考顺序、分组成员和几何依赖冲突返回409。布局整理检查被选节点及祖先关系。保留最近4096个操作的可逆变更；超过范围需重新读取。

`canvas_batch` 每批1–200项，支持 create/update/connect/group/ungroup/arrange，全部提交或回滚，不生成。批次内可引用刚创建的节点。布局预览仍使用 canvas_arrange 的 preview=true，batch 中的 arrange 是实际应用。

浏览器每750ms轮询当前画布的增量事件；积压过多时取新基线并合并草稿。草稿另以500ms节奏保存，不等待网络请求。切换画布/提交生成前排空当前编辑；明确冲突保留双方，可将草稿另存画布。不能按“某一整张画布永远优先”自动覆盖。

编辑的 request_status 可查询事务回执。网络异常重放完全相同的编辑请求，返回原回执。409 冲突需重新读取规划。付费生成 unknown 不自动重提；公司端未提供已验证的幂等协议，因此不保证跨公司服务 exactly-once。

## MinIO 备份

每30秒将有变更的画布写入原 MinIO 键，使用已启用的对象版本历史；状态中的 pendingSnapshots/snapshotError 与数据库提交状态分开。每15分钟用 SQLite 在线备份 API 将完整数据库写入 `system/database-backups/*.sqlite`，包含回执和任务记录。启动时也执行一次完整数据库备份。

MinIO 继续挂载 `F:/03 Resources(资源)/miniO`。不要直接把 SQLite 放进 MinIO 管理的对象目录。恢复数据库应暂停网关，将备份恢复到独立位置校验，再替换整个数据库；不要在运行中只复制主 .sqlite 文件而遗漏 WAL。异盘备份仍由用户的磁盘备份策略保障。

## 迁移与切换

1. 构建 canvas/gateway；运行单元测试、类型检查和 lint。
2. 运行 `docker compose run --rm --no-deps --entrypoint node gateway --experimental-strip-types verify-migration.mjs`。它只读现有 MinIO，在临时 SQLite 中核对每张画布的规范化内容、名称与计数，保留历史孤立连线，不自动修复原画布。
3. 隔离 HTTP 检查：`docker compose run --rm --no-deps --entrypoint node gateway --experimental-strip-types transaction-smoke.mjs`。使用临时数据库；后台写入/公司请求关闭，只有随机 smoke 命名空间在 MinIO 中创建并清理测试对象。
4. 多 Agent 场景先完成构建和验证；确认运行中 Agent 已停稳后，再执行 `docker compose up -d --no-build --wait --wait-timeout 60 canvas gateway`。不删除 MinIO、数据库或 secrets 卷。
5. 刷新所有旧网页标签，重连 Agent MCP。用 status 确认 sqlite；确认项目/画布后再继续创作。

首次切换从 MinIO 导入当前已保存画布；保留 MinIO 原版本。浏览器未提交草稿在刷新后导入 IndexedDB，再做三方合并；冲突保留双方。不能声称未读到的浏览器草稿已迁入服务器。

2026-10-22 只读迁移核对：5张画布、1232个节点、1522条连线、26个组、645条任务/上传/管理记录，规范化内容一致。原画布有1条历史孤立连线，迁移原样保留，后续操作禁止新增孤立连线。此数字为当时快照，不代表后续 Agent 没有继续修改。

2026-10-22 15:21（北京时间）完成生产切换：canvas/gateway/minio健康，status.canvasStorage=sqlite，pendingSnapshots=0，首次完整数据库备份成功（07:21:27 UTC）。主机CLI/MCP启动器、27工具发现与status调用通过。150项单元测试、类型检查、定向lint及Docker构建通过；隔离HTTP网关24并发编辑、真实字段冲突、进程重启持久性、回执重放、MinIO/ZIP/媒体/鉴权/MCP检查通过，没有发起公司收费任务。真实浏览器中文输入/交互及内存堆回归尚未完成；旧浏览器标签需要用户刷新，Agent需重新连接MCP。

## 故障边界

- SQLite 提交失败不给成功回执；浏览器草稿配额不足时阻止发送新变更，并提示导出。
- 已提交但响应丢失：查原requestId或重放相同编辑请求。
- MinIO 暂不可用：数据库继续提交编辑，备份排队；UI 显示备份错误。
- 公司连接断开：可以编辑本机画布；公司任务查询/上传/生成等待连接恢复。
- 旧公司素材过期：归档单独报错，不冒充画布冲突，也不自动重新收费生成。
