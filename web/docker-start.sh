#!/bin/sh
# The disk belongs to root when it is first attached. Hand it to the ordinary user, then run the desk as that user.
set -e
umask 077
mkdir -p "$DESK_DATA_DIR" "$CODEX_HOME"
chown -R node:node "$DESK_DATA_DIR" "$CODEX_HOME"
exec setpriv --reuid=node --regid=node --init-groups node node_modules/next/dist/bin/next start -H 0.0.0.0 -p "${PORT:-3000}"
