#!/usr/bin/env bash
# Everything that happens in the AWS account, in one place. Sign in first: aws login --region us-east-2
#
# What stays, billed by use:
#   setup     prepares this computer and the place where Terraform keeps its state
#   plan      shows what would change, and changes nothing
#   apply     makes exactly the changes of the last plan
#   people    creates the invented people of development as real accounts, with a new password
#   check     tries the real photo storage and the real sign-in pages
#   dev       starts the app on this computer with the real sign-in and photo storage
#   destroy   deletes the accounts and all photos, after a question
#
# The app itself, billed by the hour:
#   push      builds the image and stores it in the account
#   plan-app  shows what "up" would build, and builds nothing
#   up        builds what the last plan-app showed, prepares the database, starts the app and tries it
#   try       tries the app again
#   drill     stops a server on purpose and measures: drill worker | drill web [number of servers]
#   mail      shows how many mails wait, are sent or are dead
#   logs      shows the last 15 minutes of the logs
#   down      deletes everything that is billed by the hour, and looks for leftovers
set -euo pipefail
cd "$(dirname "$0")/.."

export AWS_REGION=us-east-2 AWS_DEFAULT_REGION=us-east-2 AWS_PAGER=""
private=.data/cloud # ignored by git. Holds secrets.
name=rental-maintenance

fail() { printf 'FAIL  %s\n' "$1" >&2; exit 1; }
tf() { terraform -chdir=infra/base "$@"; }
app() { terraform -chdir=infra/app "$@"; }
# Error messages of AWS often hold the account number.
masked() { sed -E 's/[0-9]{12}/<account>/g'; }

load_outputs() {
  outputs="$(tf output -json)"
  [ "$outputs" != "{}" ] || fail "nothing is there yet. Run: pnpm cloud plan"
}
load_app_outputs() {
  outputs="$(app output -json)"
  [ "$outputs" != "{}" ] || fail "the app is not there. Run: pnpm cloud plan-app"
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
  app init -input=false -reconfigure -backend-config="bucket=$bucket" -backend-config="region=$AWS_REGION"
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
  [ "$(app output -json 2>/dev/null || echo '{}')" = "{}" ] || fail "the app still uses them. First run: pnpm cloud down"
  aws s3 rm "s3://$bucket" --recursive --only-show-errors
  tf destroy
  rm -rf "$private"
}

# Who may send people to the sign-in and upload photos: this computer, and the app while it is there.
export_addresses() {
  local found
  found="$(app output -json 2>/dev/null || echo '{}')"
  TF_VAR_app_urls="$(printf '%s' "$found" | node -pe '
    const { url } = JSON.parse(require("fs").readFileSync(0, "utf8"));
    JSON.stringify(["http://localhost:3001", ...(url ? [url.value] : [])])')"
  export TF_VAR_app_urls
}

# Only these two, so nothing else changes that nobody has seen.
link_addresses() {
  export_addresses
  tf apply -input=false -auto-approve -compact-warnings \
    -target=aws_cognito_user_pool_client.app -target=aws_s3_bucket_cors_configuration.photos
}

