# References

These are the design and API documents consulted during implementation. For what was actually exercised, see [verification status](implementation-status.md).

## Interface

- [Dropset](https://getdropset.app/) — inspiration for the prominent timer and compact activity log. The dashboard illustration is drawn programmatically with Canvas.

## Local runtimes

- LM Studio: [REST API v0](https://lmstudio.ai/docs/developer/rest/endpoints) and [Chat Completions](https://lmstudio.ai/docs/developer/openai-compat/chat-completions). Discovery uses `/api/v0/models`; chat uses `/v1/chat/completions`.
- Ollama: [List models](https://docs.ollama.com/api/tags), [List running models](https://docs.ollama.com/api/ps), and [Generate a chat message](https://docs.ollama.com/api/chat). Installed and loaded models are separate states.

## Cloud streaming

- [OpenAI: Streaming API responses](https://platform.openai.com/docs/guides/streaming-responses)
- [Anthropic: Streaming messages](https://docs.anthropic.com/en/api/messages-streaming)
- [OpenRouter: Streaming](https://openrouter.ai/docs/api-reference/streaming)

These pages describe streaming behavior. The four OpenRouter listings and their input/output rates were checked against the [public model catalog](https://openrouter.ai/api/v1/models) on 2026-12-27. Actual charges may vary by route.

## Daytona

- [Authentication](https://www.daytona.io/docs/en/authentication.md) — API credentials and headers.
- [Sandboxes](https://www.daytona.io/docs/en/sandboxes.md) — containers, VMs, idle shutdown, and lifetime limits.
- [API reference](https://www.daytona.io/docs/en/api/) — lifecycle operations.
- [Process and code execution](https://www.daytona.io/docs/en/process-code-execution.md) and [Toolbox OpenAPI](https://www.daytona.io/docs/toolbox-openapi.json) — command requests, exit codes, and output.
