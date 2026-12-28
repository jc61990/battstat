#!/bin/bash
# Shared functions used by install.sh, upgrade.sh, and uninstall.sh.
# Source this file -- do not run directly.

APP_DIR="/opt/battstat"
SERVICE_NAME="battstat"
SERVICE_USER="battstat"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}.service"
DATA_DIR="${APP_DIR}/data"
BACKUP_DIR="/var/backups/battstat"

# -- Colour helpers ------------------------------------------------------------
RED='\033[0;31m'; YELLOW='\033[1;33m'; GREEN='\033[0;32m'
CYAN='\033[0;36m'; BOLD='\033[1m'; RESET='\033[0m'

info()    { echo -e "${CYAN}>${RESET} $*"; }
success() { echo -e "${GREEN}[OK]${RESET} $*"; }
warn()    { echo -e "${YELLOW}[WARN]${RESET}  $*"; }
error()   { echo -e "${RED}[ERR]${RESET}  $*" >&2; }
header()  { echo -e "\n${BOLD}$*${RESET}"; echo "$(echo "$*" | tr '[:print:]' '-')"; }

# -- Root guard ----------------------------------------------------------------
require_root() {
  if [ "$(id -u)" -ne 0 ]; then
    error "This script must be run as root or with sudo."
    exit 1
  fi
}

# -- Detect distro / package manager ------------------------------------------
# Sets DISTRO (debian|fedora|rhel) and PKG_MGR (apt-get|dnf|yum).
# Safe to call multiple times -- detection result is cached.
detect_distro() {
  if [ -n "${DISTRO:-}" ]; then return; fi  # already detected
  if command -v apt-get &>/dev/null; then
    DISTRO="debian"
    PKG_MGR="apt-get"
  elif command -v dnf &>/dev/null; then
    DISTRO="fedora"
    PKG_MGR="dnf"
  elif command -v yum &>/dev/null; then
    DISTRO="rhel"
    PKG_MGR="yum"
  else
    error "Unsupported distribution. Supported: Debian/Ubuntu, Fedora, RHEL/Rocky/AlmaLinux."
    exit 1
  fi
  info "Detected: ${DISTRO} (${PKG_MGR})"
}

# -- System dependency check --------------------------------------------------
# Runs on every install/upgrade. Installs anything missing (git, curl, rsync,
# openssl, sqlite3 CLI) and verifies Node 18+ and npm. Build tools are handled
# by ensure_build_tools.
ensure_dependencies() {
  detect_distro
  info "Checking system dependencies..."
  local pkgs=() cmd
  for cmd in git curl rsync openssl sqlite3 ping; do
    command -v "$cmd" &>/dev/null || pkgs+=("$cmd")
  done

  if [ "${#pkgs[@]}" -gt 0 ]; then
    warn "Missing: ${pkgs[*]}"
    local inst=()
    for cmd in "${pkgs[@]}"; do
      case "$DISTRO:$cmd" in
        debian:sqlite3) inst+=("sqlite3") ;;
        debian:ping) inst+=("iputils-ping") ;;
        fedora:ping|rhel:ping) inst+=("iputils") ;;
        fedora:sqlite3|rhel:sqlite3) inst+=("sqlite") ;;
        *) inst+=("$cmd") ;;
      esac
    done
    case "$DISTRO" in
      debian) apt-get install -y "${inst[@]}" ;;
      *)      "${PKG_MGR}" install -y "${inst[@]}" ;;
    esac
    for cmd in "${pkgs[@]}"; do
      command -v "$cmd" &>/dev/null || { error "Could not install $cmd"; exit 1; }
    done
  fi

  command -v node &>/dev/null || { error "Node.js not found (run install.sh)"; exit 1; }
  local nv; nv=$(node -p "process.versions.node.split('.')[0]")
  [ "$nv" -ge 18 ] || { error "Node.js 18+ required (found $(node -v))"; exit 1; }
  command -v npm &>/dev/null || { error "npm not found"; exit 1; }
  success "Dependencies OK (node $(node -v), npm $(npm -v))"
}

