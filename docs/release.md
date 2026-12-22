# Releasing, and Windows

## A macOS download

`npm run package` makes `release/SkyPlanDL-darwin-arm64/SkyPlanDL.app`, signed for the computer it was made on only. For others to open it, it has to be signed and notarised, which needs from a maintainer:

1. Membership of the Apple Developer Program.
2. A "Developer ID Application" certificate in the keychain of the Mac that builds.
3. An App Store Connect API key, or an app-specific password, for `notarytool`.

Then, in `scripts/package.mjs`: the certificate's identity instead of `-`, the hardened runtime on, the entitlements `com.apple.security.device.audio-input` and `com.apple.security.cs.allow-jit`, and `osxNotarize`. Intel Macs need a second build with `arch: "x64"`.

Such a build keeps its microphone and Keychain permissions from one version to the next. Builds signed for one computer do not.

## Windows

The app has no macOS code of its own: Electron, `@napi-rs/keyring` (the Credential Manager on Windows) and the file dialogs all work there. The tests and the build run on Windows in CI. Still to do:

- run it on Windows with a real microphone and speakers, above all to hear whether the echo is cancelled;
- an `.ico` icon, an installer, and opening a `.plandl.json` file from Explorer (it comes as an argument there, not as an event);
- a code-signing certificate, or Windows warns about the download.
