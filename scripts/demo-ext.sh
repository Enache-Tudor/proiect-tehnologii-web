#!/usr/bin/env bash
# EXT scenarios against the RUNNING stack (API + dispatcher + supplier simulator), freshly seeded DB.
#   terminal 1:  npm run seed && npm run dev          (API :3000 + simulator :4001)
#   terminal 2:  bash scripts/demo-ext.sh
# Each scenario resets the simulator, injects faults, places a real order and checks the outcome.
set -uo pipefail
source "$(dirname "$0")/lib.sh"
check_up
curl -sf "$SIM/__state" >/dev/null || { echo "simulator not reachable at $SIM" >&2; exit 2; }

sim() { curl -s -X POST -H 'Content-Type: application/json' -d "${2:-{\}}" "$SIM$1" >/dev/null; }
sim_state() { curl -s "$SIM/__state"; }

login c1 customer1@example.com 'Customer123!'
login admin admin@example.com 'Admin123!'
PRODUCT=$(in_stock_product)

# place_order -> ORDER_ID (one fresh product line, qty 2)
place_order() {
  http c1 DELETE /cart
  http c1 PUT "/cart/items/$PRODUCT" '{"qty":2}'
  KEY="demo-ext-$(date +%s%N)" http c1 POST /orders
  [ "$CODE" = 201 ] || { echo "checkout failed: $CODE $BODY" >&2; exit 2; }
  ORDER_ID=$(echo "$BODY" | jq -r .id)
}
order_status() { http c1 GET "/orders/$ORDER_ID"; echo "$BODY" | jq -r .status; }
# wait_for STATUS... (any of them), up to 40s
wait_for() {
  for _ in $(seq 1 80); do
    s=$(order_status); for want in "$@"; do [ "$s" = "$want" ] && return 0; done
    sleep 0.5
  done
  echo "  (timed out waiting for $* — last status: $s)"; return 1
}
op_field() { http admin GET "/admin/integrations/operations?orderId=$ORDER_ID"; echo "$BODY" | jq -r ".items[0].$1"; }
history_path() { http c1 GET "/orders/$ORDER_ID"; echo "$BODY" | jq -r '[.history[].toStatus] | join(">")'; }
sim_requests() { sim_state | jq -r '[.requests[].fault] | join(",")'; }
sim_orders() { sim_state | jq '.orders | length'; }

say "E-01  supplier answers 500, then 429 (Retry-After), then OK"
sim /__reset; sim /__faults '{"script":["500","429","ok"],"retryAfterSec":1}'
BEFORE=$(stock_of "$PRODUCT"); place_order
wait_for DELIVERED
expect "final order status" "$(order_status)" DELIVERED
expect "outbox operation" "$(op_field status) after $(op_field attempts) attempts" "SUCCEEDED after 3 attempts"
expect "requests the supplier saw" "$(sim_requests)" "500,429,ok"
expect "orders the supplier recorded" "$(sim_orders)" 1
expect "history path" "$(history_path)" "CREATED>AWAITING_SUPPLIER>CONFIRMED>SHIPPED>DELIVERED"
expect "stock stays consumed" "$(stock_of "$PRODUCT")" "$((BEFORE - 2))"

say "E-02  supplier keeps failing: retries are bounded (4 attempts), then the order FAILS and stock returns"
sim /__reset; sim /__faults '{"script":["500","500","500","500","500","500"]}'
BEFORE=$(stock_of "$PRODUCT"); place_order
wait_for FAILED
expect "final order status" "$(order_status)" FAILED
expect "outbox operation" "$(op_field status) after $(op_field attempts) attempts" "FAILED after 4 attempts"
expect "requests the supplier saw (exactly 4)" "$(sim_requests)" "500,500,500,500"
expect "stock back to what it was" "$(stock_of "$PRODUCT")" "$BEFORE"

