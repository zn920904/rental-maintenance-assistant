# Rental Maintenance Assistant

A tenant reports a problem at home. The app checks for danger, asks what is missing, turns the answers into one ticket with a deadline, and finds a company that takes the job. An AI model helps with words and photos. Rules decide what is an emergency.

[![checks](https://github.com/zn920904/rental-maintenance-assistant/actions/workflows/checks.yml/badge.svg)](https://github.com/zn920904/rental-maintenance-assistant/actions/workflows/checks.yml)

![38-second demo: a flood is reported while the worker is stopped, and a new worker still finds a plumber](https://github.com/user-attachments/assets/f3c67b74-6d16-43b0-9438-7ad321d53f84)

*38-second demo, on a laptop with the mock model. The worker is stopped before the report is sent, and a new one takes the job from the database. Waiting is cut out.*

**Status:** a personal project that works from end to end, on a laptop and in AWS. The people, homes and companies are invented. The AWS environment is built for a demonstration and deleted afterwards, so there is no public address.

## How it is built

```mermaid
flowchart LR
  browser((Browser)) -->|HTTPS| cloudfront[CloudFront] --> lb[Internal load balancer] --> web[Web<br/>Next.js on ECS Fargate]
  browser -->|sign-in| cognito[Cognito<br/>tenants and staff]
  browser -->|photos, signed links| s3[(S3)]
  web -->|tickets, steps, mail to send| db[(Postgres on RDS)]
  worker[Worker<br/>ECS Fargate] -->|takes one step at a time| db
  web --> claude[Claude API]
  worker --> claude
  worker --> mail[Mail]
```

TypeScript, Next.js, React, Postgres with Drizzle, Claude through the AI SDK, Terraform, Docker, GitHub Actions.

## An emergency, step by step

```mermaid
sequenceDiagram
  actor Tenant
  participant Web
  participant DB as Postgres
  participant Worker
  actor Company
  Tenant->>Web: water is flooding the home
  Note over Web: rules decide,<br/>no model is asked
  Web->>DB: ticket + search, one transaction
  Web-->>Tenant: safety advice and deadlines
  Worker->>DB: take the next step, with a lease
  Note over Worker: Claude writes a summary.<br/>If it fails, the job is<br/>offered all the same
  Worker->>DB: offer + mail, one transaction
  Worker->>Company: mail
  Company->>Web: accept
  Web->>DB: only one yes can count
```

## Decisions worth a look

| Problem | Answer |
|---|---|
| A model can be wrong, slow or fooled | Rules check for danger before every model call. The model has no field for severity, deadline or cost. If it fails, the tenant gets a plain form |
| A server can stop in the middle of a search that takes hours | Every step is a row in Postgres. A worker takes it with `FOR UPDATE SKIP LOCKED` and a lease, and when it dies, another one goes on |
| Mail can be lost, or report something that did not happen | It is written down in the transaction of what it reports, and sent later, at least once and with the same id |
| Two people report the same leak, two companies say yes | Reports join one ticket, and only one yes counts. The tests run these at the same moment against a real Postgres |
| Photos show more than the leak | The browser removes place, time and device. The server checks what arrived before anybody can see it |
| Each person may see something else | One table of rights, and tests that call every route as a stranger |

The reasons, and what is known to be missing, are in the [design notes](docs/design.md).

## Measured

- **922 tests**, 258 of them with a real Postgres. Every push also builds the container image and checks the Terraform rules.
- **One web server, stopped on purpose:** the app was away for 56 seconds.
- **Two web servers, one stopped:** none of 117 requests failed.
- **The only worker, stopped:** a new one ran after 44 seconds.

Each drill ran once in AWS, with one request per second. The [design notes](docs/design.md#drills) say what that does not show.

## Run it

Needs Node.js 22.13 or newer, pnpm and Docker. No account and no key: a mock model answers, and mail stays on the computer.

```bash
corepack enable              # provides the pinned pnpm version
pnpm install                 # installs packages and turns on the git hooks
cp .env.example .env.local   # local settings, never committed
pnpm db:up                   # starts Postgres on port 5434
pnpm db:migrate              # creates the tables
pnpm db:seed                 # adds one demo home in California and one in Alabama, three vendors, and who belongs to them
pnpm dev                     # http://localhost:3001
pnpm worker                  # in a second terminal: looks for companies and sends mail
```

Open <http://localhost:3001> and choose "I am a tenant". In development, signing in means picking one of these invented people:

| Name | Who |
|---|---|
| Ada, Cleo | Roommates in Magnolia Court, unit 7 (Alabama) |
| Bo | Tenant of Bayview Flats, unit 2B (California) |
| Maya, Omar | Managers of Magnolia Court and of Bayview Flats |
| Vic | Plumber. Sees jobs on offer to his company, and photos and brief of those it took or is booked for, while they are open |
| Nia | Staff without a role |

To see an emergency, sign in as Ada, report a problem and answer "Is water flooding the home?" with yes. In a private window, sign in as Vic and accept the job. The mail to his company is on <http://localhost:8025>.

## Not done

- Who pays for a repair is not decided by the app.
- Late repairs are not escalated.
- The companies and their calendars are demo data.
- How often the model picks the right category has not been measured.

## More

| | |
|---|---|
| [What works today](docs/features.md) | Every feature, in one sentence each |
| [Design notes](docs/design.md) | Decisions, reasons and known limits |
| [API](docs/api.md) | All routes, examples, sign-in providers |
| [Development](docs/development.md) | Real models, tests, hooks, container image |
| [In AWS](docs/aws.md) | Build it, try it, measure it, delete it |
