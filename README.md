# BattStat

Self-hosted UPS battery health dashboard. Polls UPS devices via SNMP, displays live battery status, runtime, power readings, and diagnostic data. Supports multi-site management, role-based access control with per-role site restrictions, local users, LDAP / Active Directory authentication, and email alerting.

**Current version: 1.25.0**

---

## Screenshots

Everything below is made-up demo data.

![Overview dashboard](docs/screenshots/overview.png)

<details>
<summary><b>See every page</b></summary>

| **All Devices** | **Device details** |
|---|---|
| ![All Devices](docs/screenshots/devices.png) | ![Device details](docs/screenshots/device-details.png) |
| **Alerts** | **Sites** |
| ![Alerts](docs/screenshots/alerts.png) | ![Sites](docs/screenshots/sites.png) |
| **SNMP settings** | **Alert settings** |
| ![SNMP settings](docs/screenshots/snmp-settings.png) | ![Alert settings](docs/screenshots/alert-settings.png) |
| **Local users** | **Roles** |
| ![Local users](docs/screenshots/users.png) | ![Roles](docs/screenshots/roles.png) |
| **LDAP / Active Directory** | **Audit log** |
| ![LDAP / Active Directory](docs/screenshots/ldap.png) | ![Audit log](docs/screenshots/audit-log.png) |
| **System overview** | **Database tools** |
| ![System overview](docs/screenshots/system.png) | ![Database tools](docs/screenshots/system-database.png) |
| **SSL certificate** | **Sign in** |
| ![SSL certificate](docs/screenshots/system-ssl.png) | ![Sign in](docs/screenshots/login.png) |
| **Acknowledged and maintenance** | **Appearance** |
| ![Acknowledged and maintenance](docs/screenshots/maintenance.png) | ![Appearance](docs/screenshots/appearance.png) |
| **Skyline login screen** | **Front panel login screen** |
| ![Skyline login screen](docs/screenshots/login-skyline.png) | ![Front panel login screen](docs/screenshots/login-panel.png) |
| **Overview, light theme** | **Active sessions** |
| ![Overview, light theme](docs/screenshots/overview-light.png) | ![Active sessions](docs/screenshots/sessions.png) |

</details>

---

## Features

- **SNMP auto-detection** — tries SNMPv3 first, falls back to v2c/v1 on auth errors only. Saves working version per device
- **SNMPv3 auth auto-detection** — cycles through SHA/AES combinations (SHA-1, SHA-256, SHA-512 × AES-128, AES-256) per device until one works, saves the result
- **Multi-vendor support** — APC, Eaton/Powerware, CyberPower, Tripp Lite NMC5/PADM20
- **Live updates** — WebSocket push, no page refresh needed
- **Multi-site** — group devices by physical location, filter dashboard by site
- **Role-based access** — custom roles with per-permission and per-site restrictions (works for LDAP users)
- **LDAP/AD auth** — no domain join required; maps AD groups to roles
- **Excel export** — export current filtered/sorted device view to .xlsx with all poll data
- **In-browser notifications** — real-time toast alerts and bell icon with dropdown on status changes via WebSocket, no OS permissions required
- **Acknowledge alerts** — stop emails about a known problem for a number of days, and still be alerted if something new or worse happens
- **Maintenance mode** — silence a device or a whole site for a set time while you work on it
- **Appearance** — four login screens, six logos and optional dashboard animations, chosen by an administrator
- **Email alerting** — SMTP alerts on critical/warning/offline/power-event status changes, with configurable reminder interval
- **Battery part number auto-fill** — looks up replacement part from SNMP model string
- **Battery install date auto-fill** — reads last-replaced date from Tripp Lite NMC5 via SNMP
- **Device drawer** — click any device for full detail: power readings, diagnostics, self-test, transfer history, IP link
- **Dark mode** — manual toggle, persists across sessions
- **nginx reverse proxy** — optional HTTPS setup with self-signed cert, fully automated from installer
- **Git-based upgrades** — single command, auto-backup with 5-backup retention, DB migrations automatic

---

## Requirements

- Linux (Ubuntu 20.04+ / Debian 11+ / Fedora 37+ / RHEL 8+)
- Node.js 22+ (24 LTS recommended)
- Network access to UPS devices on UDP 161
- UPS NMC with SNMP enabled (SNMPv3 recommended, v2c/v1 supported)
- For LDAP/AD: service account with read access to your directory
- For email alerting: SMTP relay or mail account (Office 365, Gmail, internal relay)

---

## Quick install

```bash
# From git (recommended)
git clone https://github.com/jc61990/battstat.git ~/battstat
cd ~/battstat
sudo bash install.sh
```

Keep the `~/battstat` folder: upgrades are pulled into it. Don't clone into `/tmp`, which is wiped on reboot. The app itself runs from `/opt/battstat`.