say "E-04  supplier rejects with 400: not retryable, fails on the first attempt"
sim /__reset; sim /__faults '{"script":["400"]}'
BEFORE=$(stock_of "$PRODUCT"); place_order
wait_for FAILED
expect "outbox operation" "$(op_field status) after $(op_field attempts) attempt(s)" "FAILED after 1 attempt(s)"
expect "requests the supplier saw" "$(sim_requests)" "400"
expect "stock back" "$(stock_of "$PRODUCT")" "$BEFORE"

say "E-03  request reaches the supplier but the answer is lost (timeout): retry creates NO duplicate"
sim /__reset; sim /__faults '{"script":["timeout","ok"],"hangMs":3500}'
place_order
wait_for DELIVERED
expect "outbox operation" "$(op_field status) after $(op_field attempts) attempts" "SUCCEEDED after 2 attempts"
sleep 2 # let the hanging first request finish on the simulator side
expect "requests the supplier saw" "$(sim_requests)" "timeout,ok"
expect "orders the supplier recorded (one, same key)" "$(sim_orders)" 1

say "E-05  supplier sends every callback 3 times"
sim /__reset; sim /__faults '{"duplicateCallbacks":true}'
place_order
wait_for DELIVERED
expect "history path (each state once)" "$(history_path)" "CREATED>AWAITING_SUPPLIER>CONFIRMED>SHIPPED>DELIVERED"
http admin GET "/admin/orders/$ORDER_ID"
expect "inbound events stored (3 distinct eventIds)" "$(echo "$BODY" | jq '.inboundEvents | length')" 3

say "E-13  supplier accepts, then rejects the order"
sim /__reset; sim /__faults '{"rejectNext":true}'
BEFORE=$(stock_of "$PRODUCT"); place_order
wait_for FAILED
expect "history path" "$(history_path)" "CREATED>AWAITING_SUPPLIER>FAILED"
expect "stock back" "$(stock_of "$PRODUCT")" "$BEFORE"

say "E-06 / E-07 / E-08  hand-made callbacks (supplier stays silent: autoProgress=false)"
sim /__reset; sim /__faults '{"autoProgress":false}'
place_order
wait_for AWAITING_SUPPLIER
SUP=$(op_field externalRef)
callback() { # EVENT_ID TYPE [SIGNATURE_OVERRIDE]
  local body sig
  body=$(jq -cn --arg e "$1" --arg t "$2" --arg o "$ORDER_ID" --arg s "$SUP" '{eventId:$e,type:$t,orderRef:$o,supplierOrderId:$s,occurredAt:"2026-12-01T10:00:00Z"}')
  sig=${3:-$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$SECRET" -hex | awk '{print $NF}')}
  CODE=$(curl -s -o "$WORK/cb" -w '%{http_code}' -X POST -H 'Content-Type: application/json' -H "X-Signature: $sig" -d "$body" "$API/integrations/supplier/callbacks")
  BODY=$(cat "$WORK/cb")
}
EV="evt-demo-$(date +%s)"
callback "$EV" CONFIRMED deadbeef
expect "E-08 wrong signature -> HTTP" "$CODE" 401
expect "E-08 error code" "$(echo "$BODY" | jq -r .error.code)" INVALID_SIGNATURE
expect "E-08 nothing applied" "$(order_status)" AWAITING_SUPPLIER
callback "$EV" CONFIRMED
expect "valid callback -> outcome" "$(echo "$BODY" | jq -r '.outcome + " duplicate=" + (.duplicate|tostring)')" "APPLIED duplicate=false"
callback "$EV" CONFIRMED
expect "E-06 same eventId again" "$(echo "$BODY" | jq -r '.outcome + " duplicate=" + (.duplicate|tostring)')" "APPLIED duplicate=true"
callback "$EV-2" CONFIRMED
expect "E-07 new eventId, state already applied" "$(echo "$BODY" | jq -r .outcome)" ALREADY_APPLIED
expect "history path (CONFIRMED once)" "$(history_path)" "CREATED>AWAITING_SUPPLIER>CONFIRMED"

sim /__reset
finish
