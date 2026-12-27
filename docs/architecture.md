# Architecture and integrations

The server owns run state, approvals, billing records, and Git worktrees. The browser can reconnect without keeping a worker alive. This is a single-process deployment.

```mermaid
flowchart LR
    UI[React client] -->|HTTP| API[Fastify]
    API -->|Run events via SSE| UI
    API -->|Chat via NDJSON| UI
    API --> DB[(SQLite)]
    Worker[Run worker] -->|Lease jobs| DB
    Worker --> Git[Isolated Git copies]
    API --> Models[Model adapters]
    Worker --> Models
    CLI[Paired PC] -->|Authenticated polling| API
    Worker --> Daytona[Daytona adapter]
```

## Run lifecycle

1. **Create.** The API checks project ownership, executor compatibility, plan limits, and the available balance. A per-account idempotency key prevents duplicate submissions. A transaction records the run and queues its job.
2. **Reproduce.** The worker clones the fixture, adds a regression test, and runs the fixed test command. The expected failure is two passing tests and one failure.
3. **Edit.** The built-in path applies a deterministic fix. In guided mode, [`strategy.ts`](../server/src/strategy.ts) maps a model response to one of four predefined expressions. The worker never evaluates generated source code.
4. **Approve.** The request binds the run, tool, arguments, working directory, and workspace revision to an operation hash. The server records decisions transactionally, rejects conflicts, and rechecks file contents before execution. A changed operation requires a fresh request.
5. **Verify.** After permission, the runner repeats the tests. On success, the server applies the patch to a clean checkout and tests it independently. A declined rerun preserves the changes without claiming a passing result.

The browser reads a snapshot and subscribes to `/api/runs/:id/events?after=N`. `Last-Event-ID` takes precedence on reconnect. The client ignores duplicate sequence numbers, refreshes on `reset`, and periodically reconciles with the server. The timer combines confirmed elapsed time with the current active interval. Pausing stops the timer; waiting for approval on the demo runner remains billable at the test rate.

Fastify uses `node:sqlite` with WAL and [versioned migrations](../server/migrations/). The worker leases jobs in the same process. After a crash, it may restart a safe local scenario with a new approval. It does not automatically repeat uncertain operations, guided runs, or remote execution. This queue is not designed for multiple server replicas.

## Chat and model access

Conversations form a tree of messages. Each comparison column has its own abort controller, usage record, and error state. Disconnecting a chat stops its streams. Drafts use account- and tab-scoped `sessionStorage`. The service worker caches the static shell only; it excludes API responses, attachments, and event streams.

| Integration | Configuration | Data boundary |
| --- | --- | --- |
| Test adapters | `pnpm quiet` | Synthetic streams stay inside the server. No model loads. |
| LM Studio / Ollama | `LMSTUDIO_BASE_URL` / `OLLAMA_BASE_URL` | The local owner can use runtimes on the server host. A paired PC reports its catalog but does not route chat. |
| OpenAI / Anthropic / OpenRouter | Add a personal key in the profile or configure server credentials | Chat sends the selected branch and supported attachments. Guided runs send the instruction, `search.mjs`, and a failing example. |

Personal keys are billed directly by the provider. Guided cloud runs require a personal key. Server-funded chat and server-hosted local models are restricted to the local owner. Catalog prices are estimates, not provider quotes.

## Pair a PC

On the web client, open **Machines → Connect PC → Get code**. From the project checkout on your own PC, run:

```sh
pnpm utility connect
```

Enter the temporary code and confirm on both sides. The QR contains only the code. For another host, set `WORKSPACE_URL` to a trusted HTTPS endpoint. The utility runs separately from the server. Set `TEST_ADAPTERS=1` in its own environment to skip local runtime discovery.

The CLI generates a device token, stores it in `~/.workspace-device.json`, and sends its hash during pairing. It reports system metrics, model names, and bundled project metadata. It polls for a task ID, a permitted transformation, and a digest. It reconstructs the files from its own fixture, checks the digest, and runs only the fixed Node.js test command. In-flight requests live in memory and are not reissued after a lost response.

Use `pnpm utility check`, `pnpm utility projects`, `pnpm utility sessions`, or `pnpm utility models` to inspect the connection. `Ctrl+C` pauses reporting; `connect` resumes it. Use `pnpm utility disconnect` to remove the connection or clear a revoked credential before pairing again.

## Linux rentals

Quiet mode simulates lifecycle transitions only. It never provisions a container. The live Daytona adapter requires `DAYTONA_API_KEY`, a verified `DAYTONA_MAX_MICROS_PER_MINUTE`, `ENABLE_RENTALS=1`, and valid API and Toolbox endpoints. Live provisioning can incur real charges.

The adapter requests a Linux container with an idle timeout and a wall-clock lifetime. Only a running Node.js container is compatible with the exercise. Toolbox receives the exercise files for testing; the server retains the Git checkout and builds the patch. The application holds funds until it confirms shutdown. An `unknown` state requires checking the provider directly. The internal limit does not cap the provider's invoice.

## Accounting and security

Amounts are integer microdollars: **1 USD = 1,000,000 microdollars**. Available funds equal the balance minus active run reservations and open `budget_holds`. Platform chat reserves the full context window and maximum output plus a margin. Unknown prices block platform billing. Personal-key costs are informational. Rentals use a separate hold.

The test payment adapter checks an HMAC over the raw webhook body and deduplicates both event IDs and completed payments. Free, Plus, and Pro allow 1, 3, and 10 concurrent runs. Subscription prices are not approved.

Sessions use HttpOnly cookies and server-side token hashes. Mutating browser requests require an origin check and a client header. Passwords use scrypt; provider credentials use AES-256-GCM. Production configuration requires a stable 32-byte `APP_ENCRYPTION_KEY` encoded as 64 hexadecimal characters.

Before any shared deployment, disable local auto-login and demo credits, isolate execution, configure HTTPS and secret storage, establish retention and recovery procedures, and independently reconcile provider charges. See [verification status](implementation-status.md).
