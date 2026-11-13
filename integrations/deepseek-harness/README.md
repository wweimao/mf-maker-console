# DeepSeek Harness：影流节点创作

接入方式：Harness 官方 MCP 客户端插件 + `mf-canvas-create` Skill。复用影流现有 MCP，不需要 LibTV 账号或复制公司登录凭据。

另有两项按「AI短视频」原画布真实节点归纳的提示词 Skill：`ai-short-video-image-prompt`（生图/改图/角色立绘）和 `ai-short-video-video-prompt`（短镜头/图生视频/长分镜）。它们只负责形成符合该项目习惯的提示词；直接入画布时仍遵循 `mf-canvas-create` 的项目、画布、参考与计费确认规则。

整期制作、旁白与小剧场分流、简体对白、正反打/道具连续性、成片验收及局部返修已整理进三项Skill。人用版见[AI短视频制作流程与规范](../../AI短视频-制作流程与规范.md)，Agent详规从各Skill的references入口按任务读取。模型返回成功与画面/声音质量通过分开报告。

详细教学新增[节点排布与连线作业本](skills/mf-canvas-create/references/node-workbook.md)、[图片提示词完整案例](skills/ai-short-video-image-prompt/references/prompt-examples.md)、[视频提示词完整案例](skills/ai-short-video-video-prompt/references/prompt-examples.md)。整期制作的Skill会要求读取这些文件：五列两排、贴近上一期、超清集中、直接入边、真实@编号、逐步工具调用都有示例。152仅是已完成案例，不授权再次执行或沿用其坐标、素材ID和费用。

Hermes 等 Agent 的独立操作指南见[Hermes 影流画布使用指南](../../Hermes-影流画布使用指南.md)；需要判断询问、停止、正式分组与批量移动边界时，也可读取 Skill 的[操作边界参考](skills/mf-canvas-create/references/operation-boundaries.md)。

已针对本机 Harness `0.1.5-rc.2` 的 web profile 配置；官方开发预览版升级后请重新检查兼容性。

## 本机安装位置

- MCP：`C:/Users/ZJ250701/.dsh/profiles/web/cordis.patch.yml`
- Skill：`C:/Users/ZJ250701/.dsh/skills/mf-canvas-create/SKILL.md`
- 图片提示词：`C:/Users/ZJ250701/.dsh/skills/ai-short-video-image-prompt/SKILL.md`
- 视频提示词：`C:/Users/ZJ250701/.dsh/skills/ai-short-video-video-prompt/SKILL.md`
- 本目录保存同内容的配置及 Skill 作为迁移/维护源。
- 不修改 `.credentials.yaml`、模型配置或原有 Codex 插件。

web profile 已有 skill-filesystem 和 MCP 客户端依赖，无需重复安装或注册 Skill provider。配置 patchReload=live；如当前会话未发现工具，刷新 Harness 并新开会话；仍未出现再正常重启原 Harness。

## 使用

保持 Docker 运行。事务网关2.0（status.canvasStorage=sqlite）中，CLI/MCP可直接读写已保存画布，浏览器无需打开。实时公司接口、素材上传和生成仍需Chrome中的公司登录连接。Agent的项目和画布始终显式指定。并发、批量事务和备份说明见 [../../TRANSACTIONAL-CANVAS.md](../../TRANSACTIONAL-CANVAS.md)。

在 http://127.0.0.1:3080/ 对 Agent 说：

> 使用 mf-canvas-create。我要在 AI短视频的画布 2 新建一个图片节点，提示词是“雨夜霓虹街道，电影感”，先不要生成。请先告诉我你匹配到的项目名称和画布名称，等我确认。

实际出图时明确项目及数量：

> 使用 mf-canvas-create，在【项目名】创建一个图片节点并生成一张图片，提示词是……。模型使用【模型名】。

图生视频：

> 将刚才成功的图片节点作为首帧，连接到一个新视频节点，使用【模型名】生成一个 5 秒视频。

人物参考图：Agent 用当前项目的 `assets` 工具按 `type=image` 和人物的完整 `tag` 精确分页筛选，再锁定返回项的 `id`，创建素材节点并直接连到生成节点。同标签有多张时比较朝向、道具和背景干扰；能看图且有明确适配者时选定并说明理由，否则请用户在素材库指定，不会随意使用第一张。连接后以 `canvas_read.references` 核对 `@图片N` 编号。

只写提示词、不生成时可说：

> 用 ai-short-video-image-prompt，给 AI短视频写一个诸葛亮在军帐中看地图的图片提示词，先只给文本。

> 用 ai-short-video-video-prompt，把这张图写成 5 秒图生视频提示词，先只给文本。

工具前缀为 `mcp__mf_canvas__`，下载版2.1共29个工具。先用 projects 实时核对中文项目名，再用 canvases 核对画布名；历史名称对应表在 Skill 的 references/projects.md。创建节点不计费，canvas_generate 会按公司项目计费。图片生成后留在原节点，不额外创建结果节点。视频超清使用 videoUpscale 节点，操作说明见 Skill 的 references/video-upscale.md；jobs 支持 video_super_resolution。音频可以作为参考，不提供音频生成接口。

新增 `download_asset` 单文件下载及 `download_zip` 素材列表/节点/真分组打包，提供本机绝对文件路径 outputPath；已有文件不覆盖。使用方式与验收规则见[下载参考](skills/mf-canvas-create/references/downloads.md)。源和本机 Skill 已加入下载路由；Harness MCP 超时调为33分钟以容纳大文件（工具自身默认下载超时10分钟，最大30分钟）。其他模型/账户配置未改。切换网关后重连 MCP 即可发现新工具，网页下载设置不变。

## 验证

```powershell
node scripts/check-agent.mjs
python -X utf8 C:/Users/ZJ250701/.codex/skills/.system/skill-creator/scripts/quick_validate.py C:/Users/ZJ250701/.dsh/skills/mf-canvas-create
```

第一条验证本机 MCP 的29个工具及只读 status 调用。第二条验证 Skill 文件格式。以上检查不会调用模型、付费生成或更改现有画布；Harness 当前会话中的实际工具显示还需在网页内确认。`node scripts/check-downloads.mjs` 另验证真实主机 CLI/MCP 落盘，使用随机微型测试媒体并清理，不操作用户画布。

MCP能连接不代表公司接口可用。browserConnected=false时，已保存画布的本机编辑仍可继续；需要公司模型/素材/上传/生成时再恢复Chrome连接。MinIO归档错误单独排查，勿重复生成。

## 迁移和移除

迁移：根据新电脑位置修改 cordis.patch.yml 的 command、args 和 cwd；将 insert 项合并到目标 profile 的 cordis.patch.yml，不覆盖已有配置；将 skills/mf-canvas-create 放入用户的 .dsh/skills。Harness 需要官方 @deepseek-ai/dsh-mcp-client 与默认 Skill provider，主机需要 Node 和 Docker。

移除：仅从用户 patch 删除 id=mcp-mf-canvas 的项，并移除用户 .dsh/skills/mf-canvas-create。不要删除 Docker 卷、MinIO 媒体、公司素材或其他插件。
