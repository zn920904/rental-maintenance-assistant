# Rental Maintenance Assistant

A service that turns a tenant's repair request into one ticket with a severity, a deadline and a history.

**Status: early development.** The reporting API, the AI intake, photo readings, the ticket briefs and the report page for tenants work, but the AI parts have so far been tested only with a mock model and a fake Bedrock server. Tenants can book a visit, but the vendors and their calendar are demo data. Sign-in, cost responsibility, notifications and the pages for managers and vendors are not built yet. There is no access control, so do not deploy it publicly.

## What works today

- **Emergencies are decided by rules, not by a model.** Five safety questions and keywords detect gas, fire and electrical danger, flooding, missing heat in the heating season and a door that does not lock.
- **The model proposes, the rules decide.** The model turns a conversation into a question, a draft report or an emergency. It can raise an emergency but cannot set severity, deadlines or cost.
- **Reporting never depends on the model.** If the model is slow, down or gives an invalid answer, the tenant gets the plain form.
- **Each audience sees its own facts.** A vendor's brief is written from text without phone numbers, email addresses and access codes. They are removed before the model is called.
- **Prompts are reviewed like code.** Every prompt is a file in `tests/unit/prompts`, so a change shows up as a diff, and every answer names the prompt version behind it.
- **Values are checked, not trusted.** The prompt lists the same trades and rooms that the database accepts. The room the model writes is corrected to that list, or dropped if it contradicts the tenant.
- **The model looks things up instead of guessing.** It can search open and recent tickets of this home, sees only status and dates, and gets at most three steps.
- **The server keeps the conversation.** A retry returns the stored answer without paying for a second one, two open tabs cannot mix their answers, and an emergency never waits for either.
- **A photo loses its secrets before it is sent.** The browser turns it upright, makes it as small as the model sees it and drops the place, the time and the device. The server checks the stored file against a list of the few parts a picture needs, and deletes what fails.
- **A label is not trusted.** A serial number counts only if it matches an appliance registered for this home, and the tenant confirms the text before it becomes part of a report.
- **The report page has no dead ends.** It is a state machine, and every transition is listed in a [reviewed table](tests/unit/report-transitions.md), also those of the [visit](tests/unit/visit-transitions.md). A tenant can switch to the plain form at any time, and sending again never creates a second report.
- **Nobody is promised the same hour twice.** A tenant holds a time for five minutes and then confirms it. One row per vendor and time decides who gets it, and confirming twice gives the same visit.
- **8:00 means 8:00 at the home.** Times follow the clock of the home through daylight saving and holidays. A phone in another time zone shows its own time as an addition.
- **A tenant who leaves stops the model call.** The intake can stream its answer, and text is shown early only if the checked answer will show it too.
- **One problem, one ticket.** A retried request is stored once. A second report of the same problem is matched to the open ticket, even when two people send it at the same moment.
- **Deadlines are data.** Rules for California and Alabama sit next to company policy. The earliest one wins, and the ticket keeps a copy of the rule that was used.
- **Logs hold identifiers only**, never what a tenant wrote.

The reasons are in [docs/design.md](docs/design.md).

## Run it

Needs Node.js 22.13 or newer, pnpm and Docker.

```bash
corepack enable              # provides the pinned pnpm version
pnpm install                 # installs packages and turns on the git hooks
cp .env.example .env.local   # local settings, never committed
pnpm db:up                   # starts Postgres on port 5434
pnpm db:migrate              # creates the tables
pnpm db:seed                 # adds one demo home in California and one in Alabama, and three vendors
pnpm dev                     # http://localhost:3001
```

Open the report page of the demo home in Alabama: <http://localhost:3001/report/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb>

Or use the API directly:

```bash
curl -s localhost:3001/api/reports -H 'content-type: application/json' -d '{
  "unitId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "clientRequestId": "6f1d2a0e-7a53-4a0f-9d3e-2f6d0c1b7a11",
  "category": "plumbing",
  "description": "The kitchen tap drips",
  "safety": { "gas_smell": false, "flooding": false, "no_heat": false, "door_not_locking": false, "fire_or_electrical": false }
}'
```

Or describe it in your own words first:

