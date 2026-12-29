# Sah Chess — Desktop & Mobile Installation Packs

Automated build repository for **Sah Chess** native installation packages (powered by `Johnee-cpu/Sah` + live backend `https://sah-chess.cloud.run` + bundled offline Stockfish 19 WASM).

## Available Downloads (GitHub Actions Artifacts)

Open the **Actions** tab → click the latest **Build Windows, macOS & iOS Installers** run → download from **Artifacts**:

| Platform | Artifact Name | Package Format | Notes |
|---|---|---|---|
| **Windows** | `sah-windows-exe` | `.exe` installer + portable `.exe` | Double-click to install (Windows 10/11 x64). |
| **macOS** | `sah-macos-dmg` | `.dmg` (Apple Silicon & Intel) | Drag to Applications. On first launch, right-click → **Open** (unsigned build). |
| **iOS** | `sah-ios-unsigned-ipa` | `Sah-unsigned.ipa` | Sideload with AltStore / Sideloadly / Xcode, or open `https://sah-chess.cloud.run` in Safari → **Share → Add to Home Screen** (no Mac needed). |
| **Android** | `sah-debug-apk` | `app-debug.apk` | Built automatically in the main [`Johnee-cpu/Sah`](https://github.com/Johnee-cpu/Sah/actions) repository. |

## Rebuilding After Updates
Click **Actions → Build Windows, macOS & iOS Installers → Run workflow** anytime you push new updates to `Johnee-cpu/Sah`.
