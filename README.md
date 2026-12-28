# workspace

Run a coding task, review the exact command before it runs, and download a Git patch verified against a clean checkout.

**Local prototype.** The supported task fixes a search bug in the bundled `reading-list` project. The built-in runner edits real files and runs Node.js tests without an LLM. You can also compare simulated chat responses without a GPU, API key, or cloud account.

[Quick start](#quick-start) · [First run](#first-run) · [Architecture](docs/architecture.md) · [Verification status](docs/implementation-status.md)

![Workspace dashboard with the reading-list task, recent runs, and test balance](docs/screenshots/home-en.png)

## Native Windows client

For personal OpenRouter chat, use **Workspace Native**. This Rust/GPUI desktop app renders its own UI and connects directly over HTTPS. Read the [security review](docs/security-review.md) before adding a limited key.

On Windows x64 install stable Rust (MSVC), Visual Studio C++ Build Tools and the Windows SDK including `fxc.exe`. From the repository root in PowerShell:

```powershell
cargo test --locked --manifest-path native/rust/Cargo.toml
.\native\rust\install.ps1
```

Open **Workspace Native** from Start. The installer copies a development build to `%LOCALAPPDATA%\WorkspaceNative`. Close the app before reinstalling. The UI is in Russian. In **OpenRouter**, enter a dedicated key and select **Проверить и подключить**. The default model is `openrouter/free`. Confirm each send with a second click or Ctrl+Enter; it includes prior messages in that chat. Stop cancels the client request, not charges already incurred.

Select **Модели** or the model button in the composer. The searchable list comes from OpenRouter's public `/models` endpoint, without sending your key. Filter by Free, Vision, Tools or favorites. Actual access depends on provider restrictions and your account. **Сравнить** sends the same context to up to three models sequentially. Choose an alternative answer to change the context for the next message. Local chat search, archives and branches use protected history; favorite model IDs are separate non-secret preferences.

### Chat modes in Windows 0.3.1

- **Chat**: attach up to three images, UTF-8 text/code files or PDFs (6 MB total, 100 KB per text file). Attachments go to each selected provider for this turn only. PDF parsing may incur separate charges.
- **Research**: enables OpenRouter's web search and page retrieval tools, with up to two calls each. The model decides whether to invoke them. Search and fetched content may cost extra even for Free models. The web/phone composer also supports Research with one OpenRouter model and a personal server-side key. Token estimates do not include all tool charges.
- **Agent**: choose a trusted project folder and a model marked **Tools**. Ask, for example, “Find the search implementation and explain how it handles spaces.” Each transfer of a file excerpt or search result requires your approval. Enable **Правки** to review exact replacements in existing files, or **Node** to approve individual `.test.js` and `.test.mjs` runs. Select the folder before enabling these options. The installer copies the Node runtime if the web launcher has already been installed. No general-purpose shell. The agent can make up to eight model requests (up to 8192 output tokens each) and ten tool calls per turn. Stopping does not reverse approved edits.

To start in an empty folder, select **Agent → Папка проекта** and describe the project. The model can propose new text files and nested folders without enabling edits to existing files. Review each relative path and its contents before allowing creation. Missing parent directories are created only after approval. The create tool never overwrites existing files.

If a reply stops early, its card keeps a short reason instead of generic text, including provider errors, token limits and malformed tool calls. **Восстановить запрос** copies the original prompt back into the composer without sending it. Check the mode, model and project folder before resending; attachments must be added again.

For one pending approval, click **На телефон** twice in the review screen, then open **Agents** on the phone. This shares that preview and decision with other sessions of your local account for up to 90 seconds. If the request expires, decide on the PC. The phone cannot initiate desktop tool calls.

For the dashboard, shared chat copies, tasks, devices, server expenses, sessions and notifications, run `openrouter.cmd` or **Workspace Phone**. **Агенты** can run the offline demo or use the current model with a separate web credential and explicit consent. Refresh to review the test command, approve or deny, then inspect and save the patch. Rentals are disabled in OpenRouter mode. The web app retains the full billing and rental controls.

**Phone test:** keep **Workspace Phone** running. With Tailscale connected, use its QR code (HTTPS port **9443**), reload the page, and open **Models → New chat → model name ▾**. Search and compare selections work without a key. Sending through the web client requires its own connection. To transfer an existing private Windows conversation, confirm **На телефон** twice, then refresh **Models → Chats** on the phone. This creates a separate readable server copy of the selected text history, without images or keys. **Общие чаты** can copy the latest completed text branch back to Windows. Edits do not propagate automatically.

## Quick start

Use **Node.js 22.24 LTS**, **pnpm 10**, and **Git**. From a fresh checkout:

```sh
git clone https://github.com/shrssrhs/workspace.git
cd workspace
pnpm install --frozen-lockfile
pnpm build
pnpm quiet
```

Open **[http://127.0.0.1:8787](http://127.0.0.1:8787)**. The **TEST** label confirms that the server uses simulated model and rental adapters. No `.env` file is required. To switch the interface to English, open the profile avatar and select **EN**. Some task descriptions and server messages are still in Russian.

On Windows, double-click `quiet.cmd` to restart an existing build. Press `Ctrl+C` in the server terminal to stop it.

## Chat with OpenRouter

After building the client, run `pnpm openrouter` (Windows: `openrouter.cmd`). Open [Connect OpenRouter](http://127.0.0.1:8788/openrouter), [create a personal key](https://openrouter.ai/settings/keys), paste it into the password field, and select **Connect OpenRouter**. The server checks `/api/v1/key` without sending a prompt. Select **Start chat · OpenRouter Free**. The free router chooses an available model and is subject to provider limits. You can select a paid model from the chat dropdown; OpenRouter bills your account directly.

This loopback-only instance stores chats and encrypted credentials under `~/.workspace/openrouter`. It uses a shared local account, skips local runtime discovery, and disables rentals. Keep the data directory private. Removing a key here does not revoke it on OpenRouter. Quiet mode on port 8787 remains simulated.

## Desktop and phone

**Native iPhone client:** [SwiftUI project and installation instructions](native/ios/README.md). Chat directly with OpenRouter without a running PC. Requires iOS 17+ and Xcode for building and signing. The mobile web installation below is separate.

**Windows web launcher:** after `pnpm build`, run `install-windows.cmd` to compile the small Windows launcher and add **Workspace** and **Workspace Phone** to Desktop and Start. Keep this checkout and its dependencies in place. Workspace starts the OpenRouter server if needed and opens a standalone Edge or Chrome window. Closing the window leaves the server running for phone access. The launcher uses the installed .NET Framework compiler and a local copy of Node.js.

**iPhone and Android:** sign in to Tailscale on the PC and phone with the same personal account. On Windows, open **Workspace Phone**. On other desktop systems, start `pnpm openrouter` and then `node scripts/phone.mjs`. Scan the displayed QR code and keep the terminal open. The code contains the private HTTPS address, not a password. Use **Profile → Install Workspace**, or:

- iPhone: open in Safari → Share → Add to Home Screen → Open as Web App.
- Android: open in Chrome → ⋮ → Add to Home screen → Install.

The installed web app uses the PC's local account, including its chats, agent permissions and configured OpenRouter key. The PC must be awake and both devices connected to Tailscale. The gateway requires Tailscale HTTPS, an untagged personal PC, the same Tailscale login, and an unused Serve port 9443. It runs in the foreground; stop it with Ctrl+C. Do not expose the local server directly through a public tunnel.

## First run

1. On **Home**, select **Run agent**. Keep the fixed scenario and the demo runner. The default 20-minute limit reserves $0.80 of the $1.00 task budget in test funds.
2. Select **Confirm run**. Expand the activity log to see the regression test fail: `search(['Dune', 'Emma'], '  Dun  ')` should return `['Dune']`. The runner then updates `search.mjs`.
3. Select **Review command**. Check the working directory and `node --test search.test.mjs`, then choose **Allow once**.
4. Expect **3/3 tests passing** and a diff for `search.mjs` and `search.test.mjs`. Download the patch or apply it to another clean copy under `DATA_DIR/applied`.

Choose **Decline** on a second run to see the alternative outcome. The diff and patch remain available, and the result explains that the rerun was skipped.

| Review the command | Inspect the result |
| :---: | :---: |
| <img src="docs/screenshots/approval-en.png" width="320" alt="Approval sheet with command and consequences"> | <img src="docs/screenshots/result-en.png" width="320" alt="Passing tests and a two-file diff"> |

### Try chat without inference

Open **Models → Chat → Compare**, select `test-lm` and `test-ollama`, and send a prompt. Each adapter streams a synthetic response. Stop one column independently or continue a response in a separate conversation.

During a run, select **Minimize**, type a draft in chat, and return through the session bar. Closing the tab leaves the task running on the server. Use `Ctrl+K` or `Cmd+K` to find it again.

### Verify a patch independently

Set `DATA_DIR` to the server's data directory, `BASE_REVISION` to the commit shown in the result, and `PATCH` to the absolute path of the downloaded file. In a POSIX shell:

```sh
git -c core.autocrlf=false clone "$DATA_DIR/fixtures/reading-list" reading-list-check
cd reading-list-check
git checkout --detach "$BASE_REVISION"
git apply --check "$PATCH"
git apply "$PATCH"
node --test search.test.mjs
```

## Runtime modes

| Command | Model and rental behavior | Data directory |
| --- | --- | --- |
| `pnpm quiet` | Simulated responses and rental lifecycle. Git edits and fixture tests are real. | `opencode/workspace-quiet` under the OS temporary directory |
| `pnpm start` | Discovers configured runtimes. Sending a prompt may load a model or incur provider charges. Real rentals are disabled by default. | `./data` unless overridden |

Both commands serve the built client. Stop one before starting the other on the same port. For development, run `pnpm dev:server` and `pnpm dev:web` in separate terminals. See [`.env.example`](.env.example) for configuration.

The default loopback login uses a shared local account. Keep it on a trusted computer. The demo runner is a server process, not an isolated VM. This release supports neither arbitrary repositories nor unrestricted shell commands.

## Checks

| Command | What it checks |
| --- | --- |
| `pnpm test:light` | In-memory SQLite and simulated adapters, with the worker disabled and outbound fetches blocked |
| `pnpm typecheck` | Client and server TypeScript |
| `pnpm build` | Type checking and the production web bundle |
| `pnpm test:e2e` | Chrome against a separate database and the built client; runs real Git and Node commands |
| `pnpm smoke:providers` | Runtime discovery and configured key validation in standard mode; sends no prompt |

See [architecture and integrations](docs/architecture.md), [tested behavior and limitations](docs/implementation-status.md), [screenshots](docs/screenshots/), and [references](docs/references.md).
