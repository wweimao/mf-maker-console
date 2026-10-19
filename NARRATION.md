# 本机旁白配音

旁白故事使用本机 IndexTTS2，按段生成独立 WAV；小剧情、小短剧仍由视频模型直接生成角色对白。本功能不修改画布界面、不混音、不上传公司素材，也不重新生成视频。

## 默认配置

- API：`http://127.0.0.1:8300`
- 启动脚本：`D:\AI\start-indextts.cmd`（现有 GPU-Balancer 启动方式，不绕过协调器）
- TTS目录：`E:\AI\IndexTTS2-v250911`
- 音色参考：`E:\users\music\三国旁白\旁白.wav`（仅使用已获授权的音色）
- 情绪：平静；强度：中等。与音谷情绪映射一致，向量为 `[0,0,0,0,0,0,0,0.6]`。

CLI独立实现，只依赖Python标准库；没有复制或依赖音谷源代码。API契约与情绪映射依据 https://github.com/xcLee001/SonicVale 的 `SonicVale/app/core/tts_engine.py`、`tts_runtime.py` 及本机实时OpenAPI核对。本机API内部emo_alpha固定0.6，不提供额外强度/语速参数。

## 调用

在项目目录执行：

```bash
python scripts/narration.py --status
python scripts/narration.py --file narration.json --out "本期/旁白-v1" --dry-run
python scripts/narration.py --file narration.json --out "本期/旁白-v1"
```

输入UTF-8 JSON，每段一个条目：

```json
{
  "episode": "155",
  "type": "narration",
  "segments": [
    {"number": "01", "text": "第一段完整旁白"},
    {"number": "02", "text": "第二段完整旁白"}
  ]
}
```

可用 `--reference` 指定其他已授权WAV，`--url` 只允许本机HTTP服务。API未运行时先使用现有启动脚本，CLI不会自动启动服务或改GPU配置。

结果为 `155-01-旁白.wav` 等逐段音频，以及 `narration-report.json`（原文、状态、实际时长、帧数、采样率、声道、文件大小、SHA-256）。不生成整期长音频。必要时上传参考到本机API并读取检查接口确认；不会上传远端。

同清单重复运行会校验并跳过成功音频；清单或参考变更须换版本目录，不覆盖旧音频。中断/未知状态不自动重发，检查报告后取得重试授权。`.narration.lock` 防同目录并发；异常退出留下锁时先确认原任务已停止，不盲删锁。

## 验证

```bash
python -m unittest discover -s test -p narration_test.py
```

检查WAV完整性与实际时长不等于听审通过。人名发音、漏字、音色、情绪听感仍须单独听审。依据旁白实测时长安排剪辑，不自动截断文本或追加付费视频任务。
