#!/usr/bin/env bash
# Cron wrapper for the catalog producer, with Discord alerts.
#
#   cron-run.sh run         fetch tags from origin, build overlay + catalogs (npm run build:catalogs),
#                           alert on failure. A build whose overlay version is LOWER than the live
#                           release's is refused before `current` flips (exit code 3 of the build)
#                           and alerts separately; the last good release stays live.
#   cron-run.sh check-age   alert when the live catalog release is older than STALE_HOURS
#   cron-run.sh test-alert  send a test message and print the delivery path (bot|webhook|none);
#                           exit 1 when nothing was delivered or the configured bot route was not used
#
# Example crontab (as the user that owns the checkout):
#   17 */12 * * * /path/to/overlay/scripts/producer/cron-run.sh run
#   47 *    * * * /path/to/overlay/scripts/producer/cron-run.sh check-age
#
# Environment (all optional unless noted):
#   CATALOG_OUT_DIR              output root, default $HOME/tracker-data. TARKOV_DATA_DIR = <it>/current
#   PRODUCER_KEEP_RELEASES       releases to keep (producer prunes inside <out>/releases only), default 4
#   PRODUCER_TOOLS_DIR           tracker checkouts, default ~/.cache/stammtisch-overlay-producer
#   PRODUCER_TOOLS_KEEP          set (e.g. 2) to also prune superseded tracker checkouts after a
#                                successful run; unset = never delete checkouts (default)
#   TRACKER_REPO                 git URL of the tracker fork, passed through to the producer
#   PRODUCER_APP_URL             public https origin of the instance, handed to the precompute run as
#                                APP_URL so its User-Agent towards json.tarkov.dev names us, e.g.
#                                https://trackerdev.tarkov-stammtisch.de. Default
#                                https://tarkov-stammtisch.de. Never the upstream tarkovtracker.org.
#   PRODUCER_LOG                 log file, default $HOME/producer.log (rotated by rename at 5 MB)
#   PRODUCER_STATE_DIR           alert throttle state, default = directory of the log
#   STALE_HOURS                  default 30 (two missed 12 h runs)
#   ALERT_REPEAT_HOURS           minimum gap between repeated stale alerts, default 6
#   DISCORD_SYSTEM_LOG_WEBHOOK   alert target. Never logged or echoed. If unset, ENV_FILE is
#                                scanned for exactly that one variable (the file is not sourced).
#   PRODUCER_ALERT_CHANNEL_ID    optional Discord channel id (17-20 digits). When set, alerts are posted
#                                there as an embed through the bot's local HTTP API
#                                (POST /api/discord/send-embed, header x-api-key); no mentions are
#                                sent. If the bot call fails, the webhook is used as a fallback.
#                                Invalid values are logged and ignored.
#   PRODUCER_BOT_API_URL         bot API base, default http://127.0.0.1:3003. Only http://127.0.0.1 or
#                                http://localhost (optional port) is accepted, so the key stays local.
#   BOT_API_KEY                  key for the bot API. Read exactly like the webhook (environment, else
#                                that single variable from ENV_FILE). Never logged or put in argv.
#   PRODUCER_BOT_TIMEOUT         seconds for the bot call, default 20
#   ENV_FILE                     e.g. the main site's .env
#   PRODUCER_ALLOW_VERSION_REGRESSION  set to 1 for one deliberate downgrade (passed to the build)
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
OUT_DIR="${CATALOG_OUT_DIR:-$HOME/tracker-data}"
KEEP_RELEASES="${PRODUCER_KEEP_RELEASES:-4}"
LOG="${PRODUCER_LOG:-$HOME/producer.log}"
STATE_DIR="${PRODUCER_STATE_DIR:-$(dirname "$LOG")}"
STALE_HOURS="${STALE_HOURS:-30}"
ALERT_REPEAT_HOURS="${ALERT_REPEAT_HOURS:-6}"
MAX_LOG_BYTES=5242880
BOT_TIMEOUT="${PRODUCER_BOT_TIMEOUT:-20}"

log() { printf '%s %s\n' "$(date -Is 2>/dev/null || date)" "$*" >>"$LOG"; }

require_positive_int() {
  case "$2" in '' | *[!0-9]* | 0) echo "cron-run: $1 must be a positive integer" >&2; exit 2 ;; esac
}
require_positive_int PRODUCER_KEEP_RELEASES "$KEEP_RELEASES"
require_positive_int STALE_HOURS "$STALE_HOURS"
require_positive_int ALERT_REPEAT_HOURS "$ALERT_REPEAT_HOURS"
require_positive_int PRODUCER_BOT_TIMEOUT "$BOT_TIMEOUT"
if [ -z "$OUT_DIR" ] || [ "$OUT_DIR" = "/" ]; then
  echo "cron-run: refusing empty or root CATALOG_OUT_DIR" >&2
  exit 2
fi
mkdir -p "$(dirname "$LOG")" "$STATE_DIR"