No git on the server? Download `battstat-<version>.zip` from [Releases](https://github.com/jc61990/battstat/releases/latest), then:

```bash
unzip battstat-<version>.zip -d ~
cd ~/battstat
sudo bash install.sh
```

The installer prompts whether to set up an nginx HTTPS reverse proxy. If yes, it asks for a hostname, generates a self-signed certificate, writes the nginx config, and updates the service file automatically.

After install the dashboard is at `http://<server-ip>:3000` (or `https://<hostname>` if nginx was configured).

---

## First-time setup

### 1. Configure SNMP
Go to **SNMP Settings** and enter your SNMPv3 credentials. Set the community string for any v2c/v1 devices. Use **Bulk SNMP version override** to reset all devices to Auto-detect if needed.

### 2. Add sites and devices
- **Sites** → **+ Add Site**
- **All Devices** → **+ Add Device** — add each UPS by IP

The **Model hint** field drives vendor detection — include `apc`, `eaton`, `cyber`, or `tripp`. SNMP version defaults to Auto-detect.

### 3. Configure LDAP (optional)
**Users & Roles** → **LDAP / Active Directory**. UPN format (`user@domain.com`) works for Bind DN. Use the Test button to verify. Map AD groups to roles in the Group Mappings tab.

### 4. Configure email alerting (optional)
**Alerting** (Admin section) → enter SMTP settings, recipients, and choose which conditions trigger alerts.

---

## SNMP support

### Version auto-detection
Auto mode tries v3 first, then v2c, then v1 — **only falls back on authentication errors**, not timeouts. Timeouts mean the device is unreachable; no fallback is attempted. Once a working version is discovered it is saved to the device record.

### SNMPv3 auth auto-detection
When a device fails v3 auth, BattStat cycles through these combinations in order and saves the working one:

| # | Auth | Priv | Common use |
|---|---|---|---|
| 1 | SHA (SHA-1) | AES (AES-128) | APC NMC2, most NMC3 |
| 2 | SHA-256 | AES-128 | Newer NMC3 firmware |
| 3 | SHA-256 | AES-256 | NMC3 latest |
| 4 | SHA-512 | AES-128 | Rare |
| 5 | SHA-512 | AES-256 | Rare |

### OID coverage by vendor

| Field | APC | Tripp Lite NMC5 | Eaton | CyberPower |
|---|---|---|---|---|
| Battery % | ✓ | ✓ | ✓ | ✓ |
| Temperature | ✓ | ✓ (°F→°C) | ✓ | ✓ |
| Runtime | ✓ | ✓ | ✓ | ✓ |
| Replace date | ✓ | ✓ | — | — |
| Input voltage | ✓ | ✓ | ✓ | ✓ |
| Output voltage | ✓ | ✓ | ✓ | ✓ |
| Output load % | ✓ | ✓ | ✓ | ✓ |
| Input frequency | ✓ | ✓ | — | — |
| Output current | ✓ | ✓ | — | — |
| Self-test result/date | ✓ | ✓ | — | — |
| Last transfer reason | ✓ | ✓ | — | — |
| Transfer count | ✓ | — | — | — |
| Serial number | ✓ | ✓ | — | ✓ |
| Firmware | ✓ | ✓ | — | — |

---

## Authentication

### Local users
PBKDF2-SHA256 passwords (310,000 iterations). Configurable session duration. Session-only or persistent.

### LDAP / Active Directory
**Locked out?** If the Bind DN account's password changed, no AD user can sign in. On the server run `sudo node /opt/battstat/scripts/ldap-test.js` and enter the new password when asked. Use a dedicated service account for the Bind DN, not a person's account, so this doesn't happen at every password change.

1. Binds using the service account
2. Searches for the user's DN using the filter (default: `sAMAccountName={{username}}`)
3. Re-binds as that user to verify their password
4. Reads `memberOf` and maps AD groups to roles
5. Falls back to default role if configured, otherwise denies access

Example settings:
```
URL:           ldap://dc01.company.local
Bind DN:       svc-battstat@company.local
Search base:   DC=company,DC=local
Search filter: (sAMAccountName={{username}})
```

### Roles and permissions

| Permission | Description |
|---|---|
| `can_view` | View dashboard and poll data |
| `can_edit_devices` | Add, edit, delete devices |
| `can_manage_sites` | Add, edit, delete sites — also bypasses site restrictions |
| `can_manage_users` | Manage users, roles, LDAP config, audit log, alerting |
| `can_manage_snmp` | View and edit SNMP settings |
| `can_poll` | Trigger manual on-demand polls |

System roles (read-only): **Administrator** (all permissions), **Viewer** (`can_view` only).

### Per-role site access
Roles can be restricted to specific sites. Any user (local or LDAP) with that role only sees devices and data from those sites — enforced server-side on every API request. Roles with `can_manage_sites` always see everything. Empty site list = unrestricted.

---

## Email alerting

Configured under **Alerting** in the Admin section (requires Administrator role).

**Alert conditions:**
- Device status changes to Critical
- Device status changes to Warning
- Device goes offline (unreachable)

**Behavior:**
- Alert fires immediately on status change
- Reminders are combined into one summary email per person, grouped by site, listing only the sites that person receives alerts for
- Reminders repeat while the condition persists, in one of two modes (Alert Settings -> Reminders):
  - **Every few hours**: after the configured interval (default 24h; battery age repeats weekly)
  - **Only on certain days**: on the weekdays you check, at the time you set (server time zone), e.g. Mon and Thu at 11:00. If the service is down at that time, reminders still go out if it is back within 2 hours; otherwise they wait for the next scheduled day
- Alert state clears automatically when the device recovers

**SMTP settings:** host, port, username, password, from address, TLS toggle. Use **Send test email** to verify before enabling.

**Recipients:** comma-separated list of email addresses.

---

## Alert thresholds

| Condition | Warning | Critical |
|---|---|---|
| Battery charge | < 40% | < 20% |
| Battery temperature | ≥ 40°C | ≥ 45°C |
| Estimated runtime | < 20 min | < 10 min |
| Battery age (4-year assumed life) | < 180 days remaining | Overdue |
| UPS-reported replace date | < 90 days | Overdue |
| UPS battery status | — | Low / Fault / Depleted |

---

## Device fields

| Field | Notes |
|---|---|
| Site | Required |
| Device name | Required |
| IP address | Required, UDP 161 reachable |
| Floor / location | Optional label |
| Serial number | Manual entry — SNMP serial shown separately |
| Model hint | Vendor keyword or full model string. Full string triggers part number auto-fill |
| Replacement part # | Auto-filled from model lookup if blank |
| Battery installed date | Auto-filled from Tripp Lite SNMP if blank. Required for life bar |
| SNMP version | Auto (default), v3 only, v2c only, v1 only |

---

## Replacement battery part lookup

Auto-fills when blank from SNMP model string:

| Model | Part |
|---|---|
| Smart-UPS SRT 1000/1500 | APCRBC155 |
| Smart-UPS SRT 2200 | APCRBC141 |
| Smart-UPS SRT 3000–10000 | APCRBC140 |
| Smart-UPS 1500 | APCRBC115 |
| Smart-UPS 2200/3000 | APCRBC117 |
| Smart-UPS SMT 750/1000 | APCRBC123 |
| SU2200RTXLCD2U | RBC94-2U |

Additional models in `BATTERY_PART_LOOKUP` in `poller.js`.

---

## nginx reverse proxy

Automated from installer. To configure on an existing install:

```bash
source /opt/battstat/scripts/common.sh
detect_distro
setup_nginx battstat.yourdomain.com
sudo systemctl restart battstat
```

Installs nginx, generates a self-signed cert, writes the site config, opens the firewall, and sets `HOST=127.0.0.1`, `HTTPS=true`, `ALLOWED_ORIGIN` in the service file.

### Using your own certificate (no command line)
**Admin -> System -> SSL Certificate**:
1. **Import**: upload a certificate + private key (PEM; optional key password and intermediate/chain file), or a **PFX/PKCS#12** file with its password. The cert must match the key and must not be expired; a warning shows if it doesn't cover your hostname.
2. Pick it in the drop-down and click **Use selected certificate**.
3. Click **Reload web server**. The page reports success or failure, and the previous certificate is restored automatically if nginx rejects the new one.

How it works: nginx reads `/etc/battstat/ssl/active/{fullchain,privkey}.pem`. The web app runs unprivileged and only drops a request file; a small root-owned helper (`/usr/local/sbin/battstat-ssl-apply`, triggered by the `battstat-ssl.path` systemd unit) validates the files, installs them, runs `nginx -t` and reloads nginx. Imported certificates are stored in `data/certs/` (keys mode 600). Existing installs are migrated automatically by `upgrade.sh` (the old cert is kept and appears in the list; the nginx site file is backed up as `battstat.bak-ssl-*`).

## Database tools
**Admin -> System -> Database**: create/download/delete backups, upload a backup, **Restore**, **Compact** (VACUUM, optional pruning of old poll history) and an integrity check. Backups are stored in `data/backups/` (login sessions removed), an automatic backup runs daily (keeps 14; `BATTSTAT_AUTO_BACKUP=0` disables, `BATTSTAT_BACKUP_KEEP=N` changes the count). Restore takes a safety copy first, restarts the service, signs everyone out, and keeps the replaced database as `battstat.db.pre-restore-*` (last 2). **Keep a copy of `data/.secret.key`** - stored credentials are encrypted with it and it is not inside the backup files.

---

## Environment variables

Set in `/etc/systemd/system/battstat.service`:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP listen port |
| `HOST` | `0.0.0.0` | Bind address. `127.0.0.1` when behind nginx |
| `DB_PATH` | `/opt/battstat/data/battstat.db` | SQLite database path |
| `HTTPS` | _(unset)_ | Set `true` to enable `Secure` cookie flag |
| `ALLOWED_ORIGIN` | _(unset)_ | Restrict WebSocket to this origin |
| `BATTSTAT_AUTO_BACKUP` | `1` | Daily automatic database backup (`0` disables) |
| `BATTSTAT_BACKUP_KEEP` | `14` | Automatic backups to keep |

---

## Upgrading

```bash
cd ~/battstat
git pull
sudo bash upgrade.sh
```

Lost the folder, or cloned into `/tmp` originally? Clone it again to `~/battstat` and run `sudo bash upgrade.sh` there. Your data and settings live in `/opt/battstat` and are kept.

Installed from a zip? Download the new one from [Releases](https://github.com/jc61990/battstat/releases/latest), then:

```bash
unzip -o battstat-<version>.zip -d ~
cd ~/battstat
sudo bash upgrade.sh
```

Backs up the database (keeps 5 most recent), stops the service, syncs files, runs `npm install`, runs DB migrations, restarts. Custom environment settings (HOST, HTTPS, ALLOWED_ORIGIN) are preserved automatically. Rolls back on failure.

---

## Acknowledge and maintenance

Both are on the device panel (click any device), and **Acknowledge** is also on the Alerts page. They need the *edit devices* permission.

| | Acknowledge | Maintenance |
|---|---|---|
| Use it when | you know about a problem and a fix is on the way | you are about to unplug, move or test a UPS |
| Silences | only the problems the device has right now | every alert from the device, or its whole site |
| Lasts | 1 to 365 days | 15 minutes to 365 days |
| Still alerts if | something new goes wrong, a warning becomes critical, or the power fails | nothing, until it ends |
| Ends early when | the problem has been gone for an hour | you press **End now** |

If a problem is still there when either one ends, it alerts again as new. Both are recorded in the audit log and the device's alert history.

---

## Appearance

**Admin → Appearance** (administrators only) sets the login screen, logo and dashboard animations for everyone. Everything starts on the classic look with animations off. "Try it" previews a login screen without sending anything. Computers set to reduce motion show still versions. No outside libraries are used.

---

## Publishing a release

On GitHub: **Actions → Release → Run workflow**. It reads the version from `package.json`, builds `battstat-<version>.zip`, and publishes it with the changelog entries since the last release. It stops if that version is already released or the README doesn't match. No passwords or keys are stored: it uses GitHub's temporary token, limited to this repository's contents.

---

## Useful commands

```bash
journalctl -u battstat -f                        # live logs
systemctl restart battstat                        # restart
node /opt/battstat/scripts/create-admin.js       # add admin user
cd ~/battstat && git pull && sudo bash upgrade.sh # upgrade
sudo bash /opt/battstat/uninstall.sh             # uninstall (keeps DB)
sudo bash /opt/battstat/uninstall.sh --purge     # uninstall + delete DB
```

---

## Changelog

### 1.25.0
- **Acknowledge alerts** for a number of days. It covers the problems the device has at that moment, so new or worse ones, and every power failure, still alert.
- **Maintenance mode** for one device or a whole site, with an end time and an optional note. Work done during maintenance, such as unplugging or self-tests, is not reported afterwards.
- Acknowledged and maintenance devices have their own color on the fleet battery, filters on All Devices, and sections on the Alerts page. They are left out of the warning and critical counts.
- **Appearance page** (Admin): three new login screens (Charge up, Skyline, Front panel), five animated logos and five dashboard animations, each optional. Nothing changes until an administrator picks something.
- Clicking a cell in the fleet battery on the Overview page opens that device's site behind the device panel.
- The login page only shows whether the password box is filled in, never how long the password is. The sign-in box is now a real form, which password managers handle better.
- Migration 30.

### 1.24.3
- One-click releases: a GitHub Actions workflow builds the zip and release notes and publishes them. It only runs when started by hand, only on `main`.

### 1.24.2
- Quick install and upgrade instructions now clone to `~/battstat`, a folder that survives reboots, instead of `/tmp`. Added steps for installing and upgrading from a release zip.
- The installer's closing message shows the upgrade command for the folder you installed from.

### 1.24.1
- A mail relay with no login and no encryption (typically port 25 on an internal network) is now shown as **Internal relay, no encryption** in Alert Settings and the audit log, instead of a warning and a failure. Servers that use a login, or whose certificate has a problem, still show a warning.

### 1.24.0
- **System tasks in the audit log.** Things BattStat does by itself now appear as **System**: service start, stop and version changes, hourly LDAP sync, access changes that come from AD, daily backups, alert and reminder emails, database restores, SSL certificate installs, mail certificate checks, and device details filled in from the UPS (battery date, replacement part, card firmware changes).
- Failures are recorded too, such as an email that could not be sent or a sync that could not sign in.
- LDAP syncs name the service account that read the directory. A sync started with the button still shows the person who pressed it, and is now logged when it fails.
- **Show** filter on the Audit Log page: everything, users only, or system only. Long details wrap instead of being cut off.
- Polls, pings and routine cleanup are not logged: they run constantly and would bury everything else.
- The name "system" can no longer be used for a new local account.

### 1.23.0
- **Every power outage now alerts.** BattStat reads whether each UPS is actually on battery (APC, Eaton, CyberPower, and Tripp Lite cards that support the standard UPS MIB) instead of watching for its last transfer reason to change, which missed a second outage with the same cause. The "Back on Line Power" email arrives as soon as power returns and says how long it lasted. Self-tests don't alert. A UPS on battery shows as Critical on the dashboard, and the device panel and export show its power source.
- Outages that begin and end between two polls are reported as a brief **Power Event** when the UPS records a new reason. Cards that don't report their output state use this method too.
- **LDAP library replaced**: the abandoned `ldapjs` is gone, replaced by the maintained `ldapts`. **Node.js 22 or newer is now required.**
- **"Keep me signed in" length** can be set in Users & Roles -> Active Sessions (1 to 720 hours, default 8) for Active Directory users. Lowering it also shortens current sign-ins.
- **Mail server certificates are checked by default.** On existing installs BattStat tests the connection shortly after the upgrade and switches checking on only if it works; otherwise email keeps working as before and Alert Settings explains why.
- Mail and LDAP connections also trust certificate authorities installed on the server, so a company CA works after `sudo update-ca-certificates`.
- Fix: the device panel's "Transfer count" was really APC's number of bad battery packs. It is now labelled **Bad battery packs**.
- Fix: a `$` in a username could corrupt the LDAP search.
- Migration 29.

### 1.22.0
Full bug and security review.

**Security**
- Disabling a user, changing their role or resetting their password now takes effect immediately; before, existing sign-ins kept their old access until they expired. Active Directory is checked hourly (was daily): accounts disabled in AD or removed from every mapped group are signed out.
- Session tokens are stored only as hashes and are no longer shown to administrators, so a copied database or backup contains no usable logins. Nobody is signed out by the upgrade.
- A site can't be deleted while a role is limited to only that site (the role would have gained access to every site).
- Saved SMTP and LDAP passwords are never sent to a different server or account: changing either requires typing the password again.
- New option to require encryption and verify the mail server's certificate (off by default; many internal relays use self-signed certificates).
- Program files in `/opt/battstat` are owned by root and read-only to the service; the upgrade scripts no longer open or change service-owned files as root.
- Sign-in takes the same time for unknown usernames, writes from other websites are refused, device addresses are validated, roles are listed only to administrators, and `create-admin.js` no longer shows the password as it is typed.
- The installer uses Node.js 24 LTS (20 is end-of-life) and Node.js 20 is the minimum.

**Fixes**
- Saving SNMP settings with the passphrases left blank erased them and silently stopped all polling. Blank now keeps the current passphrase.
- `upgrade.sh` never actually restored the database when an upgrade failed, and could leave the service stopped. It now recovers from any failed step and says clearly what happened.
- Pre-upgrade backups could miss the most recent changes because the database was copied while in use.
- Upgrades dropped custom `BATTSTAT_*` and other settings from the service file, and failed on installs without HTTPS.
- Uploading a backup larger than 1 MB was blocked by nginx (fixed automatically by the upgrade).
- Restoring a database without its `.secret.key` no longer breaks the app; the passwords just need to be entered again.
- The last active local administrator can't be deleted, disabled or demoted.

**Faster**
- Devices are polled 8 at a time, so devices that don't answer no longer delay the rest. In a simulation with 95 devices, 11 of them silent, a full cycle went from 116 s to 22 s.
- Page loads and housekeeping no longer scan the whole poll history. The audit log keeps one year.
- Migrations 27 and 28.

### 1.21.4
- Removed the **Device not polling** alert option. It could never fire, and **Device offline** already covers devices that stop answering. The old database columns are left in place, unused, so no migration is needed.

### 1.21.3
- README screenshots retaken with plain demo names (Demo Site 1, Demo-ups-1, Demo Admin). No application changes.

### 1.21.2
- Fix: **Last seen** showed the last poll attempt, so devices that had been offline for weeks still said "1m ago". It now shows the last time the device actually answered SNMP (hover for the exact time), on All Devices, Alerts and the device panel. The column is sortable, and the Excel export has both Last Seen and Last Poll Attempt.
- Migration 26: `devices.last_seen`, filled in from the existing poll history. History only goes back 30 days, so devices silent for longer show "No record" until they answer again.

### 1.21.1
- README: screenshots of every page (`docs/screenshots/`), made with randomly generated sample data.

### 1.21.0
- **Security: site restrictions are now enforced everywhere.** Users limited to certain sites could still reach other sites' data outside the normal pages: latest and historical poll data through the API, live updates pushed to the browser, manual polling, and (with edit permission) adding, changing, moving or deleting devices. All of these now check the user's sites. Live updates also stop as soon as a session ends.
- **Reminder summaries**: reminder emails are combined into one per person, grouped by site with critical devices first, instead of one email per device. New problems are still emailed individually and immediately. If the mail server is unreachable, the summary is retried every 10 minutes.
- Device details in alert emails are now HTML-escaped.

### 1.20.0
- **Network management card (NMC) details**: model and running firmware are read from the standard SNMP description field, which was already part of every poll (no extra network traffic). New sortable **NMC** column on All Devices; model, firmware, AOS, boot monitor and serial in the device panel; also searchable and in the Excel export. Works for APC cards; other vendors show their raw description in the device panel.
- The existing "Firmware" field is now labelled **UPS firmware**, since it is the UPS's own version and not the card's.
- Fix: the device panel showed the battery install date one day early in US time zones.
- Migration 25: `sys_descr` and `nmc_*` columns on `devices`.

### 1.19.0
- **LDAP -> Test connection** button: checks the server, the Bind DN account and the directory search using the values in the form, so a new bind password can be tested before saving. **Test user** works with just a username (locked, disabled, expired, password last changed) or with a password for a full sign-in test. Each step shows pass/fail in plain language. Tests are rate-limited and audit-logged; the stored bind password is never sent to a changed server or Bind DN.
- **Command-line LDAP repair** for when nobody can sign in: `sudo node /opt/battstat/scripts/ldap-test.js` tests the connection and can save a new bind password (typed hidden, stored encrypted).
- The login page now says when Active Directory sign-in itself is broken instead of blaming the user's password.
- Fix: AD errors for locked, expired, disabled and must-change-password accounts were all recorded as "Invalid credentials". The audit log now shows the real reason.
- Fix: an unreachable LDAP server could leave a login attempt hanging.

### 1.18.0
- **Reminder schedule** (Alert Settings -> Reminders): send reminder emails only on the weekdays you check, at a set time, e.g. Mon and Thu at 11:00. The page shows the next send time. Applies to every repeating alert, including battery age. New problems, power events and recoveries are still emailed immediately. Existing installs keep the current every-N-hours behaviour until changed.
- Alert checks no longer overlap, so a large batch of reminders cannot be sent twice.
- Migration 24: `reminder_mode`, `reminder_days`, `reminder_time`, `reminder_sched_at` in `alert_config`.

### 1.17.0
- The **fleet battery** (one cell per device) is now at the top of the Overview dashboard for all users. Hover a cell for the device and its alerts, click to open it. Users limited to certain sites see only their own devices. It stays on the System page too.

### 1.16.1
- **All Devices**: the title, Export/Add buttons, filters, search and column headings now stay at the top of the screen while the device rows scroll.

### 1.16.0
- **System overview redesigned.** The page opens with a battery made of one cell per device, coloured by battery status: hover for the device and its alerts, click to open it. CPU, load and memory now have live graphs of the last 2 hours (kept in memory, restarts empty), and the version check is a single strip that turns yellow with the update command when a new version is out.
- Server, service and database details are grouped into three short lists; errors appear only when there are some; the database shows used vs. reclaimable space with a shortcut to Compact.
- Fix (1.15.0): the SSL tab could not read the active certificate, so it never showed which certificate was in use. The certificate directory is now readable; private keys stay root-only (0600).
- Fix (1.15.0): the result message after Compact disappeared immediately.

### 1.15.0
- **System -> Database** tab: create, download, upload and delete backups; one-click **Restore** (safety copy first, automatic service restart, type RESTORE to confirm); **Compact** (VACUUM) with optional pruning of old poll history; integrity check. Daily automatic backups (keeps 14). Backups never contain login sessions; uploads are size-capped (1 GB) and fully validated before they can be restored.
- **System -> SSL Certificate** tab: import a certificate + key (PEM, optional key password and chain) or a PFX file, choose it from a drop-down, **Use selected certificate**, then **Reload web server**. Shows the currently served certificate, expiry warnings and whether the live server matches. Automatic rollback if nginx rejects the new certificate.
- Privilege separation: the web app stays unprivileged; a root-owned helper + systemd path unit install the certificate (input re-validated, ids whitelisted, no symlink following). `upgrade.sh`/`install.sh` install it and migrate nginx to `/etc/battstat/ssl/active/` automatically, adopting the existing certificate.
- Mutating System endpoints require an `X-Requested-With` header (CSRF defense in depth) and are audit-logged (`DB_*`, `SSL_*`).
- System page now has tabs (Overview / Database / SSL Certificate).

### 1.14.0
- New **Admin -> System** page (administrators only), refreshed every 10 s:
  - **Host**: hostname, OS, kernel, uptime, CPU model/cores, timezone.
  - **CPU & load**: live CPU %, load average (1/5/15 min) and load per core. **Memory** and **Swap**, plus BattStat's own memory. **Disk usage** for the data volume and `/`.
  - **Database**: file/WAL size, reclaimable space, SQLite version, schema version, row counts (devices, poll results, audit log, alert history, users, sessions), oldest poll record.
  - **Application**: version/commit, Node.js, process, listen address, poll and ping intervals, last poll, devices answering SNMP, live browser connections, which helper tools (ping/git/sqlite3) are installed.
  - **Software version**: compares the installed version/commit with the git remote (GitHub; cached for 1 h, "Check now" refreshes, max once per minute) and shows the update command. It never updates itself.
  - **Update history** and a **Change log** (read from this README) so you can see what changed after an update; **Database backups** list and **Recent errors** since service start.
- `install.sh`/`upgrade.sh` now record the installed commit, source repository and upgrade history in `data/build-info.json` (credentials in a remote URL are stripped). Run an upgrade once to populate version checks.

### 1.13.0
- New **Ping** column (All Devices, between Status and Device): green **OK** if the last ICMP ping got a reply, red **Fail** if not, grey if unknown/stale (>1 h). Hover for age and round-trip time.
- Device side panel: a **Ping** button next to the IP sends 3 echoes on demand and shows replies and average latency (needs the *poll* permission; limited to one ping per device every 5 s; recorded in the audit log).
- Scheduled background ping: **1 echo per device every 5 minutes**, paced 300 ms apart (about 0.3 packets/s for ~95 devices); a failed echo is confirmed with 3 more before the device is marked Fail. Change with `BATTSTAT_PING_INTERVAL_MIN` in the service environment (`0` disables it; the column then only updates from the Ping button).
- Pings never create alerts or emails. Migration 23: `ping_status` table.
- If `ping` isn't permitted for the service, the column shows "—" and the scheduled run stops quietly.

### 1.12.2
- "No SNMP" detection now starts with a low-noise ping check: 3 ICMP echoes, one per second, only for a device that did not answer SNMP. If it replies to ping the device is shown as "No SNMP" (up, SNMP off/blocked). If ICMP is blocked, the TCP probe (443/80/22/23) is used as before.
- Noise control: the verdict for a non-responding device is cached for 10 minutes, so a dead or SNMP-less device is probed at most once per 10 minutes, not on every poll. Healthy devices are never pinged.
- Pings never create alerts or emails; they only change the label/reason of a device that is already failing SNMP polls.
- Dependency check now installs `ping` (iputils) if missing. The service runs without extra privileges and relies on unprivileged ICMP sockets (`net.ipv4.ping_group_range`, enabled by default on Ubuntu); if ping is not permitted, BattStat silently falls back to the TCP probe.

### 1.12.1
- A small, faint "BattStat vX.Y.Z" watermark under the Sign out button shows the running version (read from the server, so it always matches what is deployed). `/api/status` now includes `version`.

### 1.12.0
- SNMP-not-listening detection: when a device doesn't answer SNMP, BattStat now probes TCP 443/80/22/23. If the device answers (or actively refuses) it is marked **"No SNMP"** (device is up, SNMP disabled/blocked) instead of plain Offline; if nothing answers it stays Offline (device down/unreachable). The reason is shown in the device list, alerts list and offline emails.
- Still counts as an offline condition for alerting (the status is unchanged); only the label and reason are more specific.

### 1.11.0
- Battery lifecycle is now configurable (Alerting page): **battery life in years** (default 4) and **warning window in days** (default **60**, previously a fixed 180). Used by the dashboard Warning status, the "Replace by" column, the battery-life bar, status emails (UPS-reported replace date window, previously 90 days) and the battery-age alert.
- Migration 22: `alert_config.battery_warn_days`. New read-only endpoint `GET /api/settings/battery` for the dashboard.

### 1.10.3
- Administrators can now opt out of email alerts: untick "Alerts" on their row in Alert Recipients (default remains all alerts for all sites). Migration 21: `alert_subscribers.muted`.

### 1.10.2
- LDAP users' email address, display name and role are now pulled directly from Active Directory (service-account lookup, no user login needed). Runs automatically 15s after startup, daily, when opening the Alerting page if any LDAP user has no email, when adding an LDAP user, and via the new "Sync emails from LDAP" button.
- Administrators are recognised from their AD group mapping even before their next login. An email typed in the Alert Recipients table still overrides the directory value.

### 1.10.1
- Alert recipients: site dropdowns now stay expanded while you tick sites (previously they collapsed after every click). They stay open until you collapse them or reload the page.

### 1.10.0
- **Per-user, per-site email alerts.** Alerting page -> "Alert Recipients by User & Site": tick which users get alerts and for which sites (or all sites). Works for local and LDAP users.
- **Administrators** (any role with *manage users*) always receive all alerts for all sites, if they have an email address.
- LDAP users are recorded on login (email taken from the AD `mail` attribute) and appear in the list; existing LDAP users are seeded from past sessions/audit log. If a user has no email in AD, type one in the Email column. Use "Add LDAP username" for people who haven't logged in yet.
- The old Recipients box is now "Additional recipients (all sites)" (e.g. a shared mailbox) and keeps working.
- "Send test email" goes to the additional recipients plus all administrators.
- Fix: audit log and login rate-limiting showed 127.0.0.1 for every client behind nginx. The app now trusts `X-Forwarded-For` from the local proxy only (`trust proxy: loopback`), so real client IPs are logged; direct connections cannot spoof it.
- Migration 20: `ldap_users`, `alert_subscribers`, `alert_subscriber_sites`.

### 1.9.3
- All Devices table: new sortable "Installed on" column before "Replace by" (battery installed date, auto-filled via SNMP where supported).

### 1.9.2
- APC: the battery installed date reported by the UPS (SNMP) now always overwrites the stored date, including dates entered manually. Edit the date on the UPS itself (or via SNMP) to change it.
- Tripp Lite: unchanged -- the date is only filled when blank (manual dates are kept) until a reliable OID is confirmed.
- Other vendors: no SNMP date; manual entry only.

### 1.9.1
- Security: stored credentials are now encrypted at rest (AES-256-GCM): SNMP auth/priv keys and community, LDAP bind password, SMTP password. Migration 19 encrypts existing values automatically; legacy plaintext is still readable until migrated.
- The encryption key is generated on first run at `data/.secret.key` (mode 0600, service user only). Alternatively set `BATTSTAT_SECRET_KEY` (64 hex chars) in the service environment. **Back up the key with the database** -- without it, saved credentials must be re-entered. `upgrade.sh`/`install.sh` now include the key in backups and fix its permissions.
- Local user passwords were already stored as salted PBKDF2-SHA256 hashes (310k iterations); the installer/upgrader never put passwords on the command line (admin creation is interactive).
- Tip: avoid typing passwords into `curl`/`snmpget` commands on the server -- they land in shell history. Use `read -s` or `HISTCONTROL=ignorespace` with a leading space.

### 1.9.0
- Battery installed date is now auto-updated over SNMP for APC (`upsBasicBatteryLastReplaceDate`, 1.3.6.1.4.1.318.1.1.1.2.1.3.0, `mm/dd/yy` or `mm/dd/yyyy`) as well as Tripp Lite NMC5.
- When a battery is replaced and the UPS date is updated, BattStat picks up the new date on the next poll (also resets the battery-age alert timing).
- Dates entered manually in BattStat are never overwritten. Clear the field in the device editor to hand control back to SNMP.
- Placeholder/invalid/future dates reported by the UPS (e.g. `00/00/00`) are ignored.
- Migration 18: `devices.battery_installed_source` (`snmp` / `manual`). Existing dates are marked manual.

### 1.8.8
- Added a system dependency check to `install.sh` and `upgrade.sh`, run on every install/upgrade. It installs anything missing (git, curl, rsync, openssl, sqlite3 CLI) and verifies Node.js 20+ and npm before continuing.

### 1.8.7
- Fix: upgrade failed with `NODE_MODULE_VERSION` mismatch after an OS/Node upgrade. `upgrade.sh`/`install.sh` now detect a Node ABI change, rebuild `node_modules` from scratch, and run `npm update` so security fixes within semver ranges are applied.
- Security: `better-sqlite3` ^12.11.1 (supports Node 20-26, prebuilt/compilable on current Node). Requires the 1.8.6 `nodemailer` fix as well.

### 1.8.6
- Security: upgraded `nodemailer` to ^10.6.7, fixing 12 advisories (SMTP credential disclosure via DNS cache, addressparser DoS/recipient-parsing flaws, DKIM and SMTP reply-parsing DoS). `npm audit --omit=dev` reports 0 vulnerabilities.
- Run `npm install --omit=dev` (upgrade.sh does this) after pulling.

### 1.8.5
- Fix: Excel export button did nothing. The SheetJS library was loaded from a CDN, which the app's Content-Security-Policy (`script-src 'self'`) blocks. Replaced with a small built-in dependency-free `.xlsx` writer (`public/xlsx-lite.js`) served from the app itself: no external requests, no third-party code (the old SheetJS 0.18.5 also carried known CVEs). Exports keep the same columns, add a bold frozen header row, and auto-fit column widths.

### 1.8.4
- Fix: battery age alert emails repeated every poll cycle. The weekly throttle shared a timestamp with status alerts, which was cleared each cycle for healthy devices. Battery age now has its own `age_alerted_at` timestamp (migration 17), so it fires once and then at most weekly.

### 1.8.3
- Fix: offline device emails showed "undefined%" for all metrics — metrics row now skips entirely when device is unreachable

### 1.8.2
- Fix: email metric pills now render horizontally using table layout for Outlook/Exchange compatibility

### 1.8.1
- Fix: alerter was calling `db.prepare()` directly instead of through the db module, causing `db.prepare is not a function` error on every poll cycle. This silently broke all reminder emails, high load/temp/stale alerts, self-test tracking, and not-charging detection since they were introduced. All state updates now go through proper db methods.

### 1.8.0
- Per-device alert history in the device drawer — shows last 10 alert events with emoji, description, and timestamp. Loads asynchronously so the drawer opens instantly. Keeps up to 50 events per device. Useful for spotting recurring failure patterns before they become critical.

### 1.7.4
- LDAP login normalization — all three formats now accepted: `username`, `DOMAIN\username`, `username@domain.tld`

### 1.7.3
- Bell notification button moved to sidebar footer — visible on all pages, dropdown opens upward

### 1.7.2
- Alerts page redesigned — compact 3-row cards showing device name, status, site, floor, IP, and timestamp on row 1; model, part number badge, and live metric pills (charge, runtime, temp, load) on row 2; specific alert reasons on row 3
- Alert reasons now include self-test failure and more specific wording
- Click any alert card to open the device detail drawer

### 1.7.1
- Email layout tightened — less padding, compact device table with uppercase labels, live metrics shown as pill cards
- Alert Detail section now has colored left-border accent and bold 14px text
- Richer email subjects — format: `BattStat Critical: device-name [Site] Floor N — specific reason` for easy ticket board routing
- Resolved emails — fires ✅ green email when a device returns to healthy status after being in alert
- Recovery email when UPS returns to line power after a power event
- `buildResolvedEmail` function for consistent resolved formatting

### 1.7.0
- Extended email alerting with 7 new alert types:
  - 🧪 Self-test failed — fires when UPS self-test returns a failure result
  - 📉 Battery not charging — fires when capacity drops 5%+ between polls for over an hour
  - 🗓️ Battery age exceeded — weekly reminder when battery age exceeds configurable threshold (default 4 years)
  - ✅ Recovery — fires when UPS returns to line power after a power event
  - 📊 High output load — fires when output load exceeds configurable threshold (default 80%)
  - 🌡️ High temperature — fires when battery temperature exceeds configurable threshold (default 35°C)
  - 🕐 Device not polling — fires when a device hasn't been polled in configurable hours (default 2h)
- Alert Settings page redesigned with grouped conditions and inline thresholds

### 1.6.0
- Excel export button on All Devices page — exports current filtered/sorted view to .xlsx including all poll data, auto-fitted column widths, named with today's date
- Bell notification moved into Overview page header alongside Refresh button (no longer floating over content)
- Site sub-nav badges — each site in the sidebar shows a live alert count (red for critical/offline, yellow for warnings)
- Multi-select device status filters with clear button
- Sort by Runtime and IP address
- Device drawer: clickable IP link opens device web interface in new tab
- Default dark mode

### 1.5.0
- Bell notification icon (top right) with unread badge and dropdown showing last 10 alerts — all in-browser, no OS permissions
- Real-time toast notifications on device status changes via WebSocket — color-coded by severity, click to dismiss
- Alerts page in sidebar with badge count showing total critical + warning + offline devices
- Site sub-nav under Sites showing each site as a clickable item with color-coded status dot, navigates directly to filtered device view
- False offline alert fix: requires 2 consecutive failed polls before firing, prevents false alerts from transient network blips
- Power event / on-battery alerts: fires immediately when UPS transfers to battery due to real power events (brownout, outage, spike), excludes self-test transfers
- Improved email HTML: card layout, color-coded headers, emoji icons per alert reason, replacement part number highlighted, power event emails show load %
- Default to dark mode

### 1.4.0
- Email alerting via SMTP — alerts on critical/warning/offline status changes with configurable reminders
- Alerting page in Admin section (Administrator only)
- SNMPv3 auth/priv protocol auto-detection — cycles through SHA/AES combinations per device, saves working combo
- Multi-select device filters — click multiple status buttons to combine filters, clear button appears with 2+ active
- Sort by Runtime and IP address in device table
- Device drawer: clickable IP link opens device web interface in new tab
- Tripp Lite runtime fix: NMC5 returns minutes directly, was incorrectly dividing by 60

### 1.3.0
- Extended device drawer: input frequency, output current, self-test result/date, last transfer reason, transfer count
- Per-role site access — replaces per-user site access, works for LDAP users via group→role mapping
- UI permission enforcement: edit/delete/poll buttons hidden when user lacks the required permission
- Dark mode toggle with localStorage persistence
- SNMPv1/v2c support with community string configuration
- Auto-detect SNMP version per device (v3 → v2c → v1, auth errors only, not timeouts)
- nginx HTTPS reverse proxy setup automated in installer
- Backup pruning: keeps 5 most recent
- Backup version label shows git commit subject line
- Overview: Sites moved above Attention Required

### 1.2.0
- Battery part number auto-fill from SNMP model string
- Battery installed date auto-fill from Tripp Lite NMC5 SNMP
- Tripp Lite temperature fix: tenths-of-Fahrenheit to Celsius
- LDAP crash fix: unhandled TLS error on self-signed AD certs
- LDAP bind password preservation on settings save

### 1.1.0
- Multi-site management with per-site grouping
- Role-based permissions with custom roles
- LDAP / Active Directory authentication
- Audit log (user actions and system tasks) and active session management
- SNMPv3 context support for Tripp Lite NMC5

### 1.0.0
- Initial release: SNMPv3 polling, APC/Eaton/CyberPower support, SQLite, WebSocket live updates, local users, systemd service
