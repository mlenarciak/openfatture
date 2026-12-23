#!/usr/bin/env bash
# Run with Bash, curl and jq. Never enable tracing when handling API keys.
set +x
set -euo pipefail
export LC_ALL=C
die() { printf '%s\n' "$1" >&2; exit 1; }
[[ ${OPENFATTURE_API_KEY:-} =~ ^of_test_[a-zA-Z0-9]{38}$ ]] || die 'Set OPENFATTURE_API_KEY to a company test key'
[[ ${OF_COMPANY:-} =~ ^cmp_[0-9A-HJKMNP-TV-Z]{26}$ ]] || die 'Set OF_COMPANY'
[[ ${OF_REFERENCE:-} =~ ^demo-[a-zA-Z0-9-]{6,48}$ ]] || die 'Set OF_REFERENCE to a stable demo-… value'
outcome=${OF_OUTCOME-RC}
case "$outcome" in
  RC) expected=delivered ;;
  MC) expected=not_delivered ;;
  NS) expected=rejected ;;
  *) die 'OF_OUTCOME must be RC, MC or NS' ;;
esac
key=$OPENFATTURE_API_KEY
unset OPENFATTURE_API_KEY

request() {
  local path=$1 body=${2:-} action=${3:-} response status
  local options=(-q --proto '=https' --no-location --max-redirs 0 --connect-timeout 8 --max-time 20
    --max-filesize 1048576 -sS -H @- -H 'OpenFatture-Mode: test' -H 'OpenFatture-Version: 2026-12-01'
    -H "OpenFatture-Company: $OF_COMPANY" -H 'Accept: application/json')
  if [[ -n $body ]]; then options+=(-H 'Content-Type: application/json' --data-binary "$body"); fi
  if [[ -n $action ]]; then options+=(-H "Idempotency-Key: $OF_REFERENCE-$action"); fi
  if [[ $action == send ]]; then options+=(-H 'If-Match: "1"'); fi
  response=$(printf 'Authorization: Bearer %s\n' "$key" |
    curl "${options[@]}" -w '\n%{http_code}' "https://api.openfatture.com/v1$path") ||
      die 'Request interrupted. Check the workspace and reuse the same reference.'
  status=${response##*$'\n'}
  [[ $status =~ ^2[0-9]{2}$ ]] || die "HTTP $status"
  printf '%s' "${response%$'\n'*}"
}
me=$(request '/me')
jq -e --arg company "$OF_COMPANY" '
  ["company:read","invoices:write","invoices:issue","invoices:send"] as $required |
  .credential | .type=="api_key" and .kind=="operational" and .agent==false and .livemode==false and
  .company==$company and (.scopes|type)=="array" and ($required-.scopes)==[] and (.scopes-($required+["invoices:read"]))==[]
' <<<"$me" >/dev/null || die 'Check key scope and company'
business=$(request '/company')
jq -e --arg company "$OF_COMPANY" '.id==$company and .sandbox_only==true' <<<"$business" >/dev/null || die 'Select a sandbox-only company'
settings=$(request '/company/profile?mode=test')
jq -e --arg company "$OF_COMPANY" '.livemode==false and .company==$company and .profile.segment=="societa" and
  .profile.legal_form=="srl" and .profile.tax_regime=="RF01"' <<<"$settings" >/dev/null || die 'Select the SRL developer preset'

input=$(jq -cn --arg ref "$OF_REFERENCE" --arg result "$outcome" '{
  client_reference_id:$ref, expected_total:"122.00",
  customer:{type:"it_business",name:"Cliente Sintetico S.r.l.",vat_number:"12352081991",
    address:{street:"Via degli Esempi",street_number:"3",postal_code:"20100",city:"Milano",province:"MI"},
    delivery:{recipient_code:"RC00000"}},
  lines:[{description:("Servizio di prova " + $result),unit_price:"100.00",vat:{rate:"22.00"}}]
}')
preview=$(request '/invoices/preview' "$input")
hash=$(jq -er 'select(.object=="invoice_preview" and .livemode==false and .totals.taxable=="100.00" and .totals.vat=="22.00"
  and .totals.document_total=="122.00" and .totals.amount_payable=="122.00") | .review_hash' <<<"$preview") || die 'Review the preview'
[[ $hash =~ ^[0-9a-f]{64}$ ]] || die 'Check review hash'
invoice=$(request '/invoices' "$input" draft)
id=$(jq -er .id <<<"$invoice")
[[ $id =~ ^inv_[0-9A-HJKMNP-TV-Z]{26}$ ]] || die 'Check invoice ID'
path="/invoices/$id"
confirm() {
  jq -e --arg id "$id" --arg ref "$OF_REFERENCE" '.object=="invoice" and .id==$id and .livemode==false and
    .client_reference_id==$ref and .totals.document_total=="122.00"' <<<"$invoice" >/dev/null || die 'Check the saved invoice'
}
confirm
if [[ $(jq -er .status <<<"$invoice") == draft ]]; then
  jq -e --arg hash "$hash" '.version==1 and .review_hash==$hash' <<<"$invoice" >/dev/null || die 'Draft changed. Check the workspace'
  action=$(jq -cn --arg hash "$hash" --arg result "$outcome" '{finalize:true,expected_review_hash:$hash,expected_total:"122.00",test_scenario:(if $result=="NS" then {outcome:$result,errors:["00423"]} else {outcome:$result} end)}')
  sent=$(request "$path/send" "$action" send)
  jq -e --arg id "$id" '.invoice==$id and .livemode==false and .status=="submitting"' <<<"$sent" >/dev/null || die 'Check submission in the workspace'
fi
# Do not resubmit if an exact repeat returns the invoice after the send.
for ((n=0; n<10; n++)); do
  invoice=$(request "$path")
  confirm
  status=$(jq -er .status <<<"$invoice")
  [[ $status == submitting || $status == submitted ]] || break
  if ((n < 9)); then sleep 1; fi
done
[[ $status == submitting || $status == submitted || $status == "$expected" ]] || die 'Review the outcome in the workspace'
jq -ce --arg result "$outcome" 'select((.number|type)=="string") | {reference:.client_reference_id,id,number,outcome:$result,status,total:.totals.document_total,livemode}' <<<"$invoice"