```bash
CONVERSATION=$(curl -s localhost:3001/api/conversations -H 'content-type: application/json' -d '{
  "unitId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "safety": { "gas_smell": false, "flooding": false, "no_heat": false, "door_not_locking": false, "fire_or_electrical": false }
}' | sed 's/.*"id":"\([^"]*\)".*/\1/')

curl -s "localhost:3001/api/conversations/$CONVERSATION/turns" -H 'content-type: application/json' -d '{
  "clientMessageId": "0b0f3c52-6f0e-4b52-9a7e-3a3c1f1f2d01",
  "text": "The kitchen tap drips"
}'
```

The answers come from a mock model and start with `[mock]`. To use Claude on Amazon Bedrock, sign in with the AWS CLI and start the server with `AI_PROVIDER=bedrock pnpm dev`. Bedrock charges per token.

## API

| Method and path | Does | Answers |
|---|---|---|
| `GET /report/:unitId` | The report page for tenants (HTML) | 200, 404 |
| `POST /api/conversations` | Starts a conversation about one problem. Returns safety advice if an answer means danger | 201 |
| `GET /api/conversations/:id` | The conversation as the tenant saw it | 200 |
| `POST /api/conversations/:id/turns` | Stores a message and answers it with a `question`, `draft`, `emergency` or `form` | 200, 409 busy, superseded or closed |
| `POST /api/conversations/:id/turns/stream` | The same answer as Server-Sent Events: `partial` text, sometimes `reset`, then `final` | 200 |
| `POST /api/conversations/:id/photos` | Announces a photo and returns a link for exactly one upload | 201, 409, 422 |
| `PUT` to the upload link | The photo goes straight to the storage | 200, 403, 412 |
| `POST /api/conversations/:id/photos/:photoId/complete` | Checks what arrived. Only then does the photo count | 200, 409, 415, 422, 503 |
| `POST /api/conversations/:id/photos/:photoId/reading` | Reads the photo and proposes a text for the next message | 200, 409, 422, 503 |
| `GET /api/tickets/:id/photos` | The photos of a ticket, with links for five minutes (staff preview only) | 200, 403 |
| `POST /api/reports` | Reports a problem | 201 stored, 200 retry, 409 possible duplicate |
| `GET /api/tickets/:id` | Ticket with deadlines, reports and history | 200 |
| `GET /api/tickets/:id/visit` | The booked visit, or the times to choose from | 200 |
| `PUT /api/tickets/:id/visit/hold` | Holds one time for five minutes. Another one replaces it | 200, 409 taken, not on offer, already booked or closed |
| `POST /api/tickets/:id/visit` | Books the time that is held | 201 booked, 200 retry, 409 hold ended, already booked or closed |
| `GET /api/tickets/:id/visit/calendar` | The visit as a calendar file | 200, 404 |
| `GET /api/tickets/:id/brief?audience=manager` or `vendor` | Facts for this audience and a summary of all reports. Needs `STAFF_PREVIEW=true` until there is a sign-in | 200, 403 |
| `PATCH /api/tickets/:id` | Closes a ticket as `resolved` or `cancelled` | 200, 409 already closed |
| `GET /api/health` | Is the process alive? | 200 |
| `GET /api/status` | Can it reach the database? | 200, 503 |

After a 409 `possible_duplicate`, send the report again with `"sameAs"` set to an open ticket id, or to `"none"` for a different problem. Errors use RFC 9457 problem details.

## Tests

```bash
pnpm test            # all tests; uses a separate rental_test database
pnpm test:unit       # rules, HTTP code and the report page, no database
pnpm photos:clean    # deletes photos older than a day that no report used
pnpm test:mutation   # puts known mistakes into the code and expects a test to fail
```

After an intended prompt change, read the failing diff first. Then accept it with `pnpm vitest run --project unit -u` and commit the prompt file. The tables of transitions work the same way.

## Repository checks

The hooks check the commit identity, secrets, personal strings, lint and the commit message. A push also runs the type check and the unit tests.

Personal strings that must never be committed go one per line in `.git/info/denylist`. That file is local and is never part of a commit.

## AWS budget alerts

```bash
BUDGET_EMAIL="$(git config guard.budgetEmail)" ./infra/account/budgets.sh create
BUDGET_EMAIL="$(git config guard.budgetEmail)" ./infra/account/budgets.sh check
```

Alerts are delayed by hours and do not stop spending. They are a warning, not a limit.
