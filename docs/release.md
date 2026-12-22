# Releasing, Windows and Linux

## A macOS download

`npm run package` makes `src-tauri/target/release/bundle/macos/SkyPlanDL.app`, signed for the computer it was made on only. For others to open it, it has to be signed and notarised, which needs from a maintainer:

1. Membership of the Apple Developer Program.
2. A "Developer ID Application" certificate in the keychain of the Mac that builds.
3. An App Store Connect API key, or an app-specific password, for the notarisation.

Then, in `src-tauri/tauri.conf.json` under `bundle.macOS`: the certificate's identity instead of `-`, the hardened runtime on, and a file of entitlements with `com.apple.security.device.audio-input`. `tauri build` notarises by itself when Apple's credentials are in [its environment variables](https://tauri.app/distribute/sign/macos/). The build is for the kind of Mac it is made on; `--target universal-apple-darwin` makes one for Intel too.

Such a build keeps its microphone and Keychain permissions from one version to the next. Builds signed for one computer do not.

## Windows and Linux

`install.ps1` and `install.sh` build the app from source on the person's own computer, and CI runs both, on Windows and Ubuntu, and plays the demo in the window. To do:

- talk to it there with a real microphone and speakers, above all to hear whether the echo is cancelled;
- opening a `.plandl.json` file from the file manager (it comes as an argument there, not as an event);
- for a download that needs no building: an installer for Windows with a code-signing certificate, or Windows warns about it, and an AppImage or packages for Linux.
