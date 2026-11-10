#!/bin/bash
# Deploy OpsHub Worker through the guarded wrapper.
# Requires D1_DATABASE_ID, R2_BUCKET_NAME, CLOUDFLARE_ACCOUNT_ID and
# CLOUDFLARE_API_TOKEN in the environment; values are never printed.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR/opshub"
exec node scripts/deploy-worker.mjs "$@"
