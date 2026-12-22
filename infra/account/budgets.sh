#!/usr/bin/env bash
# Creates or checks two account-wide AWS budgets.
# Usage: BUDGET_EMAIL=... budgets.sh create|check
#   usage-before-credits  what usage would cost without promotional credits
#   out-of-pocket         what is really charged after credits
# There is no service filter: Claude on Bedrock can be billed under a
# separate service name, and a "Bedrock only" budget could miss it.
set -euo pipefail

# Budgets is a global service; its endpoint is reached through us-east-1.
export AWS_REGION=us-east-1 AWS_DEFAULT_REGION=us-east-1

mode="${1:-}"
email="${BUDGET_EMAIL:-}"
usage_limit="${USAGE_LIMIT_USD:-20}"
cash_limit="${CASH_LIMIT_USD:-5}"

case "$mode" in create|check) ;; *) echo "usage: BUDGET_EMAIL=... $0 create|check" >&2; exit 2 ;; esac
case "$email" in
  ""|*example.*|*your*|*YOUR*|*" "*) echo "FAIL  set BUDGET_EMAIL to your real address" >&2; exit 2 ;;
  ?*@?*.?*) ;;
  *) echo "FAIL  BUDGET_EMAIL is not an email address" >&2; exit 2 ;;
esac
for n in "$usage_limit" "$cash_limit"; do
  [[ "$n" =~ ^[1-9][0-9]*$ ]] || { echo "FAIL  limits must be whole dollars" >&2; exit 2; }
done

account="$(aws sts get-caller-identity --query Account --output text)"
echo "Account ending in ${account: -4}"

# describe-budget fails both when a budget is absent and when access is denied.
# Listing first keeps those cases apart: a permission error stops the script.
existing="$(aws budgets describe-budgets --account-id "$account" --query 'Budgets[].BudgetName' --output text)"
existing="${existing//$'\t'/$'\n'}"
has_budget() { grep -qxF -e "$1" <<<"$existing"; }

create_budget() { # name limit include_credit threshold...
  local name="$1" limit="$2" credit="$3" notes="" t
  shift 3
  if has_budget "$name"; then echo "SKIP  $name already exists"; return; fi
  for t in "$@"; do
    notes="$notes${notes:+,}{\"Notification\":{\"NotificationType\":\"ACTUAL\",\"ComparisonOperator\":\"GREATER_THAN\",\"Threshold\":$t,\"ThresholdType\":\"PERCENTAGE\"},\"Subscribers\":[{\"SubscriptionType\":\"EMAIL\",\"Address\":\"$email\"}]}"
  done
  aws budgets create-budget --account-id "$account" \
    --budget "{\"BudgetName\":\"$name\",\"BudgetLimit\":{\"Amount\":\"$limit\",\"Unit\":\"USD\"},\"TimeUnit\":\"MONTHLY\",\"BudgetType\":\"COST\",\"CostTypes\":{\"IncludeCredit\":$credit,\"IncludeRefund\":$credit}}" \
    --notifications-with-subscribers "[$notes]"
  echo "DONE  $name: \$$limit per month"
}

failed=0
check_budget() { # name limit include_credit threshold...
  local name="$1" limit="$2" credit="$3" got t subs
  shift 3
  if ! has_budget "$name"; then echo "FAIL  $name does not exist"; failed=1; return; fi
  got="$(aws budgets describe-budget --account-id "$account" --budget-name "$name" \
    --query 'Budget.[BudgetLimit.Amount,CostTypes.IncludeCredit]' --output text | tr '\t' ' ' | tr '[:upper:]' '[:lower:]')"
  # AWS may return 20 as 20.0
  if [ "$(echo "$got" | sed -E 's/^([0-9]+)\.0+ /\1 /')" = "$limit $credit" ]; then
    echo "OK    $name: \$$limit per month, credits included: $credit"
  else echo "FAIL  $name: limit and credit setting are '$got'"; failed=1; fi
  for t in "$@"; do
    subs="$(aws budgets describe-subscribers-for-notification --account-id "$account" --budget-name "$name" \
      --notification "NotificationType=ACTUAL,ComparisonOperator=GREATER_THAN,Threshold=$t,ThresholdType=PERCENTAGE" \
      --query 'Subscribers[].Address' --output text 2>/dev/null || true)"
    if grep -qxF -e "$email" <<<"${subs//$'\t'/$'\n'}"; then echo "OK      alert at $t%"
    else echo "FAIL    alert at $t% is missing or goes to another address"; failed=1; fi
  done
}

"${mode}_budget" usage-before-credits "$usage_limit" false 25 50 80 100
"${mode}_budget" out-of-pocket "$cash_limit" true 20 50 100
exit "$failed"
