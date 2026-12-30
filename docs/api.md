# API

Every route except the first two and the last two needs a sign-in and answers 401 without one. For something that belongs to somebody else the answer is 404. For something that you know but may not do, it is 403.

| Method and path | Does | Answers |
|---|---|---|
| `GET /handoff?t=…` | Asks a tenant who comes from the resident portal to continue (HTML) | 200 |
| `POST /api/handoff` | The server of the portal gets a link for one tenant. HTTP Basic, user `portal` | 201, 401, 404, 422 |
| `GET /report/:unitId` | The report page for tenants (HTML) | 200, 404 |
| `POST /api/conversations` | Starts a conversation about one problem. Returns safety advice if an answer means danger | 201 |
| `GET /tickets/:id` | One repair, for tenants of the home and managers. The author of a conversation shares it here (HTML) | 200, 404 |
| `GET /conversations/:id` | A conversation to read, for its author and for managers who are allowed to (HTML) | 200, 404 |
| `GET /api/conversations/:id` | The conversation as the tenant saw it. A manager gets only who said what and when | 200 |
| `PUT /api/conversations/:id/share` | The author lets the managers read it for three days | 200, 403, 409 not reported or closed |
| `DELETE /api/conversations/:id/share` | Ends that at once | 204, 403 |
| `POST /api/conversations/:id/turns` | Stores a message and answers it with a `question`, `draft`, `emergency` or `form` | 200, 409 busy, superseded or closed |
| `POST /api/conversations/:id/turns/stream` | The same answer as Server-Sent Events: `partial` text, sometimes `reset`, then `final` | 200 |
| `POST /api/conversations/:id/photos` | Announces a photo and returns a link for exactly one upload | 201, 409, 422 |
| `PUT` to the upload link | The photo goes straight to the storage | 200, 403, 412 |
| `POST /api/conversations/:id/photos/:photoId/complete` | Checks what arrived. Only then does the photo count | 200, 409, 415, 422, 503 |
| `POST /api/conversations/:id/photos/:photoId/reading` | Reads the photo and proposes a text for the next message | 200, 409, 422, 503 |
| `GET /api/tickets/:id/photos` | The photos of a ticket, with links for five minutes. Managers, and vendors who took the job or have a booked visit, while the ticket is open | 200, 403 |
| `POST /api/reports` | Reports a problem | 201 stored, 200 retry, 409 possible duplicate |
| `GET /api/tickets/:id` | Ticket with deadlines, reports and history. Tenants read only their own words. Names the conversations that the caller may read | 200, 403 |
| `GET /api/tickets/:id/visit` | The booked visit, or the times to choose from | 200 |
| `PUT /api/tickets/:id/visit/hold` | Holds one time for five minutes. Another one replaces it | 200, 409 taken, not on offer, already booked or closed |
| `POST /api/tickets/:id/visit` | Books the time that is held | 201 booked, 200 retry, 409 hold ended, already booked or closed |
| `GET /api/tickets/:id/visit/calendar` | The visit as a calendar file | 200, 404 |
| `GET /api/tickets/:id/brief` | Facts and a summary of all reports. The account decides whether it is the brief for a manager or for a vendor | 200 |
| `PATCH /api/tickets/:id` | A manager closes a ticket as `resolved` or `cancelled` | 200, 403, 409 already closed |
| `POST /api/tickets/:id/dispatches` | A manager starts the search for a company. The same `clientRequestId` is the same search | 202 with `Location` and `Retry-After`, 403, 409 closed or already booked |
| `GET /api/tickets/:id/dispatches/:dispatchId` | `working`, `waiting`, `accepted`, `nobody`, `stopped` or `failed`, and every step so far | 200, 403 |
| `GET /api/offers` | The jobs that the vendor can take now, without the unit | 200 |
| `PUT /api/offers/:id/answer` | The vendor says `{"accept": true}` or `false` | 200, 409 the offer has ended |
| `GET /api/health` | Is the process alive? | 200 |
| `GET /api/status` | Can it reach the database? | 200, 503 |

After a 409 `possible_duplicate`, send the report again with `"sameAs"` set to an open ticket id, or to `"none"` for a different problem. Errors use RFC 9457 problem details.

## Try it

Start the app as the [README](../README.md#run-it) says. `dev:sign-in` prints the session cookie of one of the invented people:

```bash
ADA=$(pnpm -s dev:sign-in ada)

curl -s -b "$ADA" localhost:3001/api/reports -H 'content-type: application/json' -d '{
  "unitId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "clientRequestId": "6f1d2a0e-7a53-4a0f-9d3e-2f6d0c1b7a11",
  "category": "plumbing",
  "description": "The kitchen tap drips",
  "safety": { "gas_smell": false, "flooding": false, "no_heat": false, "door_not_locking": false, "fire_or_electrical": false }
}'
```

Or describe it in your own words first:

```bash
CONVERSATION=$(curl -s -b "$ADA" localhost:3001/api/conversations -H 'content-type: application/json' -d '{
  "unitId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "safety": { "gas_smell": false, "flooding": false, "no_heat": false, "door_not_locking": false, "fire_or_electrical": false }
}' | sed 's/.*"id":"\([^"]*\)".*/\1/')

curl -s -b "$ADA" "localhost:3001/api/conversations/$CONVERSATION/turns" -H 'content-type: application/json' -d '{
  "clientMessageId": "0b0f3c52-6f0e-4b52-9a7e-3a3c1f1f2d01",
  "text": "The kitchen tap drips"
}'
```

## Real identity providers

Any two OpenID Connect providers work: one for tenants, one for staff. Set `TENANTS_ISSUER`, `TENANTS_CLIENT_ID`, `TENANTS_CLIENT_SECRET` and the same three for `STAFF_`, and register these addresses with them:

- `https://<your app>/api/auth/callback/tenants`
- `https://<your app>/api/auth/callback/staff`

`STAFF_ROLE_CLAIM` names the claim that holds `manager` or `vendor`. Outside development the server does not start without these settings.

## Links from a resident portal

In development, a script plays the server of the portal and prints the link that it would open:

```bash
pnpm -s portal:link ada bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb
```

A real portal sends `{"subject": "...", "name": "...", "unitId": "..."}` to `POST /api/handoff`, with the user `portal` and `PORTAL_SECRET` as the password. The subject must be the one that the identity provider for tenants uses, so that both ways lead to the same person. Outside development there are no links until `PORTAL_SECRET` is set.