# Reads one variable from the environment, or extracts exactly that variable from ENV_FILE (the
# file is never sourced). Sets the variable named by $1 in this shell; returns 1 when not found.
load_env_var() {
  local name="$1" line
  [ -n "${!name:-}" ] && return 0
  [ -n "${ENV_FILE:-}" ] && [ -r "$ENV_FILE" ] || return 1
  line="$(grep -E "^(export[[:space:]]+)?${name}=" "$ENV_FILE" | tail -n 1)"
  line="${line#export }"
  line="${line#"${name}"=}"
  line="${line%\"}"; line="${line#\"}"; line="${line%\'}"; line="${line#\'}"
  [ -n "$line" ] || return 1
  printf -v "$name" '%s' "$line"
}

# Optional bot route: PRODUCER_ALERT_CHANNEL_ID (digits, 17-20) selects a Discord channel that the
# bot posts into via its local HTTP API. Returns 0 only for a usable configuration.
BOT_API_DEFAULT_URL="http://127.0.0.1:3003"
bot_route_configured() {
  [ -n "${PRODUCER_ALERT_CHANNEL_ID:-}" ] || return 1
  case "$PRODUCER_ALERT_CHANNEL_ID" in
    *[!0-9]*) log "PRODUCER_ALERT_CHANNEL_ID ignored: digits only expected"; return 1 ;;
  esac
  local n=${#PRODUCER_ALERT_CHANNEL_ID}
  if [ "$n" -lt 17 ] || [ "$n" -gt 20 ]; then
    log "PRODUCER_ALERT_CHANNEL_ID ignored: expected 17 to 20 digits"
    return 1
  fi
  return 0
}

# Resolves the bot base URL; only plain-http loopback origins are accepted so the API key can
# never be sent to another host.
bot_base_url() {
  local url="${PRODUCER_BOT_API_URL:-$BOT_API_DEFAULT_URL}"
  url="${url%/}"
  if printf '%s' "$url" | grep -Eq '^http://(127\.0\.0\.1|localhost)(:[0-9]{1,5})?$'; then
    printf '%s' "$url"
    return 0
  fi
  log "PRODUCER_BOT_API_URL refused: only http://127.0.0.1[:port] or http://localhost[:port] are allowed"
  return 1
}

# Posts $1 (already JSON-escaped text) as an embed through the bot. The key and URL go to curl via
# its config on stdin, so they never reach the process list; curl's output is only inspected for
# the status and the success flag, never logged. Returns 0 only on HTTP 2xx with success:true.
post_via_bot() {
  local base json out code body
  base="$(bot_base_url)" || return 1
  if ! load_env_var BOT_API_KEY; then
    log "bot alert skipped: BOT_API_KEY not available"
    return 1
  fi
  case "$BOT_API_KEY" in
    '' | *[!A-Za-z0-9._~+/=-]*) log "bot alert skipped: BOT_API_KEY has unsupported characters"; return 1 ;;
  esac
  json="{\"channelId\":\"${PRODUCER_ALERT_CHANNEL_ID}\",\"embed\":{\"description\":\"$1\"}}"
  out="$(printf 'url = "%s/api/discord/send-embed"\nheader = "x-api-key: %s"\n' "$base" "$BOT_API_KEY" |
    curl -s -m "$BOT_TIMEOUT" --noproxy '*' -K - -H 'Content-Type: application/json' --data-binary "$json" \
      -w '\n%{http_code}' 2>/dev/null)"
  code="${out##*$'\n'}"
  body="${out%$'\n'*}"
  case "$code" in
    2??)
      if printf '%s' "$body" | grep -Eq '"success"[[:space:]]*:[[:space:]]*true'; then return 0; fi
      log "bot alert reported failure (HTTP $code), falling back to webhook"
      return 1
      ;;
    *) log "bot alert failed (HTTP ${code:-none}), falling back to webhook"; return 1 ;;
  esac
}

# Posts a plain message: through the bot when PRODUCER_ALERT_CHANNEL_ID is set, otherwise (or when
# the bot fails) through the webhook. ALERT_PATH records what delivered it: bot, webhook or none.
# The webhook URL goes to curl through its config on stdin, so it never appears in the process
# list, and curl's own output is discarded so it can never reach the log.
ALERT_PATH="none"
post_alert() {
  local text json code
  ALERT_PATH="none"
  text="$(printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | cut -c1-1500)"
  if bot_route_configured && post_via_bot "$text"; then
    ALERT_PATH="bot"
    return 0
  fi
  if ! load_env_var DISCORD_SYSTEM_LOG_WEBHOOK; then
    log "alert not sent (no webhook configured): $1"
    return 1
  fi
  json="{\"content\":\"${text}\"}"
  code="$(printf 'url = "%s"\n' "$DISCORD_SYSTEM_LOG_WEBHOOK" |
    curl -s -m 20 -K - -H 'Content-Type: application/json' --data-binary "$json" \
      -o /dev/null -w '%{http_code}' 2>/dev/null)"
  case "$code" in
    2??) ALERT_PATH="webhook"; return 0 ;;
    *) log "alert delivery failed (HTTP ${code:-none})"; return 1 ;;
  esac
}