# -- Build tools ---------------------------------------------------------------
# better-sqlite3 and ldapjs compile native C++ addons during npm install.
# On a minimal server image the compiler toolchain is often absent.
ensure_build_tools() {
  detect_distro
  info "Checking build tools (required for native npm modules)..."

  local missing=()

  command -v gcc   &>/dev/null || missing+=("gcc")
  command -v g++   &>/dev/null || missing+=("g++ / gcc-c++")
  command -v make  &>/dev/null || missing+=("make")
  command -v python3 &>/dev/null || missing+=("python3")

  if [ "${#missing[@]}" -eq 0 ]; then
    success "Build tools present"
    return
  fi

  warn "Missing build tools: ${missing[*]}"
  info "Installing compiler toolchain..."

  case "$DISTRO" in
    debian)
      apt-get install -y build-essential python3
      ;;
    fedora|rhel)
      # gcc-c++ pulls in gcc; python3 is the package name on both
      "${PKG_MGR}" install -y gcc gcc-c++ make python3
      ;;
  esac

  success "Build tools installed"
}

# -- Node.js install / check ---------------------------------------------------
ensure_node() {
  if command -v node &>/dev/null; then
    local ver
    ver=$(node -e "process.stdout.write(process.version.split('.')[0].slice(1))")
    if [ "$ver" -lt 18 ]; then
      warn "Node.js v${ver} found but 18+ is required -- upgrading..."
      install_node
    else
      success "Node.js $(node --version) already installed"
    fi
  else
    info "Node.js not found -- installing Node.js 20 LTS..."
    install_node
  fi
  success "npm $(npm --version)"
}

install_node() {
  detect_distro
  case "$DISTRO" in
    debian)
      curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
      apt-get install -y nodejs
      ;;
    fedora|rhel)
      curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
      "${PKG_MGR}" install -y nodejs
      ;;
  esac
  success "Node.js $(node --version) installed"
}

# -- System user ---------------------------------------------------------------
ensure_service_user() {
  if id "$SERVICE_USER" &>/dev/null; then
    success "System user '${SERVICE_USER}' already exists"
  else
    info "Creating system user '${SERVICE_USER}'..."
    useradd --system --no-create-home --shell /sbin/nologin "$SERVICE_USER"
    success "Created system user '${SERVICE_USER}'"
  fi
}

# -- Git detection -------------------------------------------------------------
is_git_repo() {
  git -C "$1" rev-parse --git-dir &>/dev/null 2>&1
}

get_git_version() {
  # Try APP_DIR first, then fall back to wherever the script is running from
  local repo=""
  if is_git_repo "$APP_DIR"; then
    repo="$APP_DIR"
  elif [ -n "${SCRIPT_DIR:-}" ] && is_git_repo "$SCRIPT_DIR"; then
    repo="$SCRIPT_DIR"
  fi
  if [ -n "$repo" ]; then
    # Show short hash + first line of commit message, e.g. "abc1234 Fix CSP headers"
    git -C "$repo" log -1 --format="%h %s" 2>/dev/null \
      || echo "unknown"
  else
    echo "unknown"
  fi
}

# Record installed version/commit/source repo for the System page
write_build_info() {
  local src="${1:-}" commit="" subject="" remote="" branch=""
  if [ -n "$src" ] && is_git_repo "$src"; then
    commit=$(git -C "$src" rev-parse HEAD 2>/dev/null || true)
    subject=$(git -C "$src" log -1 --format=%s 2>/dev/null || true)
    remote=$(git -C "$src" remote get-url origin 2>/dev/null || true)
    branch=$(git -C "$src" rev-parse --abbrev-ref HEAD 2>/dev/null || true)
  fi
  node "${APP_DIR}/scripts/write-build-info.js" "$APP_DIR" "$DATA_DIR" "$commit" "$subject" "$remote" "$branch" \
    || warn "Could not record build info (System page version check will be limited)"
}

