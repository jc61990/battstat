#!/bin/bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/common.sh
source "${SCRIPT_DIR}/scripts/common.sh"

# -- Argument parsing ----------------------------------------------------------
SKIP_BACKUP=0
SOURCE_DIR=""
FORCE=0

usage() {
  echo "Usage: sudo bash upgrade.sh [OPTIONS]"
  echo ""
  echo "Options:"
  echo "  --from <path>    Upgrade from a specific directory instead of auto-detecting"
  echo "  --skip-backup    Skip the pre-upgrade database backup"
  echo "  --force          Skip confirmation prompt"
  echo "  -h, --help       Show this help"
  echo ""
  echo "Examples:"
  echo "  sudo bash upgrade.sh                      # auto-detects source (git pull or script dir)"
  echo "  sudo bash upgrade.sh --from /tmp/battstat # upgrade from extracted zip"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --from)        SOURCE_DIR="$2"; shift 2 ;;
    --skip-backup) SKIP_BACKUP=1; shift ;;
    --force)       FORCE=1; shift ;;
    -h|--help)     usage; exit 0 ;;
    *) error "Unknown option: $1"; usage; exit 1 ;;
  esac
done

# -- Pre-flight ----------------------------------------------------------------
header "BattStat -- Upgrade"
require_root

if [ ! -d "$APP_DIR" ]; then
  error "${APP_DIR} does not exist. Run install.sh first."
  exit 1
fi

# -- Auto-detect upgrade mode --------------------------------------------------
# Priority:
#   1. --from <path> was explicitly passed
#   2. Running from APP_DIR and it is a git repo -> git pull
#   3. Script is running from a different directory that IS a git repo -> git pull there, then sync
#   4. Script is running from a different directory that is NOT a git repo -> directory sync
#   5. Nothing works -> error

if [ -n "$SOURCE_DIR" ]; then
  UPGRADE_MODE="directory"
  [ -d "$SOURCE_DIR" ] || { error "Source directory not found: ${SOURCE_DIR}"; exit 1; }
  info "Upgrade mode: from directory ${SOURCE_DIR}"

elif [ "$SCRIPT_DIR" = "$APP_DIR" ] && is_git_repo "$APP_DIR"; then
  if [ -n "$(git -C "$APP_DIR" status --porcelain --untracked-files=no 2>/dev/null)" ]; then
    error "${APP_DIR} does not match its git history (it was updated from another folder)."
    error "Run upgrade.sh from your cloned copy instead, e.g.: cd ~/battstat && sudo bash upgrade.sh"
    exit 1
  fi
  UPGRADE_MODE="git"
  info "Upgrade mode: git pull in ${APP_DIR}"
  info "Remote:  $(get_git_remote)"
  info "Current: $(get_git_version)"

elif [ "$SCRIPT_DIR" != "$APP_DIR" ] && is_git_repo "$SCRIPT_DIR"; then
  # Running from a git repo that isn't the install dir (e.g. /opt/battstat-src)
  UPGRADE_MODE="git-then-sync"
  SOURCE_DIR="$SCRIPT_DIR"
  info "Upgrade mode: git pull in ${SCRIPT_DIR} -> sync to ${APP_DIR}"
  info "Remote:  $(git -C "$SCRIPT_DIR" remote get-url origin 2>/dev/null || echo 'none')"
  info "Current: $(git -C "$SCRIPT_DIR" describe --tags --always 2>/dev/null || git -C "$SCRIPT_DIR" rev-parse --short HEAD 2>/dev/null || echo 'unknown')"

elif [ "$SCRIPT_DIR" != "$APP_DIR" ]; then
  # Running from a plain directory (not git) -- sync it
  UPGRADE_MODE="directory"
  SOURCE_DIR="$SCRIPT_DIR"
  info "Upgrade mode: sync from ${SCRIPT_DIR} to ${APP_DIR}"

else
  error "Cannot determine upgrade source. Use --from <path> to specify a source directory."
  exit 1
fi

# -- Confirm -------------------------------------------------------------------
if [ "$FORCE" -ne 1 ]; then
  echo ""
  echo "This will: backup -> stop -> update files -> npm install -> migrate DB -> restart"
  echo ""
  read -r -p "Continue? [y/N] " CONFIRM
  [[ "$CONFIRM" =~ ^[Yy]$ ]] || { info "Upgrade cancelled."; exit 0; }
fi

# -- Rollback trap -------------------------------------------------------------
BACKUP_PATH=""
ROLLBACK_NEEDED=0

DB_TOUCHED=0

rollback() {
  local rc=$?
  trap - EXIT
  if [ "$rc" -eq 0 ] || [ "$ROLLBACK_NEEDED" -ne 1 ]; then exit "$rc"; fi
  set +e
  echo ""
  error "Upgrade failed -- recovering..."
  systemctl stop "$SERVICE_NAME" 2>/dev/null
  if [ "$DB_TOUCHED" -eq 1 ] && [ -n "$BACKUP_PATH" ] && [ -f "${BACKUP_PATH}/battstat.db" ]; then
    warn "Restoring database from ${BACKUP_PATH}..."
    restore_backup "$BACKUP_PATH"
    success "Database restored"
  else
    info "Database was not changed"
  fi
  systemctl restart "$SERVICE_NAME" 2>/dev/null; sleep 3
  if systemctl is-active --quiet "$SERVICE_NAME"; then
    warn "The service is running again, but the upgrade did NOT finish. Fix the error above and run it again."
  else
    error "The service is not running. Your data is safe in ${DATA_DIR}. Check: journalctl -u ${SERVICE_NAME} -n 50"
  fi
  exit "$rc"
}
trap rollback EXIT    # also catches explicit "exit 1", which an ERR trap misses

