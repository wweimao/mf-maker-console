# 下载到本机：CLI / MCP 2.1

## 前提与定位

- 通过主机 `node scripts/agent.mjs` 启动 CLI 或 MCP。MCP 配置保持不变，重连后应有29个工具，包括 `download_asset` 和 `download_zip`。容器内直调不能直接写入 Windows 文件；不要假称容器中的文件已下载到用户电脑。
- 沿用用户已确认的中文项目名和画布名，显式传 ID。没有确认目标时先匹配并复述；不跟随当前浏览器画布。下载本身不生成或计费，不修改画布。
- 保存位置由用户指定，或沿用其已明确授权的交付目录；不擅自选下载目录、桌面或覆盖已有文件。`outputPath` 必须是本机绝对文件路径，例如 `F:/exports/本期结果.zip`，不是仅目录。父目录可创建。目标文件系统需支持原子硬链接（例如 NTFS）。网络共享路径不支持。

## 两种工具

单个原始素材（图片、视频、音频）：

```json
{"projectId":"PROJECT_ID","assetId":"ASSET_ID","outputPath":"F:/exports/结果.mp4","timeoutSeconds":600}
```

批量打一个 ZIP，可按明确素材列表：

```json
{"projectId":"PROJECT_ID","assetIds":["ASSET_ID_1","ASSET_ID_2"],"outputPath":"F:/exports/本期结果.zip"}
```

也可按画布节点或真分组：

```json
{"projectId":"PROJECT_ID","canvasId":"CANVAS_ID","nodeIds":["GROUP_OR_NODE_ID"],"expectedRevision":"READ_REVISION","outputPath":"F:/exports/画布选区.zip"}
```

`download_zip` 两种选择方式不能混用，每次1–1000个素材ID或选区ID。同一素材去重。先 `canvas_read` 核对节点状态、分组成员与最新 revision，再下载指定范围；提供 expectedRevision 可防止范围悄悄变化。分组包含真实后代成员，不按视觉框猜成员；文本跳过，未被选中的上游参考图不额外加入。正在生成、失败、已删除或无结果的生成节点会拒绝打包，不能用残留的上次结果冒充本次结果。

CLI 在项目目录调用：

```powershell
node scripts/agent.mjs download_asset --file download-one.json
node scripts/agent.mjs download_zip --file download-batch.json
```

MCP 使用相同参数，Harness 名为 `mcp__mf_canvas__download_asset` / `mcp__mf_canvas__download_zip`，以实际工具发现为准。示例的编号都是占位符，不可照抄。

## 存储、失败与验收

1. 优先读已有 MinIO 副本，无需浏览器；缺副本时才通过公司登录连接读取同项目素材并归档。缺副本且公司连接不可用/文件过期则报错；不改模型、不重新生成、不猜下载地址。
2. ZIP 中任一文件无法准备或读取，整个下载失败，不静默漏项。按错误缩小范围必须向用户说明遗漏，不能把部分交付说成完整。
3. 大文件流式写入，不把媒体 Base64 或整段二进制塞进模型上下文。默认下载阶段超时600秒，可设10–1800秒；MCP 客户端请求超时需相应放宽。归档准备阶段另受公司请求时限约束。
4. 只在 `state=completed` 且 `saved=true`，并返回真实 `outputPath`、非零 `bytes`、`sha256` 后报告下载完成；有文件工具时核实文件存在及大小，交付文件链接。`archives`、`archive_asset`、`ready_for_download`、URL 或仅 ZIP 准备完成均不代表本机落盘。
5. 单文件检验预期字节数；所有下载计算 SHA256，成功才原子发布成品。已有文件不覆盖，多 Agent 同名竞争只有一个能成功。失败/取消清理私有 `.part`；换名或用户明确指定新目标后再试，不删除旧交付。
6. 网页端依旧跟随浏览器自己的默认位置/询问设置，一次下载 ZIP；CLI/MCP 走明确的本机文件路径，不改浏览器配置。