get_git_remote() {
  git -C "$APP_DIR" remote get-url origin 2>/dev/null || echo ""
}

# -- npm install ---------------------------------------------------------------
npm_install() {
  info "Installing Node.js dependencies..."
  cd "$APP_DIR"

  # Native modules are tied to the Node ABI. If Node changed (e.g. OS upgrade),
  # wipe node_modules so everything is rebuilt cleanly.
  local nv_file="$APP_DIR/node_modules/.node-abi"
  local nv_now; nv_now="$(node -p 'process.versions.modules')"
  if [ -d "$APP_DIR/node_modules" ] && [ "$(cat "$nv_file" 2>/dev/null)" != "$nv_now" ]; then
    warn "Node.js version changed (ABI $nv_now) -- rebuilding node_modules"
    rm -rf "$APP_DIR/node_modules"
  fi

  # Show output but suppress the noisy funding/audit lines
  if ! npm install --omit=dev 2>&1 \
      | grep -v "^npm warn" \
      | grep -v "^npm notice" \
      | grep -v "funding" \
      | grep -v "looking for funding"; then
    error "npm install failed -- check output above"
    exit 1
  fi

  # Refresh within-range versions so security fixes are picked up (no lockfile)
  npm update --omit=dev >/dev/null 2>&1 || true
  echo "$nv_now" > "$nv_file"
  success "Dependencies installed"
}

# -- Permissions ---------------------------------------------------------------
fix_permissions() {
  chown -R "${SERVICE_USER}:${SERVICE_USER}" "$APP_DIR"
  chmod 750 "$APP_DIR"
  chmod 770 "$DATA_DIR"
  if [ -f "${DATA_DIR}/battstat.db" ]; then
    chmod 660 "${DATA_DIR}/battstat.db"
    chown "${SERVICE_USER}:${SERVICE_USER}" "${DATA_DIR}/battstat.db"
  fi
  if [ -f "${DATA_DIR}/.secret.key" ]; then
    chown "${SERVICE_USER}:${SERVICE_USER}" "${DATA_DIR}/.secret.key"
    chmod 600 "${DATA_DIR}/.secret.key"
  fi
  if [ -d "${APP_DIR}/node_modules" ]; then
    chmod 750 "${APP_DIR}/node_modules"
  fi
}

# -- SSL management (UI-driven certificate install) ----------------------------
# Installs the root-owned helper + systemd path unit, and points the BattStat nginx site at
# /etc/battstat/ssl/active/ so certificates chosen in System -> SSL Certificate can be applied
# without the web app ever running as root. Safe to run repeatedly.
install_ssl_helper() {
  local src="${1:-$APP_DIR}"
  command -v nginx &>/dev/null || { info "nginx not installed -- skipping SSL management setup"; return 0; }
  command -v systemctl &>/dev/null || return 0
  install -o root -g root -m 755 "${src}/scripts/ssl/battstat-ssl-apply" /usr/local/sbin/battstat-ssl-apply
  install -o root -g root -m 644 "${src}/scripts/ssl/battstat-ssl.service" /etc/systemd/system/battstat-ssl.service
  install -o root -g root -m 644 "${src}/scripts/ssl/battstat-ssl.path"    /etc/systemd/system/battstat-ssl.path
  mkdir -p /etc/battstat/ssl && chmod 755 /etc/battstat /etc/battstat/ssl
  [ -d /etc/battstat/ssl/active ] && chmod 755 /etc/battstat/ssl/active
  mkdir -p "${DATA_DIR}/certs" && chown "${SERVICE_USER}:${SERVICE_USER}" "${DATA_DIR}/certs" && chmod 750 "${DATA_DIR}/certs"
  systemctl daemon-reload
  systemctl enable --now battstat-ssl.path >/dev/null 2>&1 || warn "Could not enable battstat-ssl.path"
  success "SSL management helper installed"
}