push() {
  local repository id
  load_outputs
  private_folder
  repository="$(of repository_url)"
  docker build --platform linux/amd64 --provenance=false -t "$name-assistant:local" .
  id="$(docker image inspect -f '{{.Id}}' "$name-assistant:local")"
  # The tag comes from the content, so a tag always means the same image.
  image="$repository:$(printf '%s' "${id#sha256:}" | cut -c1-12)"
  if aws ecr describe-images --repository-name "$name" --image-ids "imageTag=${image##*:}" >/dev/null 2>&1; then
    echo "SKIP  this image is stored already"
  else
    aws ecr get-login-password | docker login --username AWS --password-stdin "${repository%%/*}" >/dev/null 2>&1 || fail "docker cannot sign in to the repository"
    docker tag "$name-assistant:local" "$image"
    docker push "$image" >/dev/null || fail "the image was not stored"
    docker logout "${repository%%/*}" >/dev/null 2>&1 || true
    echo "OK    image ${image##*:} stored"
  fi
  printf '%s' "$image" >"$private/image"
}

# The values for infra/app. The secrets are neither in the plan nor in the state, so Terraform asks for
# them every time.
export_app_values() {
  local claude
  private_folder
  [ -s "$private/app-secrets" ] ||
    (umask 077 && printf 'database=%s\nauth=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 32)" >"$private/app-secrets")
  claude="$(sed -n 's/^ANTHROPIC_API_KEY=//p' .env.local 2>/dev/null | tail -1 | tr -d "\"' ")"
  case "$claude" in sk-ant-*) ;; *) fail "ANTHROPIC_API_KEY is missing in .env.local" ;; esac
  load_outputs
  TF_VAR_image="$(cat "$private/image" 2>/dev/null || echo none:none)"
  TF_VAR_base="$(printf '%s' "$outputs" | node -pe '
    const { photo_bucket, issuers, client_ids } = JSON.parse(require("fs").readFileSync(0, "utf8"));
    JSON.stringify({ photo_bucket: photo_bucket.value, issuers: issuers.value, client_ids: client_ids.value })')"
  TF_VAR_secrets="$({ cat "$private/app-secrets"; printf 'claude=%s\ntenants=%s\nstaff=%s\n' "$claude" "$(of client_secrets tenants)" "$(of client_secrets staff)"; } | node -pe '
    const s = Object.fromEntries(require("fs").readFileSync(0, "utf8").trim().split("\n").map((line) => line.split(/=(.*)/s)));
    JSON.stringify({ database_password: s.database, auth_secret: s.auth, anthropic_api_key: s.claude, tenants_client: s.tenants, staff_client: s.staff })')"
  export TF_VAR_image TF_VAR_base TF_VAR_secrets
}

plan_app() {
  [ -s "$private/image" ] || fail "there is no image yet. Run: pnpm cloud push"
  export_app_values
  app plan -input=false -out="$PWD/$private/app.tfplan"
}

scale() { # number of servers of each kind
  local service
  for service in web worker; do
    aws ecs update-service --cluster "$name" --service "$service" --desired-count "$1" >/dev/null 2>&1 || return 1
  done
}

job() { # name of a file in jobs/ [SEED_PEOPLE]
  local task id code overrides reason
  overrides="$(node -pe '
    const [name, people] = process.argv.slice(1);
    const environment = people ? [{ name: "SEED_PEOPLE", value: people }] : [];
    JSON.stringify({ containerOverrides: [{ name: "app", command: ["node", `jobs/${name}.cjs`], environment }] })' "$@")"
  task="$(aws ecs run-task --cluster "$name" --launch-type FARGATE --task-definition "$(of job task_definition)" \
    --network-configuration "awsvpcConfiguration={subnets=[$(of job subnets)],securityGroups=[$(of job security_group)],assignPublicIp=ENABLED}" \
    --overrides "$overrides" --query 'tasks[0].taskArn' --output text)"
  [ -n "$task" ] && [ "$task" != None ] || fail "the job $1 did not start"
  aws ecs wait tasks-stopped --cluster "$name" --tasks "$task"
  id="${task##*/}"
  aws logs get-log-events --log-group-name "$(of job log_group)" --log-stream-name "worker/app/$id" \
    --query 'events[].[message]' --output text 2>/dev/null | masked | sed 's/^/      /' || true
  code="$(aws ecs describe-tasks --cluster "$name" --tasks "$task" --query "tasks[0].containers[?name=='app'].exitCode | [0]" --output text)"
  if [ "$code" != 0 ]; then
    reason="$(aws ecs describe-tasks --cluster "$name" --tasks "$task" --query 'tasks[0].stoppedReason' --output text | masked)"
    fail "the job $1 ended with $code: $reason"
  fi
  echo "OK    job $1"
}

