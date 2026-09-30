# Docker 本机部署

本机地址保持 `http://localhost:3000/`。部署包含画布、Agent 网关、MinIO 和一次性凭据初始化服务。CLI/MCP 与存储说明见 [LOCAL-AGENT.md](./LOCAL-AGENT.md)。

## 启动 / 更新

在项目目录执行：

```powershell
docker compose up -d --build
docker compose ps
```

打开 **http://localhost:3000/**。3000 端口不能同时运行旧的 `npm run dev`。
容器只绑定本机回环地址，不对局域网或公网开放。Docker Desktop 启动后，容器会按重启策略自动恢复。

本机使用 20808 代理构建（不写入运行容器）：

```powershell
docker compose build --build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:22-bookworm-slim --build-arg HTTP_PROXY=http://host.docker.internal:20808 --build-arg HTTPS_PROXY=http://host.docker.internal:20808
docker compose up -d --no-build
```

这里使用 AWS ECR 上的 Docker Official Images Node 镜像副本，避免本机 Docker Hub 认证端点超时。基础镜像拉取使用 Docker Desktop 自身的网络设置；上述代理参数用于镜像内部的依赖下载。

## 登录态与数据

- Chrome 扩展仍在宿主机浏览器中运行，不需要装进容器。保持公司网站已登录、原扩展已启用。
- 必须沿用 `http://localhost:3000`，不要换成 `127.0.0.1` 或其他端口；插件权限及浏览器保存的画布都与地址关联。
- 画布同时保留浏览器副本与 MinIO 版本；新旧版本冲突时由用户选择，不静默覆盖。尚未打开的历史项目不会自动迁移。更换浏览器前仍建议导出 JSON 备份。
- MinIO 数据绑定在宿主机 `F:/03 Resources(资源)/miniO`，包括项目画布、媒体副本及 Agent 任务记录。原 `mf-maker-console_minio-data` Docker 卷已完整迁移并留作回退备份；请勿删除或清空。随机凭据仍位于 `mf-maker-console_local-secrets`。重建镜像不影响这些数据。
- 公司素材、生成任务和费用仍按公司项目隔离，本机只保存副本。MinIO 不发布 9000/9001 端口，仅网关通过隔离容器网络访问。
- 镜像运行构建后的生产资源，不使用 Vite 开发服务器。因为当前项目构建目标是 Workers，容器使用 Wrangler/Miniflare 的本地运行时执行生产包，不发布到 Cloudflare，不需要 Cloudflare 账号或凭证。

## 画布下载、批量生成与同步

- 框选后点击“下载 ZIP”，所选素材合成一个 ZIP，由 Chrome 按自身的下载设置保存；是否每次询问位置由 Chrome 设置决定。画布不再选择或记忆下载目录。
- ZIP 一次最多包含 1000 项，优先读取本机 MinIO 副本；未归档的素材通过当前公司登录态获取并归档。大视频流式打包，不在浏览器内一次性载入全部文件。缺失/过期且没有本地副本的项目会明确报错，不会悄悄漏掉。
- 框选生成节点或分组后，右上角“批量生成”会显示图片/视频任务数及跳过原因，确认后提交。图片节点的多张数量计入任务总数。选中上下游时，下游本批跳过，待上游完成后单独生成，避免误用旧结果。
- MinIO 同步比较实际文档，忽略选中状态、测量尺寸、临时链接与引用缓存。重复保存相同内容不会创建新版本。实际冲突会列出节点和差异类型；公司媒体过期的归档错误与画布版本冲突分开显示。
- 只读比对某张画布：`node scripts/diagnose-canvas-sync.mjs 项目ID 画布ID`。
- 视频节点或视频素材的下方工具栏可点击“视频超分”，也可从新建节点菜单添加。连接一个同项目视频后，选择模型、裁切范围、输出清晰度、FPS 和码率，点击“开始视频超分”。标准版另有增强场景/风格，专业版另有风格/色深；任务与结果留在同一节点，批量生成中单独计数。输入裁切为 480p/720p，输出为 720p/1080p；平台模型列表实时同步。
- 网关重启后，更新过的画布会自动重新获取本机连接会话。旧版本页面第一次仍需刷新以加载更新。

## 管理命令

```powershell
docker compose logs --tail=100 canvas
docker compose logs --tail=100 gateway minio
docker compose restart canvas
docker compose restart gateway
docker compose stop
docker compose start
```

停止容器不会清除浏览器中的画布。不要使用 `down -v` 作为日常停止方式。

## 导出镜像到另一台装有 Docker 的电脑（可选）

```powershell
docker save -o mf-maker-console-image.tar local/mf-maker-console:latest local/mf-canvas-agent:latest quay.io/minio/minio:RELEASE.2025-09-07T16-13-09Z public.ecr.aws/docker/library/node:22-bookworm-slim
# 目标电脑：
docker load -i mf-maker-console-image.tar
docker compose up -d --no-build
```

目标电脑还需复制项目（包含 `compose.yaml`、`agent/init.mjs` 和 CLI 入口）、安装 `chrome-extension`，并能够访问公司局域网平台。镜像不包含 Cookie、画布和 MinIO 数据卷；现有内容需另行备份迁移。首次在新机器启动会生成新的本机凭据。