# -- Step 1/6: Backup ----------------------------------------------------------
header "Step 1/6: Backup"
if [ "$SKIP_BACKUP" -ne 1 ]; then
  BACKUP_PATH=$(backup_data "pre-upgrade")
  prune_old_backups 5
else
  warn "Skipping backup (--skip-backup passed)"
fi

# -- Step 2/6: Stop service ----------------------------------------------------
header "Step 2/6: Stop service"
stop_service
ROLLBACK_NEEDED=1

# -- Step 3/6: Update files ----------------------------------------------------
header "Step 3/6: Update files"

if [ "$UPGRADE_MODE" = "git" ]; then
  info "Fetching from origin..."
  git -C "$APP_DIR" fetch origin

  INCOMING=$(git -C "$APP_DIR" rev-list --count "HEAD..@{upstream}" 2>/dev/null || echo 0)
  if [ "$INCOMING" -eq 0 ]; then
    warn "Already up to date -- no new commits"
  else
    info "${INCOMING} new commit(s):"
    git -C "$APP_DIR" log -20 --format="    %h %s" "HEAD..@{upstream}" 2>/dev/null || true
  fi
  git -C "$APP_DIR" pull --ff-only
  success "Updated to $(get_git_version)"

elif [ "$UPGRADE_MODE" = "git-then-sync" ]; then
  info "Pulling latest from git in ${SOURCE_DIR}..."
  git -C "$SOURCE_DIR" fetch origin

  INCOMING=$(git -C "$SOURCE_DIR" rev-list --count "HEAD..@{upstream}" 2>/dev/null || echo 0)
  if [ "$INCOMING" -eq 0 ]; then
    warn "Already up to date -- no new commits"
  else
    info "${INCOMING} new commit(s):"
    git -C "$SOURCE_DIR" log -20 --format="    %h %s" "HEAD..@{upstream}" 2>/dev/null || true
  fi
  git -C "$SOURCE_DIR" pull --ff-only

  info "Syncing updated files to ${APP_DIR}..."
  if command -v rsync &>/dev/null; then
    rsync -a --delete \
      --exclude='data/' --exclude='node_modules/' --exclude='.git/' \
      "${SOURCE_DIR}/" "${APP_DIR}/"
  else
    find "$SOURCE_DIR" -mindepth 1 -maxdepth 1 \
      ! -name 'data' ! -name 'node_modules' ! -name '.git' \
      -exec cp -r {} "$APP_DIR/" \;
  fi
  success "Synced to $(git -C "$SOURCE_DIR" rev-parse --short HEAD 2>/dev/null || echo 'unknown')"

else
  info "Syncing files from ${SOURCE_DIR} to ${APP_DIR}..."
  if command -v rsync &>/dev/null; then
    rsync -a --delete \
      --exclude='data/' --exclude='node_modules/' --exclude='.git/' \
      "${SOURCE_DIR}/" "${APP_DIR}/"
  else
    find "$SOURCE_DIR" -mindepth 1 -maxdepth 1 \
      ! -name 'data' ! -name 'node_modules' ! -name '.git' \
      -exec cp -r {} "$APP_DIR/" \;
  fi
  success "Files synced"
fi

# -- Step 4/6: npm install -----------------------------------------------------
header "Step 4/6: Install dependencies"
ensure_dependencies
ensure_build_tools
npm_install
fix_permissions

# -- Step 5/6: Database migrations --------------------------------------------
header "Step 5/6: Database migrations"
DB_TOUCHED=1
if as_service node "${APP_DIR}/scripts/migrate.js"; then
  success "Migrations complete"
  write_build_info "$SOURCE_DIR"
else
  error "Migration failed"
  exit 1
fi

# -- Step 6/6: Start service ---------------------------------------------------
header "Step 6/6: Start service"
install_service  # Re-copy unit file in case it changed
install_ssl_helper "$APP_DIR"   # root-owned helper for UI certificate installs
migrate_nginx_ssl                # point nginx at the managed cert location (one-time)
migrate_nginx_upload             # allow database backup uploads (one-time)

ROLLBACK_NEEDED=0  # Past the point of safe rollback

if start_service; then
  header "Upgrade complete"
  print_dashboard_url
  [ -n "$BACKUP_PATH" ] && info "Pre-upgrade backup: ${BACKUP_PATH}"
  list_backups
else
  error "Service failed to start after upgrade."
  error "Check logs: journalctl -u ${SERVICE_NAME} -n 50"
  [ -z "$BACKUP_PATH" ] || error "Pre-upgrade backup: ${BACKUP_PATH}"
  exit 1
fi
