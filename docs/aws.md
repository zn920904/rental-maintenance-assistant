# In AWS

Terraform describes it in two parts. `infra/base` stays and is billed by use: photos, accounts, images. `infra/app` is billed by the hour, about eight cents, so it is built to look at the app and deleted afterwards.

Needs Terraform, Docker, the AWS CLI and an account in `us-east-2`.

```bash
aws login --region us-east-2   # sign in, for some hours
pnpm cloud setup               # a bucket for the state of Terraform, then terraform init
pnpm cloud plan                # shows what would change in infra/base
pnpm cloud apply               # makes exactly these changes
pnpm cloud people              # creates Ada, Maya, Vic and the others as real accounts
pnpm cloud check               # tries the real storage and the real sign-in pages
pnpm cloud dev                 # the app on this computer, with the real sign-in and storage

pnpm cloud push                # builds the image and stores it
pnpm cloud plan-app            # shows what would be built in infra/app
pnpm cloud up                  # builds it, prepares the database, starts the app and tries it
pnpm cloud drill web 2         # stops one of two web servers and counts failed requests
pnpm cloud down                # deletes it and looks for leftovers
```

`terraform -chdir=infra/base test` and `terraform -chdir=infra/app test` check the rules without an AWS account. Passwords and ids are kept in `.data/cloud`, which is never committed.

What the drills measured is in the [design notes](design.md#drills).

## Budget alerts

```bash
BUDGET_EMAIL="$(git config guard.budgetEmail)" ./infra/account/budgets.sh create
BUDGET_EMAIL="$(git config guard.budgetEmail)" ./infra/account/budgets.sh check
```

Alerts are delayed by hours and do not stop spending. They are a warning, not a limit.