migrate_nginx_ssl() {
  local conf=""
  for c in /etc/nginx/sites-available/battstat /etc/nginx/conf.d/battstat.conf; do [ -f "$c" ] && conf="$c" && break; done
  [ -n "$conf" ] || return 0
  command -v nginx &>/dev/null || return 0
  if grep -q '/etc/battstat/ssl/active/' "$conf"; then return 0; fi

  local crt key
  crt="$(grep -m1 -E '^\s*ssl_certificate\s' "$conf" | awk '{print $2}' | tr -d ';')"
  key="$(grep -m1 -E '^\s*ssl_certificate_key\s' "$conf" | awk '{print $2}' | tr -d ';')"
  if [ ! -f "$crt" ] || [ ! -f "$key" ]; then warn "Could not find the current nginx certificate files -- skipping SSL migration"; return 0; fi

  info "Moving nginx certificate to the managed location..."
  mkdir -p /etc/battstat/ssl/active && chmod 755 /etc/battstat /etc/battstat/ssl /etc/battstat/ssl/active
  cp "$crt" /etc/battstat/ssl/active/fullchain.pem
  cp "$key" /etc/battstat/ssl/active/privkey.pem
  chmod 644 /etc/battstat/ssl/active/fullchain.pem; chmod 600 /etc/battstat/ssl/active/privkey.pem
  cp -p "$conf" "${conf}.bak-ssl-$(date +%Y%m%d%H%M%S)"
  sed -i -E 's|^(\s*ssl_certificate\s+).*;|\1/etc/battstat/ssl/active/fullchain.pem;|; s|^(\s*ssl_certificate_key\s+).*;|\1/etc/battstat/ssl/active/privkey.pem;|' "$conf"
  if nginx -t >/dev/null 2>&1; then
    systemctl reload nginx 2>/dev/null || true
    success "nginx now uses /etc/battstat/ssl/active/"
    # adopt the existing cert into the certificate list shown in the UI
    DB_PATH="${DATA_DIR}/battstat.db" node "${APP_DIR}/scripts/import-cert.js" "$crt" "$key" "Existing certificate" 2>/dev/null \
      && success "Existing certificate added to the SSL list" || true
    chown -R "${SERVICE_USER}:${SERVICE_USER}" "${DATA_DIR}/certs" 2>/dev/null || true
  else
    warn "nginx test failed after migration -- restoring previous config"
    cp -p "$(ls -t ${conf}.bak-ssl-* | head -1)" "$conf"
    nginx -t >/dev/null 2>&1 && systemctl reload nginx 2>/dev/null || true
  fi
}

# -- Systemd -------------------------------------------------------------------
install_service() {
  info "Installing systemd service..."
  if [ -f "$SERVICE_FILE" ]; then
    # Service file already exists -- preserve custom Environment= lines.
    # Extract current non-default values for HOST, HTTPS, ALLOWED_ORIGIN, DB_PATH, PORT
    local cur_host cur_https cur_origin cur_db cur_port
    cur_host=$(grep   "^Environment=HOST="           "$SERVICE_FILE" | cut -d= -f3-)
    cur_https=$(grep  "^Environment=HTTPS="          "$SERVICE_FILE" | cut -d= -f3-)
    cur_origin=$(grep "^Environment=ALLOWED_ORIGIN=" "$SERVICE_FILE" | cut -d= -f3-)
    cur_db=$(grep     "^Environment=DB_PATH="        "$SERVICE_FILE" | cut -d= -f3-)
    cur_port=$(grep   "^Environment=PORT="           "$SERVICE_FILE" | cut -d= -f3-)

    # Install fresh copy from repo
    cp "${APP_DIR}/battstat.service" "$SERVICE_FILE"

    # Re-apply preserved values if they were set
    [ -n "$cur_host" ]   && sed -i "s|^Environment=HOST=.*|Environment=HOST=${cur_host}|"                   "$SERVICE_FILE"
    [ -n "$cur_https" ]  && sed -i "s|^# Environment=HTTPS=true|Environment=HTTPS=${cur_https}|"            "$SERVICE_FILE"
    [ -n "$cur_origin" ] && sed -i "s|^# Environment=ALLOWED_ORIGIN=.*|Environment=ALLOWED_ORIGIN=${cur_origin}|" "$SERVICE_FILE"
    [ -n "$cur_db" ]     && sed -i "s|^Environment=DB_PATH=.*|Environment=DB_PATH=${cur_db}|"               "$SERVICE_FILE"
    [ -n "$cur_port" ]   && sed -i "s|^Environment=PORT=.*|Environment=PORT=${cur_port}|"                   "$SERVICE_FILE"

    info "Service file updated (custom environment settings preserved)"
  else
    cp "${APP_DIR}/battstat.service" "$SERVICE_FILE"
    info "Service file installed"
  fi
  systemctl daemon-reload
  systemctl enable "$SERVICE_NAME"
  success "Service installed and enabled"
}

