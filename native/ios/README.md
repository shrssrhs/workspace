# Workspace for iPhone

SwiftUI client for iOS 17+. No WebView, external packages, or bundled secrets. The direct chat client works without the PC, web server, and Tailscale.

## Install from source

1. On a Mac with Xcode 16 or later, open `native/ios/Workspace.xcodeproj`.
2. In Xcode Settings → Accounts, sign in with your Apple ID. Select the Workspace target → Signing & Capabilities → Team. Use your personal team and change the bundle ID if required.
3. Connect and trust the iPhone, enable Developer Mode if prompted, select the phone as the destination and press **Cmd+R**.
4. Open **Настройки**, enter a personal [OpenRouter key](https://openrouter.ai/settings/keys) and tap **Подключить**. This checks `/api/v1/key` without sending a prompt.
5. Open **Чаты → Новый чат**. Tap the model title to search OpenRouter's public catalog, filter free routes, or pull to refresh. The default is OpenRouter Free. Other models can incur charges.

The app stores the key in the device-only Keychain and local history in a protected file excluded from backup. Sending a message shares the selected chat's text history with OpenRouter and its model provider. Interrupted replies are excluded from subsequent prompts.

## Optional PC access

Start **Workspace Phone** on your own computer. On the iPhone, connect Tailscale using the same personal account. Enter the private `https://…ts.net:9443` address in **Мой ПК**. This gives read-only access to PC chat history, run status, and diffs, plus approval and rejection of pending commands. Phone chats and credentials are separate from PC data.

## Verification

The source and project structure have been parsed on Windows. A native build, signing, device validation and real inference are still pending. To check compilation without a signing identity on macOS:

```sh
cd native/ios
xcodebuild -project Workspace.xcodeproj -scheme Workspace -configuration Debug \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```
