# Rental Maintenance Assistant

A service that turns a tenant's message and photos into a triaged work order and a booked vendor visit.

**Status: design stage.** The repository currently holds the design, repository checks and AWS budget alerts. The application is not implemented yet.

- A tenant reports a problem with text and photos.
- Emergencies (gas smell, flooding, no heat in winter, broken entry lock) are handled by server rules before any model call.
- A model extracts facts from everything else. Server rules decide who pays, how fast the response must be and who is allowed to see what.
- The property manager supervises, and the vendor receives a scheduled job.

See [docs/design.md](docs/design.md).

## Repository checks

```bash
git config core.hooksPath .githooks   # run the checks on every commit
./scripts/check-repo.sh               # run them by hand
```

Personal strings that must never be committed go one per line in `.git/info/denylist`. That file is local and is never part of a commit.

## AWS budget alerts

```bash
BUDGET_EMAIL="$(git config guard.budgetEmail)" ./infra/account/budgets.sh create
BUDGET_EMAIL="$(git config guard.budgetEmail)" ./infra/account/budgets.sh check
```

Alerts are delayed by hours and do not stop spending. They are a warning, not a limit.
