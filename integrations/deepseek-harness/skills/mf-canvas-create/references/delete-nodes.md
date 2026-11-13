# 删除节点

工具 `canvas_delete_nodes`（Harness前缀以实际发现为准）。旧网关没有此工具时报告需切换，不用浏览器脚本或 canvas_batch 绕过。

1. 沿用已确认的项目名+画布名，显式 projectId、canvasId；用户不用记ID。读取canvas_read，从名称定位确切nodeIds，不用模糊字符串批量删。
2. 传projectId、canvasId、nodeIds（1–1000个不同ID）、最新expectedRevision、稳定requestId。preview默认true，返回实际待删nodes、相连edges、affectedNodeIds及数量；预览不改画布、不预留回执。
3. 向用户展示准确节点名称/ID、数量、受影响下游。非空分组默认拒绝；只想删除框时先解组。要连同成员删除，明确includeChildren=true并展示所有后代成员；只沿真实parentId关系扩展，不沿参考连线扩展。
4. 用户确认该范围后，用独立稳定requestId、相同范围/版本、preview=false和confirmDelete=true执行。版本变化返回409，必须重新读取与预览，不自动用新revision重发。实际执行的网络结果不明时，查询原request_status/原参数原ID，不另起删除请求。
5. 核对applied=true、deletedNodeCount/EdgeCount及canvas_read。删除只移除节点/相连边，不删除另一端的文本或生成节点，不删公司/MinIO媒体，也不取消付费任务。运行中/提交待核对节点，或会被改输入的执行中下游会拒绝；不清状态绕过保护。移除参考后@编号可能改变，下次生成前重新核对references；不自动改提示词。

CLI示例（项目目录；ID和revision都是占位符）：

```powershell
node scripts/agent.mjs canvas_delete_nodes --file delete-nodes.json
```

```json
{"projectId":"PROJECT_ID","canvasId":"CANVAS_ID","requestId":"delete-preview-001","expectedRevision":"READ_REVISION","nodeIds":["NODE_ID"],"preview":true}
```

当前删除不加入canvas_batch，防止在整理/更新事务中隐含删除。用户授权增加接口不等于授权删除任何现有节点。
