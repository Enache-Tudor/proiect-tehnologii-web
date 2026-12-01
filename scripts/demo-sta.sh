#!/usr/bin/env bash
# STA scenarios against a RUNNING API with a freshly seeded database.
#   terminal 1:  npm run seed && DISPATCHER_ENABLED=false npm run dev -w apps/api
#   terminal 2:  bash scripts/demo-sta.sh
# DISPATCHER_ENABLED=false keeps new orders in CREATED so the supplier does not move them while we look.
set -uo pipefail
source "$(dirname "$0")/lib.sh"
check_up

say "S-01 / S-02  customer cancels, then repeats the request"
login c1 customer1@example.com 'Customer123!'
P=$(in_stock_product); BEFORE=$(stock_of "$P")
http c1 DELETE /cart
http c1 PUT "/cart/items/$P" '{"qty":3}'
KEY="demo-sta-$(date +%s)-a" http c1 POST /orders; ORDER=$(echo "$BODY" | jq -r .id)
expect "checkout status" "$CODE" 201
expect "stock reserved (was $BEFORE)" "$(stock_of "$P")" "$((BEFORE - 3))"
http c1 POST "/orders/$ORDER/cancel" '{"reason":"changed my mind"}'
expect "cancel -> HTTP" "$CODE" 200
expect "cancel -> changed" "$(echo "$BODY" | jq -r .changed)" true
expect "order status" "$(echo "$BODY" | jq -r .order.status)" CANCELLED
expect "stock restored" "$(stock_of "$P")" "$BEFORE"
http c1 POST "/orders/$ORDER/cancel" '{}'
expect "repeat cancel -> HTTP" "$CODE" 200
expect "repeat cancel -> changed" "$(echo "$BODY" | jq -r .changed)" false
expect "stock NOT restored twice" "$(stock_of "$P")" "$BEFORE"
http c1 GET "/orders/$ORDER"
expect "history rows (CREATED, CANCELLED)" "$(echo "$BODY" | jq '.history | length')" 2

say "S-07  10 simultaneous cancels of one order"
http c1 PUT "/cart/items/$P" '{"qty":2}'
KEY="demo-sta-$(date +%s)-b" http c1 POST /orders; ORDER=$(echo "$BODY" | jq -r .id)
for i in $(seq 1 10); do
  curl -s -b "$WORK/c1" -X POST -H 'Content-Type: application/json' -d '{}' "$API/orders/$ORDER/cancel" > "$WORK/par$i" &
done; wait
expect "responses with changed:true" "$(cat "$WORK"/par* | jq -s '[.[] | select(.changed == true)] | length')" 1
expect "responses with changed:false" "$(cat "$WORK"/par* | jq -s '[.[] | select(.changed == false)] | length')" 9
expect "stock after 10 cancels" "$(stock_of "$P")" "$BEFORE"

say "S-05  customer cannot cancel a CONFIRMED order; another customer gets 404"
find_order CONFIRMED; CONF=$ORDER_ID; OWNER=$OWNER_JAR
http "$OWNER" POST "/orders/$CONF/cancel" '{}'
expect "owner cancels CONFIRMED -> HTTP" "$CODE" 403
expect "error code" "$(echo "$BODY" | jq -r .error.code)" FORBIDDEN_TRANSITION
OTHER=c29; [ "$OWNER" = c29 ] && OTHER=c30
login "$OTHER" "customer${OTHER#c}@example.com" 'Customer123!'
http "$OTHER" POST "/orders/$CONF/cancel" '{}'
expect "other customer -> HTTP" "$CODE" 404

say "S-03 / S-06  admin moves the order forward; illegal moves are refused"
login admin admin@example.com 'Admin123!'
http admin POST "/admin/orders/$CONF/transitions" '{"to":"SHIPPED","reason":"handed to courier"}'
expect "CONFIRMED -> SHIPPED" "$(echo "$BODY" | jq -r '.order.status + " changed=" + (.changed|tostring)')" "SHIPPED changed=true"
http admin POST "/admin/orders/$CONF/transitions" '{"to":"SHIPPED","reason":"handed to courier"}'
expect "repeat SHIPPED" "$(echo "$BODY" | jq -r '"changed=" + (.changed|tostring)')" "changed=false"
http admin POST "/admin/orders/$CONF/transitions" '{"to":"DELIVERED","reason":"delivered"}'
expect "SHIPPED -> DELIVERED" "$(echo "$BODY" | jq -r .order.status)" DELIVERED
http admin POST "/admin/orders/$CONF/transitions" '{"to":"CANCELLED","reason":"too late"}'
expect "DELIVERED -> CANCELLED -> HTTP" "$CODE" 409
expect "error code" "$(echo "$BODY" | jq -r .error.code)" INVALID_TRANSITION
http admin POST "/admin/orders/$CONF/transitions" '{"to":"TELEPORTED","reason":"nope nope"}'
expect "unknown status -> HTTP" "$CODE" 400

say "S-04  admin cannot do a SYSTEM-only transition"
find_order CREATED
http admin POST "/admin/orders/$ORDER_ID/transitions" '{"to":"AWAITING_SUPPLIER","reason":"force it"}'
expect "CREATED -> AWAITING_SUPPLIER by ADMIN -> HTTP" "$CODE" 403
expect "error code" "$(echo "$BODY" | jq -r .error.code)" FORBIDDEN_TRANSITION

say "S-09  allowedTransitions depends on who asks"
http admin GET "/admin/orders/$ORDER_ID"
expect "admin sees (CREATED)" "$(echo "$BODY" | jq -c .allowedTransitions)" '["CANCELLED"]'
find_order SHIPPED
http admin GET "/admin/orders/$ORDER_ID"
expect "admin sees (SHIPPED)" "$(echo "$BODY" | jq -c .allowedTransitions)" '["DELIVERED"]'
http "$OWNER_JAR" GET "/orders/$ORDER_ID"
expect "customer sees (SHIPPED)" "$(echo "$BODY" | jq -c .allowedTransitions)" '[]'

say "S-10  history of a delivered order"
find_order DELIVERED
http "$OWNER_JAR" GET "/orders/$ORDER_ID"
echo "$BODY" | jq -r '.history[] | "  \(.fromStatus // "-") -> \(.toStatus)  by \(.actorType)"'
expect "path" "$(echo "$BODY" | jq -r '[.history[].toStatus] | join(">")')" "CREATED>AWAITING_SUPPLIER>CONFIRMED>SHIPPED>DELIVERED"
finish
