#!/usr/bin/env bash
# Everything that happens in the AWS account, in one place. Sign in first: aws login --region us-east-2
#   setup    prepares this computer and the place where Terraform keeps its state
#   plan     shows what would change, and changes nothing
#   apply    makes exactly the changes of the last plan
#   people   creates the invented people of development as real accounts, with a new password
#   check    tries the real photo storage and the real sign-in pages
#   dev      starts the app on this computer with the real sign-in and photo storage
#   destroy  deletes the accounts and all photos, after a question
set -euo pipefail
cd "$(dirname "$0")/.."

export AWS_REGION=us-east-2 AWS_DEFAULT_REGION=us-east-2 AWS_PAGER=""
base=infra/base
private=.data/cloud # ignored by git. Holds secrets.

fail() { printf 'FAIL  %s\n' "$1" >&2; exit 1; }
tf() { terraform -chdir="$base" "$@"; }

load_outputs() {
  outputs="$(tf output -json)"
  [ "$outputs" != "{}" ] || fail "nothing is there yet. Run: pnpm cloud plan"
}
of() { # output [key]
  printf '%s' "$outputs" | node -e '
    const [name, key] = process.argv.slice(1);
    const { value } = JSON.parse(require("fs").readFileSync(0, "utf8"))[name];
    process.stdout.write(key ? value[key] : value);' "$@"
}

# A sign-in with "aws login" is new, and not every tool can read it. This profile asks the AWS CLI for
# keys that work for some minutes, whenever a tool needs them. No key is stored.
use_profile() {
  if [ -z "$(aws configure get credential_process --profile rental 2>/dev/null)" ]; then
    aws configure set credential_process "aws configure export-credentials --profile default --format process" --profile rental
    aws configure set region "$AWS_REGION" --profile rental
  fi
  export AWS_PROFILE=rental
}

signed_in() {
  use_profile
  account="$(aws sts get-caller-identity --query Account --output text 2>/dev/null)" ||
    fail "not signed in. Run: aws login --region $AWS_REGION"
  echo "Account ending in ${account: -4}, $AWS_REGION"
}

setup() {
  local bucket="rental-maintenance-state-$account"
  if aws s3api head-bucket --bucket "$bucket" --expected-bucket-owner "$account" >/dev/null 2>&1; then
    echo "SKIP  the bucket for the state exists"
  else
    aws s3api create-bucket --bucket "$bucket" --create-bucket-configuration "LocationConstraint=$AWS_REGION" >/dev/null
    echo "OK    bucket for the state created"
  fi
  # Every time, in case the first run stopped half way. The state holds secrets, and old versions of
  # it are the way back after a mistake.
  aws s3api put-public-access-block --bucket "$bucket" --public-access-block-configuration \
    BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  aws s3api put-bucket-versioning --bucket "$bucket" --versioning-configuration Status=Enabled
  tf init -input=false -reconfigure -backend-config="bucket=$bucket" -backend-config="region=$AWS_REGION"
}

private_folder() { mkdir -p "$private" && chmod 700 "$private"; }

create_person() { # realm name display-name [group]
  local pool sub
  pool="$(of pools "$1")"
  if ! aws cognito-idp admin-get-user --user-pool-id "$pool" --username "$2" >/dev/null 2>&1; then
    aws cognito-idp admin-create-user --user-pool-id "$pool" --username "$2" --message-action SUPPRESS \
      --user-attributes "Name=name,Value=$3" >/dev/null
  fi
  # In a file, because other programs can see the arguments of a command.
  (umask 077 && printf '{"UserPoolId":"%s","Username":"%s","Password":"%s","Permanent":true}' "$pool" "$2" "$password" >"$private/request.json")
  aws cognito-idp admin-set-user-password --cli-input-json "file://$private/request.json"
  [ -z "${4:-}" ] || aws cognito-idp admin-add-user-to-group --user-pool-id "$pool" --username "$2" --group-name "$4"
  sub="$(aws cognito-idp admin-get-user --user-pool-id "$pool" --username "$2" \
    --query "UserAttributes[?Name=='sub'].Value | [0]" --output text)"
  [ -n "$sub" ] && [ "$sub" != None ] || fail "no id for $2"
  people="$people${people:+,}$1:$2=$1:$sub"
  echo "OK    $3"
}

people() {
  load_outputs
  private_folder
  trap 'rm -f "$private/request.json"' EXIT
  password="Aa1$(openssl rand -hex 12)"
  people=""
  create_person tenants ada Ada
  create_person tenants cleo Cleo
  create_person tenants bo Bo
  create_person staff maya Maya manager
  create_person staff omar Omar manager
  create_person staff vic Vic vendor
  create_person staff nia Nia
  (umask 077 && printf '%s' "$password" >"$private/password" && printf '%s' "$people" >"$private/people")
  echo "The password of all of them is in $private/password. Copy it: pbcopy < $private/password"
}

# The settings of the app, only for the command that is started here.
with_settings() {
  local realm upper issuer id secret
  load_outputs
  for realm in tenants staff; do
    upper="$(tr '[:lower:]' '[:upper:]' <<<"$realm")"
    issuer="$(of issuers "$realm")"
    id="$(of client_ids "$realm")"
    secret="$(of client_secrets "$realm")"
    export "${upper}_ISSUER=$issuer" "${upper}_CLIENT_ID=$id" "${upper}_CLIENT_SECRET=$secret"
  done
  export STAFF_ROLE_CLAIM=cognito:groups PHOTO_STORE=s3
  PHOTO_BUCKET="$(of photo_bucket)"
  export PHOTO_BUCKET
  "$@"
}

dev() {
  [ -s "$private/people" ] || fail "nobody can sign in yet. Run: pnpm cloud people"
  SEED_PEOPLE="$(cat "$private/people")" pnpm db:seed
  with_settings pnpm dev
}

destroy() {
  local bucket answer
  load_outputs
  bucket="$(of photo_bucket)"
  printf 'This deletes all accounts and photos. Everybody gets a new id later. Type "delete": '
  read -r answer
  [ "$answer" = delete ] || fail "nothing was deleted"
  aws s3 rm "s3://$bucket" --recursive --only-show-errors
  tf destroy
  rm -rf "$private"
}

case "${1:-}" in
  setup) signed_in; setup ;;
  plan) signed_in; private_folder; tf plan -input=false -out="$PWD/$private/base.tfplan" ;;
  apply)
    signed_in
    [ -s "$private/base.tfplan" ] || fail "there is no plan. Run: pnpm cloud plan"
    tf apply -input=false "$PWD/$private/base.tfplan"
    rm -f "$private/base.tfplan"
    ;;
  people) signed_in; people ;;
  check) signed_in; with_settings pnpm exec tsx --conditions=react-server scripts/cloud-check.ts ;;
  dev) signed_in; dev ;;
  destroy) signed_in; destroy ;;
  *) sed -n '2,9p' "$0" | cut -c3-; exit 2 ;;
esac
