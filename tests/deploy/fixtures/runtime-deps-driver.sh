#!/usr/bin/env bash
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
# shellcheck source=../../../scripts/runtime-deps.sh
source "${BASH_SOURCE[0]%/*}/../../../scripts/runtime-deps.sh"
commander_install_production_deps "$1"
