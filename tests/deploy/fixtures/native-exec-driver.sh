#!/usr/bin/env bash
set -euo pipefail

# shellcheck source-path=SCRIPTDIR
# shellcheck source=../../../deploy/linux/native-exec.sh
source "${BASH_SOURCE[0]%/*}/../../../deploy/linux/native-exec.sh"

action="${1:-}"
shift || exit 2
case "$action" in
  native_exec) native_exec "$@" ;;
  native_objdump) native_objdump "$@" ;;
  *) exit 2 ;;
esac
