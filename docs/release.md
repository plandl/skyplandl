# Releasing, and Windows

## A macOS download

`npm run package` makes `src-tauri/target/release/bundle/macos/SkyPlanDL.app`, signed for the computer it was made on only. For others to open it, it has to be signed and notarised, which needs from a maintainer:

1. Membership of the Apple Developer Program.
2. A "Developer ID Application" certificate in the keychain of the Mac that builds.
3. An App Store Connect API key, or an app-specific password, for the notarisation.

Then, in `src-tauri/tauri.conf.json` under `bundle.macOS`: the certificate's identity instead of `-`, the hardened runtime on, and a file of entitlements with `com.apple.security.device.audio-input`. `tauri build` notarises by itself when Apple's credentials are in [its environment variables](https://tauri.app/distribute/sign/macos/). The build is for the kind of Mac it is made on; `--target universal-apple-darwin` makes one for Intel too.

Such a build keeps its microphone and Keychain permissions from one version to the next. Builds signed for one computer do not.

## Windows

The app has not been built on Windows yet. Its code allows for it: Tauri uses WebView2 there, and the key goes to the Credential Manager. To do:

- an `.ico` icon, an installer, and a first build in CI;
- run it with a real microphone and speakers, above all to hear whether the echo is cancelled;
- a code-signing certificate, or Windows warns about the download.

The Electron version is built on Windows in CI, and has not been tried there by hand.
