#!/usr/bin/env bash
# Builds SkyPlanDL from its source and installs it, on macOS or Linux:
#   curl -fsSL https://raw.githubusercontent.com/plandl/skyplandl/main/install.sh | bash
# Node.js and Rust are used if they are here and new enough. If not, they are fetched from their makers into a temporary
# folder, which is deleted at the end. No administrator's rights are asked for.
#   SKYPLANDL_REF=<branch, tag or commit>   another version than the newest
#   SKYPLANDL_FRESH=1                       fetch Node.js and Rust even if they are here
set -euo pipefail

say() { printf '\033[1m%s\033[0m\n' "$*" >&2; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
# $1 is at least version $2, which has three numbers.
at_least() {
  awk -v have="${1#v}" -v want="$2" 'BEGIN { split(have, h, /[.-]/); split(want, w, "."); for (i = 1; i <= 3; i++) if (h[i] + 0 != w[i] + 0) exit !(h[i] + 0 > w[i] + 0); exit 0 }'
}

check_macos() {
  at_least "$(sw_vers -productVersion)" 14.5.0 || stop "SkyPlanDL needs macOS 14.5 or newer."
  xcode-select -p >/dev/null 2>&1 || stop "Apple's command line tools are missing. Install them with
  xcode-select --install
and run this again."
}

check_linux() {
  local missing="" one
  for one in cc c++ make file pkg-config; do have "$one" || missing="$missing $one"; done
  if have pkg-config; then
    for one in webkit2gtk-4.1 gtk+-3.0 librsvg-2.0 openssl; do pkg-config --exists "$one" || missing="$missing $one"; done
  fi
  [ -z "$missing" ] && return
  local how="Install the packages that hold them, listed at https://tauri.app/start/prerequisites/#linux"
  if have apt-get; then
    how="sudo apt-get install -y build-essential file pkg-config libssl-dev libgtk-3-dev libwebkit2gtk-4.1-dev librsvg2-dev libxdo-dev"
  elif have dnf; then
    how="sudo dnf install -y gcc gcc-c++ make file pkgconf-pkg-config openssl-devel gtk3-devel webkit2gtk4.1-devel librsvg2-devel libxdo-devel"
  elif have pacman; then
    how="sudo pacman -S --needed base-devel file openssl gtk3 webkit2gtk-4.1 librsvg xdotool"
  fi
  stop "These are missing:$missing. Install them with
  $how
and run this again."
}

get_node() {
  if [ -z "${SKYPLANDL_FRESH:-}" ] && have node && have npm && at_least "$(node --version)" 22.18.0; then return; fi
  local system processor name from=https://nodejs.org/dist/latest-v24.x
  system=$([ "$SYSTEM" = Darwin ] && echo darwin || echo linux)
  case "$(uname -m)" in
    arm64 | aarch64) processor=arm64 ;;
    x86_64) processor=x64 ;;
    *) stop "There is no Node.js for this processor, $(uname -m). Install Node.js 22.18 or newer and run this again." ;;
  esac
  say "Fetching Node.js"
  curl -fsSL "$from/SHASUMS256.txt" -o "$WORK/sums"
  name=$(awk -v end="-$system-$processor.tar.gz" 'index($2, end) { print $2 }' "$WORK/sums")
  [ -n "$name" ] || stop "Node.js was not found at $from."
  curl -fsSL "$from/$name" -o "$WORK/$name"
  (cd "$WORK" && grep " $name\$" sums | if have sha256sum; then sha256sum -c - >/dev/null; else shasum -a 256 -c - >/dev/null; fi) || stop "The Node.js that came is not the one its makers published."
  mkdir "$WORK/node"
  tar -xzf "$WORK/$name" -C "$WORK/node" --strip-components 1
  PATH="$WORK/node/bin:$PATH"
}

