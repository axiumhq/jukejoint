#!/usr/bin/env bash
# Run after building the private reader. Keep it out of the public repository.
set -eu
cd "$(dirname "$0")/.."
: "${JJ_READER:?Export JJ_READER from deadlock-replay/build-linux.sh}"
test -x "$JJ_READER/runtime/bin/java"
test -f "$JJ_READER/lib/Replay.class"
npm run typecheck
npm run build:front
CARGO_PROFILE_DEV_DEBUG=0 cargo build --manifest-path src-tauri/Cargo.toml --locked -j1 --features tauri/custom-protocol
exec src-tauri/target/debug/app-desktop --replays "$@"