try() {
  local url failed=0 _
  load_app_outputs
  url="$(of url)"
  expect() { # what, wanted, found
    if [ "$2" = "$3" ]; then echo "OK    $1"; else echo "FAIL  $1 (wanted $2, found $3)"; failed=1; fi
  }
  status() { curl -s -o /dev/null -m 20 -w '%{http_code}' "$1" || true; }
  for _ in $(seq 30); do [ "$(status "$url/api/health")" = 200 ] && break; sleep 10; done
  expect "the app answers over HTTPS" 200 "$(status "$url/api/health")"
  expect "it reaches the database" 200 "$(status "$url/api/status")"
  expect "HTTP is sent on to HTTPS" 301 "$(status "http://${url#https://}/")"
  expect "a stranger has to sign in" "$url/sign-in" "$(curl -s -o /dev/null -m 20 -w '%{redirect_url}' "$url/")"
  expect "the test users of development do not exist" 404 "$(status "$url/api/dev-idp/staff/.well-known/openid-configuration")"
  expect "the load balancer has no public address" internal "$(aws elbv2 describe-load-balancers --query "LoadBalancers[?starts_with(LoadBalancerName, 'rental')].Scheme | [0]" --output text)"
  [ "$failed" = 0 ] || exit 1
  echo "      $url"
}

up() {
  [ -s "$private/app.tfplan" ] || fail "there is no plan. Run: pnpm cloud plan-app"
  [ -s "$private/people" ] || fail "nobody can sign in yet. Run: pnpm cloud people"
  export_app_values
  # An old version must not work on tables that are being changed.
  scale 0 || true
  app apply -input=false "$PWD/$private/app.tfplan"
  rm -f "$private/app.tfplan"
  link_addresses
  load_app_outputs
  job migrate
  job seed "$(cat "$private/people")"
  scale 1 || fail "the servers did not start"
  echo "      The servers are starting. This takes some minutes."
  aws ecs wait services-stable --cluster "$name" --services web worker || fail "the servers do not stay up. Run: pnpm cloud logs"
  try
}

# The task of a service that runs, and is not the one given
running_task() { # service [not this one]
  local tasks
  tasks="$(aws ecs list-tasks --cluster "$name" --service-name "$1" --desired-status RUNNING --query 'taskArns' --output text)"
  [ -n "$tasks" ] && [ "$tasks" != None ] || return 0
  # shellcheck disable=SC2086 # one argument for each task
  aws ecs describe-tasks --cluster "$name" --tasks $tasks \
    --query "tasks[?lastStatus=='RUNNING' && taskArn!='${2:-}'].taskArn | [0]" --output text | sed 's/^None$//'
}

stop_one() { # service
  victim="$(running_task "$1")"
  [ -n "$victim" ] || fail "there is no running $1. Run: pnpm cloud up"
  aws ecs stop-task --cluster "$name" --task "$victim" --reason "drill" >/dev/null
}

drill_worker() {
  local start answer
  echo "Fill in an emergency report as Ada, but do not send it yet."
  printf 'Press Enter to stop the worker: '
  read -r answer
  stop_one worker
  start=$SECONDS
  echo "      The worker is stopped. SEND THE REPORT NOW."
  while [ -z "$(running_task worker "$victim")" ]; do
    [ $((SECONDS - start)) -lt 300 ] || fail "no new worker after 5 minutes. Run: pnpm cloud logs"
    sleep 2
  done
  echo "OK    a new worker runs after $((SECONDS - start)) seconds. Vic should get the job, once."
}

drill_web() { # number of servers
  local url start now code last_bad=0 first_bad="" asked=0 bad=0 good_in_a_row=0 stopped=""
  case "$1" in 1 | 2) ;; *) fail "the number of servers is 1 or 2" ;; esac
  load_app_outputs
  url="$(of url)"
  aws ecs update-service --cluster "$name" --service web --desired-count "$1" >/dev/null
  echo "      Waiting for $1 web server(s)."
  aws ecs wait services-stable --cluster "$name" --services web
  start=$SECONDS
  while :; do
    now=$((SECONDS - start))
    # After ten good answers, one server is stopped.
    if [ -z "$stopped" ] && [ "$asked" -ge 10 ]; then
      [ "$bad" = 0 ] || fail "the app did not answer well before the drill"
      stop_one web
      stopped=$((SECONDS - start))
      echo "      One of $1 is stopped. Asking once a second."
    fi
    code="$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$url/api/status" || true)"
    asked=$((asked + 1))
    if [ "$code" = 200 ]; then
      good_in_a_row=$((good_in_a_row + 1))
    else
      bad=$((bad + 1))
      good_in_a_row=0
      [ -n "$first_bad" ] || first_bad=$now
      last_bad=$((SECONDS - start))
    fi
    # Long enough for the new server to take over, and for the old one to be forgotten
    if [ -n "$stopped" ] && [ $((now - stopped)) -ge 120 ] && [ "$good_in_a_row" -ge 20 ]; then break; fi
    [ "$now" -lt 600 ] || fail "the app did not come back in 10 minutes. Run: pnpm cloud logs"
    sleep 1
  done
  if [ "$bad" = 0 ]; then
    echo "OK    $1 server(s), one stopped: $asked requests, none failed"
  else
    echo "OK    $1 server(s), one stopped: $asked requests, $bad failed, away for $((last_bad - first_bad)) seconds"
  fi
  if [ "$1" != 1 ]; then aws ecs update-service --cluster "$name" --service web --desired-count 1 >/dev/null; fi
}