rotate_log() {
  local size
  size="$(wc -c <"$LOG" 2>/dev/null | tr -d ' ')"
  # Rename only; the previous rotation is overwritten by mv, nothing is deleted.
  if [ "${size:-0}" -gt "$MAX_LOG_BYTES" ]; then mv -f "$LOG" "$LOG.1"; fi
}

# The overlay version is derived from the release tags, so stale tags produce a wrong (lower)
# version. Fetch them from our own origin first. Never fatal: a failed fetch is logged and
# alerted, and the version guard still protects the live release.
fetch_tags() {
  local output
  if output="$(git -C "$REPO_DIR" fetch --tags origin 2>&1)"; then
    log "tags fetched from origin"
    return 0
  fi
  log "tag fetch FAILED: $(printf '%s' "$output" | tail -n 3 | tr '\n' ' ')"
  post_alert "$(hostname -s 2>/dev/null) catalog producer could not fetch release tags from origin; building with the local tags, the version guard stays active. See $LOG"
  return 0
}

cmd_run() {
  rotate_log
  local start
  start="$(date -Is 2>/dev/null || date)"
  cd "$REPO_DIR" || { post_alert "catalog producer FAILED ($start): cannot enter $REPO_DIR"; exit 1; }
  fetch_tags
  log "run start (keep=$KEEP_RELEASES)"
  npm run build:catalogs -- --out "$OUT_DIR" --keep "$KEEP_RELEASES" >>"$LOG" 2>&1
  local status=$?
  if [ "$status" -eq 3 ]; then
    # Exit code 3 = version regression refused by the pre-flip guard in build-catalogs.ts.
    log "run REFUSED: overlay version regressed, previous release stays live"
    post_alert "$(hostname -s 2>/dev/null) catalog build REFUSED ($start): the overlay version went DOWN compared to the live release (release tags missing or wrong?). Nothing was published, the last good release stays live. See $LOG"
    exit 1
  fi
  if [ "$status" -ne 0 ]; then
    log "run FAILED"
    post_alert "$(hostname -s 2>/dev/null) catalog producer FAILED ($start). The last good release stays live. See $LOG"
    exit 1
  fi
  log "run ok"
  if [ -n "${PRODUCER_TOOLS_KEEP:-}" ]; then
    require_positive_int PRODUCER_TOOLS_KEEP "$PRODUCER_TOOLS_KEEP"
    local tools="${PRODUCER_TOOLS_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/stammtisch-overlay-producer}"
    if ! npx tsx scripts/producer/prune-tools.ts --tools-dir "$tools" --keep "$PRODUCER_TOOLS_KEEP" >>"$LOG" 2>&1; then
      log "tools pruning failed (non-fatal)"
    fi
  fi
}

# Epoch seconds of createdAt from the live manifest, empty when missing or malformed.
manifest_epoch() {
  local file="$OUT_DIR/current/producer-manifest.json"
  [ -r "$file" ] || return 1
  node -e '
    const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const t = Date.parse(m.createdAt);
    if (!Number.isFinite(t)) process.exit(1);
    console.log(Math.floor(t / 1000));
  ' "$file" 2>/dev/null
}

cmd_check_age() {
  local epoch now age_h reason
  now="$(date +%s)"
  if epoch="$(manifest_epoch)" && [ -n "$epoch" ]; then
    age_h=$(( (now - epoch) / 3600 ))
    if [ "$age_h" -le "$STALE_HOURS" ]; then
      return 0
    fi
    reason="the live catalog release is ${age_h} h old (limit ${STALE_HOURS} h)"
  else
    reason="no readable producer-manifest.json under $OUT_DIR/current"
  fi
  local marker="$STATE_DIR/.catalog-stale-alert"
  # Repeat at most every ALERT_REPEAT_HOURS while the problem persists.
  if [ -e "$marker" ] && [ -z "$(find "$marker" -mmin +$(( ALERT_REPEAT_HOURS * 60 )) 2>/dev/null)" ]; then
    return 0
  fi
  log "stale: $reason"
  if post_alert "$(hostname -s 2>/dev/null) catalog data is stale: $reason"; then
    : >"$marker"
  fi
  return 1
}

# Sends a test message through the normal alert path and reports which route delivered it. Fails
# when nothing was delivered, or when the bot route was configured but the webhook had to be used.
cmd_test_alert() {
  post_alert "Testmeldung: Producer-Meldungen von $(hostname -s 2>/dev/null) laufen jetzt in diesem Kanal." || true
  echo "alert path: $ALERT_PATH"
  [ "$ALERT_PATH" != "none" ] || return 1
  if bot_route_configured && [ "$ALERT_PATH" != "bot" ]; then
    return 1
  fi
  return 0
}

case "${1:-run}" in
  run) cmd_run ;;
  check-age) cmd_check_age ;;
  test-alert) cmd_test_alert ;;
  *) echo "usage: cron-run.sh run|check-age|test-alert" >&2; exit 2 ;;
esac