get_rust() {
  if [ -z "${SKYPLANDL_FRESH:-}" ] && have cargo && have rustc && at_least "$(rustc --version | awk '{ print $2 }')" 1.94.0; then return; fi
  say "Fetching Rust"
  export CARGO_HOME="$WORK/cargo" RUSTUP_HOME="$WORK/rustup"
  unset RUSTUP_TOOLCHAIN
  curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs -o "$WORK/rustup.sh"
  sh "$WORK/rustup.sh" -y --quiet --profile minimal --default-toolchain stable --no-modify-path >/dev/null
  PATH="$CARGO_HOME/bin:$PATH"
}

put_macos() {
  local built="$1/bundle/macos/SkyPlanDL.app" folder=/Applications app id
  [ -w "$folder" ] || { folder="$HOME/Applications"; mkdir -p "$folder"; }
  app="$folder/SkyPlanDL.app"
  if [ -e "$app" ]; then
    id=$(defaults read "$app/Contents/Info" CFBundleIdentifier 2>/dev/null || true)
    case "$id" in org.plandl.skyplandl*) ;; *) stop "$app is another app, so it was left as it is." ;; esac
    if pgrep -f "^$app/Contents/MacOS/" >/dev/null; then stop "SkyPlanDL is open. Close it and run this again."; fi
  fi
  rm -rf "$folder/.SkyPlanDL.new.app"
  cp -R "$built" "$folder/.SkyPlanDL.new.app"
  rm -rf "$app"
  mv "$folder/.SkyPlanDL.new.app" "$app"
  say "SkyPlanDL is in $folder. Open it from there, or with"
  echo "  open \"$app\"" >&2
}

put_linux() {
  local bin="$HOME/.local/bin" share="${XDG_DATA_HOME:-$HOME/.local/share}"
  mkdir -p "$bin" "$share/applications" "$share/icons/hicolor/512x512/apps"
  # Beside the old one and then in its place, which works while it is open.
  cp "$1/skyplandl" "$bin/.skyplandl.new"
  mv -f "$bin/.skyplandl.new" "$bin/skyplandl"
  cp src-tauri/icons/icon.png "$share/icons/hicolor/512x512/apps/skyplandl.png"
  cat >"$share/applications/skyplandl.desktop" <<END
[Desktop Entry]
Type=Application
Name=SkyPlanDL
Comment=Talk, and a floor plan is built as you speak
Exec="$bin/skyplandl"
Icon=skyplandl
Categories=Graphics;
END
  say "SkyPlanDL is in your applications. From a terminal:"
  echo "  $bin/skyplandl" >&2
}

main() {
  SYSTEM=$(uname -s)
  have curl && have tar || stop "This needs curl and tar."
  case "$SYSTEM" in
    Darwin) check_macos ;;
    Linux) check_linux ;;
    *) stop "This is for macOS and Linux. For Windows, see https://github.com/plandl/skyplandl#install" ;;
  esac
  WORK=$(mktemp -d "${TMPDIR:-/tmp}/skyplandl.XXXXXX")
  trap 'rm -rf "$WORK"' EXIT

  say "Fetching SkyPlanDL"
  mkdir "$WORK/source"
  curl -fsSL "https://codeload.github.com/plandl/skyplandl/tar.gz/${SKYPLANDL_REF:-main}" -o "$WORK/source.tar.gz"
  tar -xzf "$WORK/source.tar.gz" -C "$WORK/source" --strip-components 1
  get_node
  get_rust
  cd "$WORK/source"
  export CARGO_TARGET_DIR="$WORK/target"
  say "Building it, which takes a few minutes"
  # The packages' own install scripts are not needed, and are not run.
  npm ci --ignore-scripts --no-audit --no-fund --loglevel=error >&2
  if [ "$SYSTEM" = Darwin ]; then
    npx tauri build --ci --bundles app >&2
    put_macos "$WORK/target/release"
  else
    npx tauri build --ci --no-bundle >&2
    put_linux "$WORK/target/release"
  fi
}

# At the end, so that nothing runs if only a part of this file came. Nothing here reads what was typed.
main "$@" </dev/null
