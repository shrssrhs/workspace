# Verification status

**Scope:** local prototype for `reading-list`. Evidence below distinguishes actual Git and Node execution from simulated provider responses. A passing adapter test does not establish compatibility with a live service.

## Verified locally

| Area | Status | Evidence |
| --- | --- | --- |
| Server and database | `verified` | Fastify returned HTTP 200, applied SQLite migrations, and created the local account, fixture project, and $2.00 test balance. |
| Git and test execution | `verified` | A manual run reached approval after 13 events, accepted `allow_once`, rejected a conflicting decision with HTTP 409, and passed 3/3 tests. The 756-byte patch applied to a fresh copy that also passed 3/3. |
| Accounting | `verified` | The same run charged 4,308 test microdollars. The balance fell from 2,000,000 to 1,995,692; the seven-day dashboard showed the same expense. |
| Browser workflows | `verified` | [Two Chrome scenarios](../e2e/workspace.spec.ts) passed in 38.3 seconds on the earlier build. They covered minimizing, draft recovery, reloading during approval, downloading and applying a patch, and declining the rerun. |
| Responsive layout | `verified` | [Twelve screenshots](screenshots/) include 360×800, 390×844, 768×1024, 1280×800, and 1440×900. Review identified a text overlap, a visible native upload field, and an empty project section. The screenshots predate those fixes. |
| Build and quiet mode | `verified` | Client and server type checks passed. Vite produced `dist`. The local server returned HTTP 200 with `testAdapters=true` and the `test-lm` and `test-ollama` fixtures. |

On Windows, the fixture clone uses `core.autocrlf=false` so that Git can apply the generated LF patch to a clean checkout.

Windows 0.3 has an additional offline integration check: after installing the Windows web launcher (Node 22), run `cargo test --locked --manifest-path native/rust/Cargo.toml -- --include-ignored`. A scripted provider drives the actual native tool loop on temporary copies of the reading-list files. The test adds a whitespace regression, verifies one real failure, applies the reviewed change and runs Node again for three passing tests. It also exercises the association between tool calls and results. This is distinct from the server demo and does not validate a live model.

## Verified with test adapters

[`tests/adapters.test.mjs`](../tests/adapters.test.mjs) passed **12/12** with SQLite in memory, the worker disabled, and zero outbound fetches. The gateway test passed separately. Windows 0.3 passed **9/9** Rust tests including the opt-in Node integration check. A mobile Chrome viewport exercised model selection, Research mode selection and denial of a fixture desktop review over the private HTTPS gateway. No live inference, physical phone or Xcode build was tested. See the [native Windows and security review](security-review.md) for the original review and limitations.

| Check | Coverage |
| --- | --- |
| Money | Decimal rounding and time-based compute costs |
| Local model protocols | Simulated LM Studio SSE and Ollama NDJSON, two successful columns, one independent failure, and branching |
| Authorization and approvals | Account isolation, origin rejection, Free concurrency limit, reservation, expired request, changed hash, and conflicting decisions |
| Test payments | Signature rejection, duplicate delivery, Plus plan change, and CSV export |
| Cloud protocols | Simulated OpenAI, Anthropic, and OpenRouter streams, token accounting, and hold release |
| OpenRouter personal key | Simulated key rejection, encrypted storage, authenticated chat, removal and blocked reuse |
| Device protocol | Synthetic claim, confirmation, one-time task delivery, duplicate result rejection, and revocation |
| Rental lifecycle | Simulated quote, hold, duplicate creation rejection, confirmed stop, and settlement |

## Open work

| Area | Status | Blocker or next step |
| --- | --- | --- |
| Live inference | `blocked` | Discovery found three unloaded LM Studio models. Ollama was offline. Cloud credentials were unavailable. No model loading or inference was authorized for the final validation pass. |
| Paired hardware | `blocked` | No second PC was authorized. The synthetic client did not exercise the CLI on a physical device. |
| Daytona | `blocked` | No approved rental, API key, or verified rate. Live creation, Toolbox execution, shutdown, and invoicing remain unverified. |
| Final browser pass | `blocked` | Resource-intensive checks were deferred after the UI changes. WebKit was unavailable. |
| Product readiness | `in progress` | The runner supports one fixture and a limited set of edits. Server localization, external notifications, remote chat routing, production isolation, and live billing remain incomplete. |
| Acceptance testing | `planned` | Repeat the browser pass, then validate authorized hardware, attachment handling, model context limits, and provider billing separately. |

The current evidence supports a local demonstration. It does not support selling hosted execution, paid subscriptions, or guaranteed spending limits.
