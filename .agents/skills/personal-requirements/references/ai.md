# AI 与语音

范围：目前只记录已明确退役的功能，本领域尚未完整梳理。未列出的功能为 `undecided`。

依据：[issue #9](https://github.com/allgemeiner-intellekt/SuperCmd/issues/9) 及
[PR #10](https://github.com/allgemeiner-intellekt/SuperCmd/pull/10)。#9 原计划保留
Whisper 和 Read，所有者随后在 #10 中决定移除。技术细节见
[architecture](../../../../docs/architecture.md)。

## OpenAI 和 Custom 以外的 AI 提供商

- 决定：remove
- 现状：Claude/Anthropic、Gemini、Ollama、LM Studio 的专用设置和路由已移除；扩展明确请求这些模型时返回错误。旧凭据保留在磁盘上。
- 原因：日常只用 OpenAI 和 Custom。
- 落实：done（PR #10）

## Supermemory

- 决定：remove
- 现状：记忆的写入、检索及相关命令已移除。已有记忆文件和聊天历史保留。
- 落实：done（PR #10）

## Whisper（内置语音输入）

- 决定：remove
- 现状：命令、设置和语音服务已移除。旧的模型下载、设置和凭据保留在磁盘上，应用不再使用。
- 落实：done（PR #10）

## Read（内置朗读）

- 决定：remove
- 现状：命令、设置和语音服务已移除。旧设置和凭据保留在磁盘上，应用不再使用。
- 落实：done（PR #10）
