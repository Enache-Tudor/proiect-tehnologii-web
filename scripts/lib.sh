# Shared helpers for the demo scripts (source this file; needs curl, jq, openssl).
API=${API:-http://localhost:3000/api/v1}
SIM=${SIM:-http://localhost:4001}
SECRET=${SUPPLIER_WEBHOOK_SECRET:-dev-webhook-secret}
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
FAILED=0

# expect LABEL ACTUAL EXPECTED
expect() {
  if [ "$2" = "$3" ]; then printf '  \033[32mOK\033[0m   %s = %s\n' "$1" "$2"
  else printf '  \033[31mFAIL\033[0m %s: expected "%s", got "%s"\n' "$1" "$3" "$2"; FAILED=$((FAILED + 1)); fi
}
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }

# http JAR METHOD PATH [JSON]  -> sets CODE and BODY (extra curl args via $CURL_EXTRA)
http() {
  local jar=$1 method=$2 path=$3 data=${4:-}
  local args=(-s -o "$WORK/body" -w '%{http_code}' -X "$method" -b "$WORK/$jar" -c "$WORK/$jar" "$API$path")
  [ -n "$data" ] && args+=(-H 'Content-Type: application/json' -d "$data")
  [ -n "${KEY:-}" ] && args+=(-H "Idempotency-Key: $KEY")
  CODE=$(curl "${args[@]}"); BODY=$(cat "$WORK/body")
}
login() { # JAR EMAIL PASSWORD
  http "$1" POST /auth/login "{\"email\":\"$2\",\"password\":\"$3\"}"
  [ "$CODE" = 200 ] || { echo "login failed for $2 (HTTP $CODE): $BODY" >&2; exit 2; }
}
stock_of() { curl -s "$API/products/$1" | jq -r .stock; }
# first in-stock ACTIVE product id
in_stock_product() { curl -s "$API/products?inStock=true&pageSize=1&sort=price_asc" | jq -r '.items[0].id'; }
# find_order STATUS -> sets ORDER_ID and OWNER_JAR (logs in seed customers until one owns such an order)
find_order() {
  ORDER_ID=""
  for n in $(seq 1 30); do
    login "c$n" "customer$n@example.com" 'Customer123!'
    http "c$n" GET "/orders?status=$1&pageSize=1"
    ORDER_ID=$(echo "$BODY" | jq -r '.items[0].id // empty')
    if [ -n "$ORDER_ID" ]; then OWNER_JAR="c$n"; return 0; fi
  done
  echo "no seeded order in status $1 (re-seed with: npm run seed)" >&2; exit 2
}
check_up() {
  curl -sf "$API/health" >/dev/null || { echo "API not reachable at $API" >&2; exit 2; }
}
finish() {
  echo
  if [ "$FAILED" -eq 0 ]; then printf '\033[32mAll checks passed.\033[0m\n'; else printf '\033[31m%s check(s) failed.\033[0m\n' "$FAILED"; exit 1; fi
}