drill() {
  case "${1:-}" in
    worker) drill_worker ;;
    web) drill_web "${2:-1}" ;;
    *) fail "usage: pnpm cloud drill worker | pnpm cloud drill web [1 or 2]" ;;
  esac
}

leftovers() {
  local failed=0
  none() { # what, number found
    if [ "$2" = 0 ]; then echo "OK    no $1"; else echo "FAIL  still there: $1 ($2)"; failed=1; fi
  }
  none "database" "$(aws rds describe-db-instances --query "length(DBInstances[?starts_with(DBInstanceIdentifier, '$name')])" --output text)"
  none "load balancer" "$(aws elbv2 describe-load-balancers --query "length(LoadBalancers[?starts_with(LoadBalancerName, 'rental')])" --output text)"
  none "running server" "$(aws ecs list-tasks --cluster "$name" --query 'length(taskArns)' --output text 2>/dev/null || echo 0)"
  none "network" "$(aws ec2 describe-vpcs --filters "Name=tag:project,Values=$name" --query 'length(Vpcs)' --output text)"
  none "NAT gateway" "$(aws ec2 describe-nat-gateways --filter Name=state,Values=available,pending --query 'length(NatGateways)' --output text)"
  none "reserved address" "$(aws ec2 describe-addresses --query 'length(Addresses)' --output text)"
  [ "$failed" = 0 ] || fail "something is still billed by the hour. Run: pnpm cloud down"
}

# CloudFront makes a security group of its own in the network. If it stays, the network cannot go.
remove_cloudfront_group() {
  local vpc group
  vpc="$(aws ec2 describe-vpcs --filters "Name=tag:project,Values=$name" --query 'Vpcs[0].VpcId' --output text)"
  [ -n "$vpc" ] && [ "$vpc" != None ] || return 1
  group="$(aws ec2 describe-security-groups --filters "Name=vpc-id,Values=$vpc" "Name=group-name,Values=CloudFront-VPCOrigins-Service-SG" \
    --query 'SecurityGroups[0].GroupId' --output text)"
  [ -n "$group" ] && [ "$group" != None ] || return 1
  aws ec2 delete-security-group --group-id "$group" >/dev/null
}

down() {
  local answer
  printf 'This deletes the servers and their database. Accounts and photos stay. Type "down": '
  read -r answer
  [ "$answer" = down ] || fail "nothing was deleted"
  export_app_values
  scale 0 || true
  if ! app destroy -input=false -auto-approve; then
    echo "      Not everything went away. Trying once more."
    remove_cloudfront_group || true
    app destroy -input=false -auto-approve
  fi
  rm -f "$private/app.tfplan"
  link_addresses
  leftovers
}

case "${1:-}" in
  setup) signed_in; setup ;;
  plan) signed_in; private_folder; export_addresses; tf plan -input=false -out="$PWD/$private/base.tfplan" ;;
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
  push) signed_in; push ;;
  plan-app) signed_in; plan_app ;;
  up) signed_in; up ;;
  try) signed_in; try ;;
  drill) signed_in; drill "${2:-}" "${3:-}" ;;
  mail) signed_in; load_app_outputs; job mail ;;
  logs) signed_in; aws logs tail "/$name/app" --since 15m --format short | masked ;;
  down) signed_in; down ;;
  *) sed -n '2,/^set /p' "$0" | grep '^#' | cut -c3-; exit 2 ;;
esac
