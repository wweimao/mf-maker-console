# 视频超清／超分节点

使用公司视频超分，不是重新生成视频，也不是 ComfyUI 或 RunningHub 工作流。先按主 Skill 确认项目名称和画布名称；全部操作使用同一显式 projectId、canvasId，写入前读取最新 revision。仅搭节点不计费；执行仍需用户明确授权项目、视频数量和超分意图。

## 操作

1. models 中读取 videoSuperResolution；仅使用当前开放且已适配的模型：mediakit:enhance-video-generative、mediakit:enhance-video、mediakit:enhance-video-professional。名称和可用性以实时返回为准。
2. canvas_read 找到用户指定的已完成视频结果，或用 assets 在同项目素材库查找视频、翻页核对后创建 assets 节点。不能重新生视频充当超分；不能跨项目借用素材。
3. canvas_create_node 建立 kind=videoUpscale，用新的 nodeId、稳定 requestId、expectedRevision 和合理 position。设置下面的参数；默认居中裁切。不要把 AI短视频 新生成视频的 1:1 约定自动套用到超分；除非用户要求裁切，默认 ratio=source，提示这会匹配最近的预设比例。
4. canvas_connect 把源视频接入超分节点；每个超分节点只接一个源视频。需要更多视频就建立对应数量节点，不超出授权数量。更新参数用 canvas_update_node。
5. 获得生成授权后 canvas_generate。前端自动只读获取源视频真实尺寸并计算裁切，即使目标画布不是当前观看的画布也能处理；无需用户先点击超分编辑器。不要传 upscaleSourceMetadata、sourceAssetId、sourceVideoAssetId、crop 或素材 URL 作为节点 parameters。
6. request_status 追踪原 requestId，jobs 查询 type=video_super_resolution 可分页核对。进度、失败和结果更新原超分节点；成功结果类型为 video，可以接到下游或从 MinIO 下载。归档问题不等于生成失败。

## 节点参数

- model：以上实时开放的超分模型 ID。
- resolution：输入裁切 480p 或 720p，不是最终清晰度。
- ratio：source 或 16:9、9:16、1:1、4:3、3:4、21:9。source 按源视频尺寸选择最近预设比例；源视频过小不提交。
- outputResolution：480p 裁切可输出 720p/1080p；720p 裁切仅输出 1080p。
- outputFps：30–60 的整数；outputBitrate：low/medium/high。
- upscaleZoom、cropX、cropY：0–100，默认 0/50/50，控制裁切放大和横纵位置。
- enhanceStyle：hd/natural，仅基础和专业增强模型使用，默认 hd。
- scene：common/ugc/short_series/aigc/old_film，仅 mediakit:enhance-video 使用。
- bitDepth：8/10/12，仅 mediakit:enhance-video-professional 使用。

常用参数：resolution=480p、ratio=source、outputResolution=1080p、outputFps=30、outputBitrate=high。超分没有提示词、视频生成模式、时长或 generateAudio 参数；不能把普通 videoGen 参数塞进来。不猜测精确费用，也不承诺保留未验证的音轨行为。

## 停止条件

源视频不可读、已删除/仍在生成、多个视频、项目错误、模型未开放、参数不支持或版本冲突时停止提交并说明原因；不能伪造尺寸、自动替换素材或缩小裁切来绕过错误。修正需符合用户意图。unknown 只查原请求和后台，不换 requestId 重提。结果只能回到匹配 agentRequestId 的原节点；重启网关不自动重复计费。

