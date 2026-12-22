# Design

Status: proposed. Nothing in this document is implemented yet.

## Roles

| Role | Goal | Uses |
|---|---|---|
| Tenant | Get the problem fixed; know when someone is coming | Mobile web |
| Property manager | Meet deadlines, control cost, settle disputes | Web console |
| Vendor | Know what to fix, where and when | Mobile web |

## One request, end to end

| # | Step | Layers |
|---|---|---|
| 1 | The tenant opens the app from the resident portal. A single-use code is exchanged for a session; the URL carries no personal data. | frontend, identity, fast state |
| 2 | The tenant answers four yes/no safety questions, then describes the problem. | frontend |
| 3 | Emergency rules run on the answers and the text. A match skips the model: show safety instructions, open an emergency work order, page the manager. | app data, integration |
| 4 | Photos upload to a private quarantine bucket. A worker re-encodes them without metadata and only then makes them readable. | files, integration |
| 5 | The server loads the unit, its appliances and warranty dates. | system of record, app data |
| 6 | The model reads the text and clean photos, and returns structured facts: category, component, visible cause, missing information. | AI |
| 7 | The server looks for an open issue on the same unit. A repeat report is attached to it instead of creating a second one. | app data |
| 8 | Rules decide cost responsibility and response deadlines from the facts. | app data |
| 9 | The tenant confirms the summary. The work order is created with an idempotency key. | app data, system of record |
| 10 | A vendor with the right trade is offered; the tenant picks a slot, held briefly while they confirm. | fast state, app data |
| 11 | Events notify all three parties. A scheduled check escalates anything about to miss a deadline. | integration |
| 12 | Every step is logged and measured: latency, tokens, cost, rule outcomes, missed deadlines. | observability, cloud |

## Emergency rules

- They run **before** the model and work when the model is unavailable.
- The safety questions are the primary signal, because keyword matching misses paraphrases, other languages and photo-only reports. Keywords are a second signal.
- The rules prefer false alarms. The model may raise the severity later but can never lower it.

| Trigger | First response |
|---|---|
| Gas smell | Leave the unit, do not use switches or flames, call the gas utility or emergency services from outside |
| Flooding | Shut off the water if it is safe; stay away from water near electricity |
| No heat | Emergency only inside the heating season configured for the jurisdiction |
| Entry door does not lock | Same-day lock vendor |

## Cost responsibility

The model reports evidence. Rules written as data make the decision, and the rule version is stored with it.

| Order | Condition | Outcome |
|---|---|---|
| 1 | Evidence is missing or contradictory | `NEEDS_REVIEW` |
| 2 | Appliance under warranty and cause not excluded | `WARRANTY` |
| 3 | Evidence of tenant damage | `TENANT_PROPOSED` |
| 4 | Normal wear | `OWNER` |

- A tenant is never charged automatically: `TENANT_PROPOSED` needs a manager's decision with a recorded reason.
- Undecided cost never delays the repair.

## Response deadlines

- The clock starts when the tenant reports the problem, not when triage finishes.
- Deadlines come from a rule table keyed by jurisdiction, category and severity, with a source link and an effective date. The row used is copied onto the work order, so later rule changes do not rewrite history.
- Where the law gives only "a reasonable time", the row is marked as company policy, not as a legal limit.
- Escalation is an idempotent state change (`due_soon`, `overdue`), so a repeated scheduler event cannot page twice.

## Who can see what

| Data | Tenant | Manager | Vendor |
|---|---|---|---|
| Work orders | Own unit | Managed properties | Assigned jobs only |
| Tenant contact details | Own | Yes | Masked relay, while the job is active |
| Unit address and access notes | Own | Yes | While the job is active |
| Photos | Own | Yes | Photos attached to the job |
| Cost decision | Final result and reason | Full evidence | No |
| Vendor price | No | Yes | Own |
| Internal notes | No | Yes | No |

Queries are scoped by role in one data-access layer, and responses are built from an allow-list per role. A record outside the caller's scope returns 404, so its existence is not revealed.

## Photo privacy

- Re-encode every image and drop all metadata, including EXIF and GPS. Check file type by content, not extension.
- The original is deleted after successful processing. Unprocessed files expire automatically.
- Only clean images reach the model, managers or vendors, through short-lived URLs.
- Faces, documents and screens can still appear in a clean image. Flag them for blurring before a vendor sees the photo.
- Logs hold media IDs, never image content or message text.

## No double dispatch

Three separate cases:

1. **Same submission sent twice** (double tap, retry): unique idempotency key.
2. **Same problem reported again**, perhaps by a roommate: match unit, category and location against open issues. Uncertain matches are shown to the tenant or manager, not merged silently.
3. **Two dispatchers at once**: a partial unique index allows one active assignment per work order.

A repeat report can raise the severity of an open issue. De-duplication never hides an emergency.

## Data ownership

| Data | Source of truth | Copies |
|---|---|---|
| Conversations, photo metadata, submission attempts | Postgres | none |
| Rule tables and decisions | Repository (rules), Postgres (decisions) | Work order holds the outcome |
| Units, tenants, appliances, work orders | Salesforce | Postgres: IDs and the fields needed for scoping |
| Appointments and slot assignments | Postgres | Salesforce: confirmed time |
| Photos | S3 | none |
| Slot holds, rate limits, cache | Redis | rebuildable |

## Production rules

1. **The model reports, the server decides.** A persuasive message must not turn tenant damage into normal wear.
2. **A 200 is not always success.** A work order counts as created only after the response body has been checked.
3. **Never blindly retry an unsafe write.** After a timeout, look up the idempotency key before creating again, or two plumbers arrive.
4. **No personal data in URLs.** A link sent to a vendor must not contain a tenant's name, address or phone number.
5. **Test the alarms.** Force a missed deadline in a test environment and confirm the manager is paged.
