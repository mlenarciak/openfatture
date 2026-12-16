#!/usr/bin/env bash
# OpenFatture · npm run dev:pilot · synthetic data only
# --- session
set -euo pipefail
port="${API_PORT:-3001}"
[[ "$port" =~ ^[0-9]{1,5}$ ]] || exit 2
base="http://127.0.0.1:$port"
http=(curl --disable --noproxy '*' --silent --show-error --fail-with-body --max-time 30)
"${http[@]}" "$base/health" |
  jq -e '.service == "openfatture-api" and .mode == "demo" and .localPilot == true' >/dev/null ||
  { echo 'Start npm run dev:pilot first' >&2; exit 1; }

headers=(
  -H 'Authorization: Bearer demo'
  -H 'OpenFatture-Version: 2026-12-01'
  -H 'Accept-Language: it'
)
of_api() {
  local method="$1" path="$2"
  shift 2
  "${http[@]}" -X "$method" "${headers[@]}" "$base/v1$path" "$@"
}
of_post() {
  local path="$1" body="$2"
  shift 2
  of_api POST "$path" -H 'Content-Type: application/json' --data "$body" "$@"
}
of_api GET /me | jq -e '.credential.type == "session"'
# --- company
key=$(node -p 'crypto.randomUUID()')
setup='{"sandbox_only":true,"preset":"forfettario_professional","display_name":"Studio API"}'
company=$(of_post /companies "$setup" -H "Idempotency-Key: $key" |
  jq -er 'select(.sandbox_only) | .id')
headers+=(-H "OpenFatture-Company: $company" -H 'OpenFatture-Mode: test')
of_api GET /company/profile |
  jq -e 'select(.livemode == false) | .profile.tax_regime == "RF19"'
# --- customer
customer=$(of_post /customers '{
  "type":"it_business",
  "name":"Cliente di prova SRL",
  "vat_number":"73251871999",
  "address":{"street":"Via Esempio","postal_code":"20100","city":"Milano","province":"MI"},
  "delivery":{"recipient_code":"RC00000"},
  "client_reference_id":"crm-1"
}' | jq -er '.id')
input=$(jq -nc --arg customer "$customer" '{
  customer:$customer,
  lines:[{description:"Consulenza di prova",unit_price:"1000.00"}],
  payment:{method:"MP05"},
  client_reference_id:"order-1"
}')
preview=$(of_post /invoices/preview "$input")
jq '{totals,warnings}' <<<"$preview"
total=$(jq -er '.totals.document_total' <<<"$preview")
check=$(of_post /invoices/validate "$input")
jq -e '{valid,errors} | select(.valid)' <<<"$check" ||
  { jq '.errors' <<<"$check" >&2; exit 1; }
# --- draft
draft=$(of_post /invoices "$input")
id=$(jq -er 'select(.status == "draft" and .number == null) | .id' <<<"$draft")
path="/invoices/$id"
version=$(jq -er '.version' <<<"$draft")
numbered=$(of_post "$path/finalize" "$(jq -nc --arg t "$total" '{expected_total:$t}')" \
  -H "If-Match: \"$version\"")
jq -e 'select(.status == "finalized") | {number,version}' <<<"$numbered"
version=$(jq -er '.version' <<<"$numbered")
# --- send
of_post "$path/send" '{"test_scenario":{"outcome":"RC"}}' \
  -H "If-Match: \"$version\"" | jq -e '.status == "submitting"'
for ((i=0; i<20; i++)); do
  sleep 1
  invoice=$(of_api GET "$path")
  status=$(jq -er '.status' <<<"$invoice")
  [[ "$status" == submitting || "$status" == submitted ]] || break
done
of_api GET "$path/transmissions" | jq '.data[] | {number,state}'
jq -e --arg total "$total" 'select(.status == "delivered" and .livemode == false
  and .totals.document_total == $total) | {id,number,status,livemode,totals}' <<<"$invoice"