start_service() {
  info "Starting service..."
  systemctl restart "$SERVICE_NAME"
  sleep 3
  if systemctl is-active --quiet "$SERVICE_NAME"; then
    success "Service is running"
    return 0
  else
    error "Service failed to start. Check: journalctl -u ${SERVICE_NAME} -n 50"
    return 1
  fi
}

stop_service() {
  if systemctl is-active --quiet "$SERVICE_NAME" 2>/dev/null; then
    info "Stopping service..."
    systemctl stop "$SERVICE_NAME"
    success "Service stopped"
  fi
}

disable_service() {
  if systemctl is-enabled --quiet "$SERVICE_NAME" 2>/dev/null; then
    info "Disabling service..."
    systemctl disable "$SERVICE_NAME"
  fi
}

# -- Backup --------------------------------------------------------------------
backup_data() {
  local label="${1:-manual}"
  local ts dest
  ts=$(date +%Y%m%d_%H%M%S)
  dest="${BACKUP_DIR}/${ts}_${label}"

  mkdir -p "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"

  if [ -f "${DATA_DIR}/battstat.db" ]; then
    info "Backing up database to ${dest}..."
    mkdir -p "$dest"
    cp "${DATA_DIR}/battstat.db" "${dest}/battstat.db"
    # Credentials in the DB are encrypted -- the key must be backed up with it
    if [ -f "${DATA_DIR}/.secret.key" ]; then
      cp "${DATA_DIR}/.secret.key" "${dest}/secret.key"
      chmod 600 "${dest}/secret.key"
    fi
    printf "version=%s\ntimestamp=%s\nlabel=%s\n" \
      "$(get_git_version)" "$ts" "$label" > "${dest}/backup.info"
    success "Database backed up to ${dest}/battstat.db"
    echo "$dest"
  else
    warn "No database found at ${DATA_DIR}/battstat.db -- skipping backup"
    echo ""
  fi
}

list_backups() {
  if [ -d "$BACKUP_DIR" ] && [ "$(ls -A "$BACKUP_DIR" 2>/dev/null)" ]; then
    echo ""
    info "Available backups in ${BACKUP_DIR}:"
    for d in "${BACKUP_DIR}"/*/; do
      if [ -f "${d}backup.info" ]; then
        local ts ver label
        ts=$(grep    "^timestamp=" "${d}backup.info" | cut -d= -f2)
        ver=$(grep   "^version="   "${d}backup.info" | cut -d= -f2)
        label=$(grep "^label="     "${d}backup.info" | cut -d= -f2)
        printf "  %-30s  ver: %-12s  %s\n" "$(basename "$d")" "$ver" "$label"
      fi
    done
  fi
}

# Keep only the most recent N backups, delete the rest.
prune_old_backups() {
  local keep="${1:-2}"
  [ -d "$BACKUP_DIR" ] || return
  # List subdirectories sorted oldest-first, skip the final-uninstall dir
  local all_backups
  all_backups=$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d \
    ! -name 'final_uninstall' | sort)
  local total
  total=$(echo "$all_backups" | grep -c . 2>/dev/null || echo 0)
  if [ "$total" -le "$keep" ]; then
    return
  fi
  local to_delete
  to_delete=$(echo "$all_backups" | head -n $(( total - keep )))
  local count=0
  while IFS= read -r dir; do
    [ -z "$dir" ] && continue
    rm -rf "$dir"
    count=$(( count + 1 ))
  done <<< "$to_delete"
  [ "$count" -gt 0 ] && info "Pruned ${count} old backup(s), kept ${keep} most recent"
}

# -- nginx reverse proxy setup -------------------------------------------------
setup_nginx() {
  local hostname="$1"

  info "Setting up nginx reverse proxy for https://${hostname}..."

  # Install nginx if missing
  if ! command -v nginx &>/dev/null; then
    info "Installing nginx..."
    case "$DISTRO" in
      debian) apt-get install -y nginx ;;
      fedora|rhel) "${PKG_MGR}" install -y nginx ;;
    esac
  fi

  # Install openssl if missing
  if ! command -v openssl &>/dev/null; then
    info "Installing openssl..."
    case "$DISTRO" in
      debian) apt-get install -y openssl ;;
      fedora|rhel) "${PKG_MGR}" install -y openssl ;;
    esac
  fi

  # Generate self-signed certificate
  local cert_dir="/etc/ssl/battstat"
  mkdir -p "$cert_dir"
  chmod 700 "$cert_dir"

  if [ ! -f "${cert_dir}/${hostname}.crt" ]; then
    info "Generating self-signed certificate for ${hostname}..."
    openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
      -keyout "${cert_dir}/${hostname}.key" \
      -out    "${cert_dir}/${hostname}.crt" \
      -subj   "/CN=${hostname}" \
      -addext "subjectAltName=DNS:${hostname}" \
      2>/dev/null
    chmod 600 "${cert_dir}/${hostname}.key"
    success "Certificate generated at ${cert_dir}/${hostname}.crt"
  else
    info "Certificate already exists -- skipping generation"
  fi

  # Managed location used by the SSL tab (System -> SSL Certificate)
  mkdir -p /etc/battstat/ssl/active && chmod 755 /etc/battstat /etc/battstat/ssl /etc/battstat/ssl/active
  if [ ! -f /etc/battstat/ssl/active/fullchain.pem ]; then
    cp "${cert_dir}/${hostname}.crt" /etc/battstat/ssl/active/fullchain.pem
    cp "${cert_dir}/${hostname}.key" /etc/battstat/ssl/active/privkey.pem
    chmod 644 /etc/battstat/ssl/active/fullchain.pem; chmod 600 /etc/battstat/ssl/active/privkey.pem
    SELF_SIGNED_CRT="${cert_dir}/${hostname}.crt"; SELF_SIGNED_KEY="${cert_dir}/${hostname}.key"
  fi

  # Write nginx site config
  local nginx_conf="/etc/nginx/sites-available/battstat"
  # Fedora/RHEL uses conf.d instead of sites-available
  if [ ! -d /etc/nginx/sites-available ]; then
    nginx_conf="/etc/nginx/conf.d/battstat.conf"
  fi

  cat > "$nginx_conf" << NGINXEOF
# BattStat reverse proxy -- managed by install.sh
# Regenerate with: sudo bash ${APP_DIR}/install.sh

server {
    listen 80;
    server_name ${hostname};
    return 301 https://\$host\$request_uri;
}

server {
    listen 443 ssl;
    server_name ${hostname};

    ssl_certificate     /etc/battstat/ssl/active/fullchain.pem;
    ssl_certificate_key /etc/battstat/ssl/active/privkey.pem;
    ssl_protocols       TLSv1.2 TLSv1.3;
    ssl_ciphers         HIGH:!aNULL:!MD5;
    ssl_session_cache   shared:SSL:10m;
    ssl_session_timeout 10m;

    # Proxy to BattStat
    location / {
        proxy_pass         http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header   Upgrade    \$http_upgrade;
        proxy_set_header   Connection "upgrade";
        proxy_set_header   Host              \$host;
        proxy_set_header   X-Real-IP         \$remote_addr;
        proxy_set_header   X-Forwarded-For   \$proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto \$scheme;
        proxy_read_timeout 86400s;
        proxy_buffering    off;
    }
}
NGINXEOF

  success "Nginx config written to ${nginx_conf}"

  # Enable the site on Debian/Ubuntu (sites-available/sites-enabled pattern)
  if [ -d /etc/nginx/sites-enabled ]; then
    ln -sf "$nginx_conf" /etc/nginx/sites-enabled/battstat 2>/dev/null || true
  fi

  # Test and reload nginx
  if nginx -t 2>/dev/null; then
    systemctl enable nginx 2>/dev/null || true
    systemctl reload nginx 2>/dev/null || systemctl start nginx
    success "Nginx configured and reloaded"
  else
    error "Nginx config test failed -- check: nginx -t"
    return 1
  fi

  # Update the service file to use HTTPS mode and lock to localhost
  local svc_file="$SERVICE_FILE"
  # Switch HOST to 127.0.0.1 -- nginx handles external access
  sed -i 's/^Environment=HOST=.*/Environment=HOST=127.0.0.1/' "$svc_file"
  # Enable secure cookie flag
  sed -i 's/^# Environment=HTTPS=true/Environment=HTTPS=true/' "$svc_file"
  # Set allowed origin
  if grep -q "ALLOWED_ORIGIN" "$svc_file"; then
    sed -i "s|^# Environment=ALLOWED_ORIGIN=.*|Environment=ALLOWED_ORIGIN=https://${hostname}|" "$svc_file"
  else
    echo "Environment=ALLOWED_ORIGIN=https://${hostname}" >> "$svc_file"
  fi
  systemctl daemon-reload
  success "Service updated: HOST=127.0.0.1, HTTPS=true, ALLOWED_ORIGIN=https://${hostname}"

  # Open firewall for HTTPS if needed
  if command -v ufw &>/dev/null && ufw status | grep -q "Status: active"; then
    ufw allow 443/tcp comment "BattStat HTTPS" 2>/dev/null || true
    ufw allow 80/tcp  comment "BattStat HTTP redirect" 2>/dev/null || true
    info "ufw: opened ports 80 and 443"
  fi
  if command -v firewall-cmd &>/dev/null; then
    firewall-cmd --permanent --add-service=https 2>/dev/null || true
    firewall-cmd --permanent --add-service=http  2>/dev/null || true
    firewall-cmd --reload 2>/dev/null || true
    info "firewalld: opened http and https services"
  fi
}

# -- Post-install summary ------------------------------------------------------
print_dashboard_url() {
  local ip
  ip=$(hostname -I 2>/dev/null | awk '{print $1}')
  echo ""
  echo -e "${GREEN}${BOLD}  Dashboard -> http://${ip}:3000${RESET}"
  echo ""
}

print_useful_commands() {
  echo "  journalctl -u ${SERVICE_NAME} -f           # live logs"
  echo "  systemctl status ${SERVICE_NAME}            # service status"
  echo "  systemctl restart ${SERVICE_NAME}           # restart"
  echo "  node ${APP_DIR}/scripts/create-admin.js    # add admin user"
  echo "  sudo bash ${APP_DIR}/upgrade.sh             # upgrade to latest"
  echo "  sudo bash ${APP_DIR}/uninstall.sh           # uninstall"
}
