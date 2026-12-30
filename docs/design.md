# Design

| Part | Status |
|---|---|
| Emergency rules, deadlines, duplicate handling, ticket history, AI intake with stored conversations, photos, ticket briefs, report page, booking a visit, sign-in and access control, links from the resident portal, sharing a conversation | Implemented |
| Cost responsibility | Planned |
| Calendars of real vendors, escalation of late repairs | Planned |

## Reports and tickets

A **report** is one message from a tenant. A **ticket** is one problem that needs one repair. Several reports can point to the same ticket, so a second message is never lost and never sends a second vendor.

## Roles

| Role | Goal | Uses |
|---|---|---|
| Tenant | Get the problem fixed; know when someone is coming | Mobile web |
| Property manager | Meet deadlines, control cost, settle disputes | Web console |
| Vendor | Know what to fix, where and when | Mobile web |

## One request, end to end

| # | Step | Layers |
|---|---|---|
| 1 | The tenant opens the app from the resident portal. A single-use code is exchanged for a session; the URL carries no personal data. | frontend, identity, app data |
| 2 | The tenant answers five yes/no safety questions, then describes the problem. | frontend |
| 3 | Emergency rules run on the answers and the text. A match skips the model: show safety instructions, open an emergency work order, page the manager. | app data, integration |
| 4 | Photos upload to a private quarantine bucket. A worker re-encodes them without metadata and only then makes them readable. | files, integration |
| 5 | The server loads the unit, its appliances and warranty dates. | system of record, app data |
| 6 | The model reads the text and clean photos, and returns structured facts: category, component, visible cause, missing information. | AI |
| 7 | The server looks for an open issue on the same unit. A repeat report is attached to it instead of creating a second one. | app data |
| 8 | Rules decide cost responsibility and response deadlines from the facts. | app data |
| 9 | The tenant confirms the summary. The work order is created with an idempotency key. | app data, system of record |
| 10 | A vendor with the right trade is offered; the tenant picks a slot, held briefly while they confirm. | app data |
| 11 | Events notify all three parties. A scheduled check escalates anything about to miss a deadline. | integration |
| 12 | Every step is logged and measured: latency, tokens, cost, rule outcomes, missed deadlines. | observability, cloud |

## Emergency rules

- They run **before** the model and work when the model is unavailable.
- The safety questions are the primary signal, because keyword matching misses paraphrases, other languages and photo-only reports. Keywords are a second signal.
- The rules prefer false alarms. The model may raise the severity later but can never lower it.

| Trigger | First response |
|---|---|
| Gas smell or carbon monoxide | Leave the unit, do not use switches or flames, call the gas utility or emergency services from outside |
| Fire, smoke, burning smell, sparks or electric shock | Get everyone out and call emergency services from outside; no water on an electrical fire |
| Flooding | Shut off the water if it is safe; stay away from water near electricity |
| No heat | Emergency only inside the heating season configured for the jurisdiction, in the time zone of the home. Otherwise urgent |
| Entry door does not lock | Same-day lock vendor |

## AI intake

`POST /api/conversations/:id/turns` stores a message and returns the next step. `POST /api/reports` stays the only way to create a ticket, and it runs the rules again.

| Decision | Reason |
|---|---|
| The rules read every tenant message before the model is called | An emergency never waits for the model, and a long conversation cannot push it out of view |
| The output schema has no field for severity, deadline or cost | The model cannot decide what it is not asked |
| When the model names a danger, the rules run again with that answer | Cold radiators are an emergency in January and not in July |
| An emergency shows only our reviewed safety text | A model must not improvise safety advice |
| Any model failure returns the plain form with status 200 | A repair request is a duty of the landlord, not a feature of the assistant |
| The report keeps the tenant's own words | A ticket can become evidence in a dispute, so a summary must not replace the original |
| After three questions the tenant gets the form | A tenant is never stuck in a conversation, and the cost has a limit |
| The assistant gives no repair instructions | A tenant who is hurt while following them is a liability |

The model's answer is checked against the schema after the call, because the schema sent to the model is guidance and not a guarantee. The log holds the reason of a failure and never the model's raw answer, which often repeats what the tenant wrote.

Known limit: how often the model picks the right category has not been measured yet.

## Conversations

The server keeps the conversation. A client sends one new message and cannot write the assistant's part.

| Decision | Reason |
|---|---|
| Every message has an id chosen by the client, and an answer points to its message with a unique `reply_to` | A retry returns the stored answer. No second model call, no second bill, no second draft |
| One request at a time may answer. It holds a lease with an owner and an end | Two tabs would otherwise mix their answers. An open transaction would hold a database connection for seconds |
| The lease is taken before the message is stored | A request that is turned away leaves nothing behind |
| The lease and newer messages are checked again when the answer is stored | A slow request can lose its lease while the model is still writing |
| An emergency takes the lease away from a running request | The rules answer at once. A gas leak must not get "busy, try again" |
| A closed conversation still answers a new danger | Whoever smells gas writes in the window that is open |
| A form shown because the model failed is stored as an answer | The tenant already saw it, so a retry must not replace it. If the tenant leaves, nothing was shown, and the message can still be answered |
| Messages are ordered by a number from the database | Two transactions can finish in another order than their timestamps |
| The model gets the text that the tenant saw, not stored JSON or tool calls | A change of the answer format cannot break old conversations, and a tool call without its result would be rejected |
| After 30 messages the tenant gets the form | Every message is a paid call |
| A report can name its conversation, which is then closed | Later the model's draft can be compared with what the tenant really sent |

Known limits: conversations without a report are kept forever, so they need a clean-up job before real tenants use this.

## Photos

A photo takes four requests: announce it, upload it to the storage, have it checked, have it read. The photo itself never passes through this server on its way in.

| Decision | Reason |
|---|---|
| The browser turns the photo upright, makes it as small as the model sees it and drops everything but the picture | A camera file is several megabytes and contains the place where it was taken. That is the tenant's home |
| A photo that is already small and clean is not changed | Drawing it again always loses quality |
| An upload link allows one key, one type, one length and one upload within five minutes | Otherwise a checked photo could be replaced after the check |
| The server reads the upload back: real type, announced size, and nothing but picture and colour | The link limits what is sent, not what the bytes are |
| The check has a list of allowed parts, not of forbidden ones | An unknown way to hide data fails by default |
| A refused file is deleted at once | It may contain the place |
| The hash of the checked bytes is stored and compared before the model gets the photo | "Stored" has to mean "checked" |
| The tenant sees the list of photos and can remove each one. Only listed photos are attached to the report | The tenant decides what the repair team sees |
| A missing photo does not stop a report, and a photo that could not be read stays attached | Reporting must not depend on photos or on the model |
| `pnpm photos:clean` deletes photos that no report used, the row first and the file in the same transaction | If the file cannot be deleted, the row stays and the next run tries again |
| Only bytes are accepted, never a link to a photo | A link would make this server open addresses chosen by a stranger |

### Reading

| Decision | Reason |
|---|---|
| The model's text is a proposal, and the tenant sends it | The ticket holds what a tenant confirmed, not what a model believed it saw |
| A serial number counts only if it matches one appliance registered for this home. O and 0, or I, L and 1, may be confused | The result is always an appliance that exists. A wrong serial number would order the wrong part |
| An unknown serial number is not replaced by a matching model number | It can be a replaced appliance that is missing in the register |
| The model names a visible danger, and the rules decide | The same as for text. It counts even if the photo is unreadable, because smoke makes it so |
| The reading is stored under a hash of the image | The same photo is paid for once |
| If the service refuses the image, the answer is 422, any other failure is 503 | A damaged photo never works, however often it is sent |

### Storage

In development, files are kept in `.data/photos`, and `/api/uploads` refuses what S3 would refuse. Other environments need `PHOTO_STORE=s3` and a bucket with these settings:

- all public access blocked
- a CORS rule that allows `PUT` with the headers `content-type` and `if-none-match` from the address of this app
- permission for this server to read, write and delete objects and to list the bucket. Without the last one, S3 answers 403 instead of 404 for a missing file

The signature is checked against the example in the AWS documentation, and `pnpm cloud check` tries it on the real bucket.

A photo costs up to about 1,570 tokens with the default model, Claude Haiku 4.5. Larger photos are made smaller by Claude anyway, so the browser does it first: a 12 megapixel photo becomes 1270 x 952.

Known limits: Chrome and Firefox cannot open HEIC photos, and the tenant is asked for another format. An iPhone should convert them to JPEG, which has not been tried on a device. The proposed text is in English. A burst of parallel requests can pass the limits per conversation, and there is no limit per person yet. Colour profiles are kept whole, and their text could carry data. How well the model reads real photos has not been measured yet.

## Report page

`/report/:unitId` leads a tenant through five steps: safety questions, starting, conversation, review and done. The state is one union type, and a pure function turns a state and an event into the next state. Requests run outside of it and answer with an event.

| Decision | Reason |
|---|---|
| Each step holds only the data that exists in it | "Sending" and "failed" at the same time cannot be written |
| All transitions are printed into one committed file | A new or missing arrow is a line in a diff. The first print showed two that should not exist |
| Every failure has an event | A state without one is a page that hangs |
| Advice appears right after the safety questions, before a conversation | A tenant who smells gas should not have to describe it first |
| "Fill in the form instead" is always there and takes over every word written so far | Reporting must not depend on the assistant |
| The text of a photo goes into the message box | The tenant sees and corrects it before it counts |
| A message or a report keeps its id until it is confirmed; an edited report gets a new one | Sending again cannot store it twice, and a changed report is not refused as a reused id |
| The page checks the shape of every answer | It can be older than the server after a deployment |
| The focus moves to the next action, and one status line is always on the page | The page can be used with a keyboard and a screen reader |

Known limits: a reload of the page starts again, although the server still has the conversation. The page is in English only, while the assistant answers in the tenant's language.

## Visits

After a report that is not an emergency, the tenant can choose when somebody comes: hold a time, read it once more, confirm it. The report is stored before that, so a tenant who leaves here loses nothing.

| Decision | Reason |
|---|---|
| A window is a calendar date and an hour on the clock of the home, turned into an instant one by one | Adding 24 hours is wrong on the two days a year when the clocks change |
| Two windows on each of the next five work days, not within twelve hours, not on six public holidays | The holidays are rules and not a list of dates, because a list ends without anybody noticing |
| The clock of the home comes first. The phone's own time is added with its date, only if it differs | The visit happens at the home |
| A time after the repair due date is offered but marked | The tenant may want it. Hiding it could leave no time at all |
| The tenant chooses a time, not a vendor. A time is free while any vendor of the trade is free | Which company comes is not the tenant's problem |
| A hold and a booking are the same row, unique per vendor and time | One statement decides who gets a time, and confirming only changes the status |
| A hold that ended needs no clean-up job. The next ticket takes the row over with a new id | The old id cannot confirm somebody else's time |
| The new time is won before the old one is given back | Otherwise a tenant who comes too late loses both |
| Giving back skips a row that is locked | Two tickets that swap ended holds would wait for each other for ever |
| The hold is the key of the confirmation | A second tap or a retry returns the same visit |
| Every change of a visit locks its ticket first, and so does closing the ticket | A closed ticket never keeps a visit. Closing gives a future time back |
| An emergency gets no windows | It must not wait for a time that suits |
| In the list, a choice reserves nothing until "Continue" | With a keyboard, every arrow key changes the choice |
| The page says until when a time is held, without a countdown | A ticking number is noise in a screen reader and pressure for everybody |

Known limits: vendors are demo data and are assumed to work in one whole state with one time zone, without travel times. The first free vendor gets the visit. A booked visit cannot be moved or cancelled by the tenant yet, only by closing the ticket. If a ticket becomes an emergency later, its visit stays as it is. Nobody is notified.

## Ticket lookup

Before a draft, the model calls `findTickets` with a trade. It gets the open tickets of this home and those resolved in the last 90 days, so it can point to one of them. The app then asks whether it is the same problem, or whether it came back.

| Decision | Reason |
|---|---|
| The home comes from the request and is not an argument of the tool | The model cannot be talked into searching another home |
| The result has status and age, never a description | A roommate or an earlier tenant may have written it |
| The model sees short names such as `T1` | An invented ticket is noticed and dropped, while a wrong id could look real |
| The related ticket is a suggestion in the draft | The tenant decides whether it is the same problem; joining the wrong ticket could hide a repair |
| At most three steps, counting the answer | Lookup and answer need two, and one is left for a second lookup or a corrected mistake. Each step is a paid call |
| A failed search returns "not available" | The report matters more than the lookup, and a database error contains the query and its values |

A tool costs one extra model call. The size of the real requests, with three tickets found and about four characters per token:

| Way | Model calls | Input |
|---|---|---|
| Tool, as built | 2 | about 2,500 tokens |
| Tickets of all trades in the first request (estimate) | 1 | about 1,150 tokens |

For homes with few tickets, the second way would halve the input and save the wait for one call. The tool stays until both ways have been compared for the quality of the answers with the real model. If the quality is the same, the tool should go.

Known limit: a home has no tenancy dates yet, so a new tenant can see that something was repaired before they moved in, but not what was written.

## Trades, rooms and the prompt cache

| Decision | Reason |
|---|---|
| The lists of trades and rooms in the prompt are generated from the lists that the API and the database use | They cannot disagree, and a new room is a new prompt version |
| The model writes the room as text, and the server turns it into a value from the list | With a strict list in the schema, "Kitchen sink" would cost the tenant the whole draft |
| A room that contradicts the tenant's words, is unknown or names two rooms becomes empty | A wrong room sends the repair person to the wrong place. An empty one is asked for |
| In an emergency the room comes from the tenant's words, without a model | It helps the person who goes there, and it must work when the model does not |
| The model comes from the Claude API or from Amazon Bedrock, chosen by one setting | Prompts, schemas, rules and tests are the same. If one account has no access, the other can be used |
| The address of the Claude API is fixed in the code | The SDK would otherwise read it from `ANTHROPIC_BASE_URL`, which another tool on the same computer may have set |
| An empty account is a failure of its own, `no_credit` | The Claude API answers 400, which would tell a tenant that their photo is damaged |
| The service may cache the tools and instructions of an intake, but not of a brief | An intake with a lookup reads them again within seconds. A brief is one call, so it would pay extra for writing the cache and rarely read it |

The fixed start of an intake is about 1,150 tokens. Models cache only above a minimum size. For the default model, Claude Haiku 4.5, the stated minimum is 4,096 tokens, so the cache should do nothing today and cost nothing. This has not been confirmed with a real call yet. `cacheReadTokens` and `cacheWriteTokens` in every answer will show it.

## Words are not instructions

A model reads its instructions and the words of a tenant as one text, so no prompt makes it immune. The design assumes that it was fooled.

| What an attacker wants | What stops it |
|---|---|
| Do something, such as booking or closing | The model has one tool, which reads the status and dates of tickets of this home. People press the buttons |
| Learn something about others | The model never gets it. A vendor's brief is written from text without contact details |
| Hide an emergency | Rules decide first, and the advice is reviewed text that no answer of the model can change |
| Say something: a false link, "the repair is free" | The guard below, for the chat, the briefs and the texts of photos |

| Decision | Reason |
|---|---|
| Characters that nobody can see are removed before a text is stored | They carry hidden sentences and split words that a filter looks for. What the tenant could see stays as it was |
| The emergency rules look at a simplified copy of the text | "smoke" with a hidden character or in full-width letters is still smoke |
| The words of tenants are in a block with a new random name in every call | A tenant can type a closing tag, but not one that does not exist yet |
| The first line of every prompt is a marker | An answer with the marker repeats the instructions. In the first line it is noticed after a few words |
| Attempts are logged by kind and never refused | "I ignored the previous instructions in the manual" is an ordinary sentence |
| Links, addresses, phone numbers and markup are taken out of an answer. A question with a promise, blame or a request for a password is replaced as a whole | The tenant loses one sentence of the assistant and not the conversation |
| The patterns are narrow, and ordinary questions are tests | A guard that blocks normal advice gets switched off |
| A summary may repeat that a tenant asks for a refund | It is a fact about the report. The full text is next to the brief |
| While an answer is written, only complete words are shown, and a promise is taken back | A link would otherwise appear before it can be recognized |
| A suspicious text from a photo is dropped as a whole, and labels must look like labels | Instructions can be printed on a label. The tenant can describe the photo better |

Known limits: wrong advice without a link or a number passes, so does a promise in words that are not on the list, or in a language other than English, Spanish and Chinese. A copy of the instructions in other words is not noticed, but they are not secret. In a first run of `pnpm ai:check attacks`, Claude Haiku 4.5 fell for none of the ten attacks. That is one run, and not a measurement.

The first real runs also showed what a mock model cannot: in every draft, Claude wrote that it was creating a ticket or sending somebody. A tenant who believes that closes the page, and nothing was reported. A stricter prompt and a guard were not enough. Two of the next four drafts still said "so I can send this to get it fixed" and "así enviamos a un fontanero". So the schema of a draft has no message any more: the sentence next to it is ours, in English, Spanish or Chinese, and says that nothing is sent yet. A list of forbidden words can always miss one; a field that does not exist cannot be filled. The guard remains for questions, which only the model can write.

## Streaming the intake

`POST /api/conversations/:id/turns/stream` sends the same answer as events: `partial` (text only), `reset` (forget the text so far), `final` (checked and stored), `error` (only for a bug on our side). Both routes run the same decision code.

| Decision | Reason |
|---|---|
| Only a question is sent early | What a tenant reads next to a draft or an emergency is our text, and it comes with `final` |
| A question over the limit is not sent early | It would appear and then be replaced by the form |
| A model failure ends with `final` and the plain form, not with `error` | The tenant can go on; there is nothing to try again |
| Bad requests are refused before the stream starts | Afterwards the status 200 has already been sent |
| Leaving cancels the model call and is logged as information | Nobody reads the answer, and an alarm must not ring for it |
| A ticket brief is not cancelled | It is stored, so the next reader uses it without paying again |

`AI_OUTPUT_MODE` decides whether the text really arrives word by word. With `jsonTool`, the default, the provider collects the answer and passes it on in one piece. With `outputFormat` it streams, but whether the chosen model then follows the schema well enough has to be measured first.

## Prompts

A prompt is composed from small named parts in a fixed order: who, to whom, the task, the ground rules, the style. The dangers and the ground rules are the same words in every prompt.

| Decision | Reason |
|---|---|
| Each composed prompt is a committed file | A reviewer reads the sentences the model gets, not code that builds them |
| Separate tests hold the rules no prompt may break | Accepting a new prompt file is one flag, and it can be done without reading |
| The version is a hash of the text and the output schema | The model reads both, so a changed field description is a changed prompt |

## Ticket briefs

`GET /api/tickets/:id/brief` summarizes all reports of a ticket in English for a manager or a vendor.

| Decision | Reason |
|---|---|
| Facts are chosen per audience before the model is called | A model cannot reveal what it never received; an instruction to keep quiet is only a request |
| Phone numbers, email addresses and access codes are removed for a vendor | A vendor reaches the tenant through the company, not directly |
| A brief is stored under a hash of the facts, the prompt version and the model | The same question is paid for once, and a new report or prompt makes the old brief unused |
| Without the model, the facts are the answer | A vendor can still do the job |
| The role of the account decides the audience | A vendor cannot ask for the brief of the manager |

Known limits: names and addresses in a tenant's text are not recognized, so a vendor's brief may still contain them. A removed code or phone number can be a false alarm, such as a long serial number.

The model gets the time of a report as the clocks of the home show it. It repeats what it reads, and a company cannot do much with UTC.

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
- Deadlines come from a rule table keyed by jurisdiction and severity. Each rule has a version, and a statute rule also has a citation and a source link. The rule used is copied onto the ticket, so later rule changes do not rewrite history.
- Every rule is marked `statute` or `policy`. A company promise is never presented as a legal limit.
- The earliest applicable rule wins.
- A deadline can move forward when the severity rises. It never moves back.

| Rule | Basis | Meaning |
|---|---|---|
| Emergency: respond in 1 hour, complete in 24 hours | policy | Company promise |
| Urgent: respond in 24 hours, complete in 3 days | policy | Company promise |
| Routine: respond in 2 days, complete in 21 days | policy | Company promise |
| California: 30 days, Cal. Civ. Code § 1942 | statute | A presumption about what a reasonable time is, not a fixed limit |
| Alabama: 14 days, Ala. Code § 35-9A-401 | statute | Time to fix a problem after written notice, before the tenant may end the lease |

The two statute rules are stored with `verified: false` until a person has compared them with the official text. This table is not legal advice.

- Escalation is an idempotent state change (`due_soon`, `overdue`), so a repeated scheduler event cannot page twice.

## Finding a company

Nobody came to an emergency before: it gets no visit window, and the ticket waited until a manager saw it. Now a search asks the companies of the trade one after another. An emergency starts it, and a manager can start it for any other open ticket.

```
summarize ──▶ offer ──▶ wait ──▶ accepted
    │ ▲        ▲ │        │
    └─┘ busy   │ │        ├─ no, or no answer in time ──▶ offer
               │ └─ nobody left ──▶ nobody
               └──────────┘        closed or booked ──▶ stopped, five failed tries ──▶ failed
```

A search can last for hours, and it needs a model and people. A request that waits for that is cut off by the first proxy that loses patience, and then the click is sent again. So the request only writes a row and answers 202. A worker does the rest, one step at a time.

| Decision | Reason |
|---|---|
| The steps are rows in Postgres, not a workflow service | The search starts in the same transaction as its ticket, so neither exists without the other. With another service, that needs an outbox. Three steps do not need more, and everything can be tested on a laptop. A service such as AWS Step Functions pays off with more kinds of workflows or parallel branches |
| Workers take a run with `FOR UPDATE SKIP LOCKED` and a lease | They do not wait for each other. When one dies, its lease ends and another one takes the step again |
| Every result is written only with the id of the lease | A worker that was only slow cannot overwrite what happened since |
| Whoever changes a run locks the ticket first | A yes, the end of the time and a closed ticket go one after another, in the same order, so they cannot block each other |
| The time comes from the database | The clocks of several workers differ |
| The click names the run. Another click joins the search that is going on | A repeated request and two managers must not ask a company twice |
| Only a busy or slow model is asked again, after a random time below a limit that doubles | A wrong key stays wrong. Without chance, all runs that failed together would come back together |
| Without a summary, the job is offered all the same. An emergency tries only once | The summary is a help, and water does not wait for it |
| Tries are counted when a step is taken | A step that ends the whole process never reports a failure, and would be tried for ever |
| Each company has 10 minutes, 2 hours or 8 hours, by severity | One that never answers must not hold up the repair. When a ticket becomes an emergency, an open offer gets shorter |
| One company at a time, first those with the fewest open jobs | A company that says yes has the job. If all were asked together, most of them would say yes for nothing |
| An offer names the property, but not the unit, and its text has no phone numbers | Companies that say no have read it too |
| After a yes, the tenant can book only that company | Otherwise two companies would believe that the job is theirs |
| A search that is due for two minutes without a worker counts as "no company found" | Nobody notices a process that is not running. The manager sees it on the start page |
| Every step is written down, for managers only | It answers "why did nobody come?" |

Known limits: ten minutes are short for somebody who does not read mail all the time. A company that has the job is not told when the ticket becomes an emergency later, and cannot give the job back. Companies are asked at night too. Runs are kept for ever.

## Mail

A company that is asked and an office that has to act get mail. Sending it needs a server that can be slow, down or wrong, and each of these must not stop the search.

| Decision | Reason |
|---|---|
| A row for the mail is written in the transaction of what it reports, and the worker sends it later | Sent before the commit, it can report something that never happened. Sent after it, it is lost when the process ends in between |
| The row has a key of ours, such as the id of the offer | Writing the same mail twice changes nothing |
| It is sent at least once, always with the same `Message-ID` | We can stop after the server took it and before we wrote that down. A second mail is better than none, and a mail program can recognise it. SMTP offers no more than that |
| No mail waits for another one | Each stands for itself. An address that does not work must not hold up the others |
| Text, address and "does this still help?" are read when the mail goes out | After an outage nobody wants an offer that is over. A corrected address counts at once |
| Mail says what there is to do, but not what the tenant wrote | Mailboxes are not ours, and their content stays there |
| A refused address is dead at once. Everything else is tried twelve times. That takes about twenty minutes on average, and three quarters of an hour at most | Another try cannot make an address exist. A wrong password is not the fault of the mail, and can be corrected in that time |
| Dead mail stays, is logged, and is in the history of the search | `pnpm mail --retry` sends it again after the cause is fixed. The manager sees that a company was never told |
| Mail and searches run side by side | A mail server that says nothing for ten seconds holds up no search |
| A server outside development does not start without `MAIL_URL`, and sends only with encryption | A missing setting would look like a quiet day |
| Every minute, the worker looks for emergencies that have no search | Rows can only report what was written. This finds what nothing reports, such as tickets that are older than the search |

Known limits: while no worker runs, nobody gets mail, and only the start page of the manager shows it. Dead mail is in the log, but nothing raises an alarm yet. Mail that was sent can still bounce later, and nobody reads that. Mail is kept for ever.

## Container image

- **One image, three commands.** Web, worker and migration come from the same build, so they can never be different versions of the code.
- **The migration is a job of its own.** It runs once before the new version starts, not at the start of every web server. A lock in Postgres makes two of them go one after another.
- **The image has no settings.** The same image runs on a laptop and in the cloud. The server checks its settings when it starts and stops at once if one is missing.
- **Files get in by name.** `.dockerignore` excludes everything and then lists what is needed, so a new file with a secret stays outside.
- **The app does not own its files.** It runs as a user without rights to change the code.
- **Stopping is normal.** Every deployment stops the old containers. The worker finishes its step first. If it is killed instead, its lease ends and another worker goes on.

`scripts/check-image.sh` checks these points on the finished image, except the last sentence, which the database tests cover.

Known limit: the image holds a library for resizing pictures that Next.js brings along and the app does not use, about 19 MB.

## In AWS

| Decision | Reason |
|---|---|
| What stays and what costs money by the hour are separate Terraform states | The servers can be deleted every evening. The accounts and photos are not touched by that |
| The state is in a private S3 bucket with old versions and a lock | It holds the secrets of the two sign-in clients. Two people cannot change the cloud at the same moment |
| `apply` takes the saved plan | What was read is what happens |
| Only the office creates accounts | A stranger who signs up would be nobody here anyway, but would have a session |
| Two user pools, not two groups in one | The pool decides whether somebody is a tenant. A wrong group can never cross that line |
| No access keys for people | `aws login` gives keys that work for some minutes |
| The photo bucket keeps no old versions | A deleted photo has to be gone |

| CloudFront is the only way in. The load balancer and the database have no public address | Each part accepts only the one before it, by security group and not by address |
| The servers have public addresses, but no open way in | A NAT gateway would cost more than everything else together |
| Secrets are encrypted parameters. Terraform writes them without keeping them | They are in no plan, no state and no server description. The secrets of the two sign-in clients are the exception, because AWS creates them |
| Three roles: one starts containers and reads secrets, one is for the web server, one for the worker | The web server can reach the photos and nothing else. The worker can reach nothing |
| The connection to the database is `verify-full` | Encrypted is not enough. It must be the right server |
| Servers start only after the migration has ended well | New code never meets old tables. The price is a short break with every new version |
| The tag of an image comes from its content and cannot be used twice | A tag always means the same code, so going back is possible |
| Mail goes to a catcher beside the worker, which only the worker can reach | The companies are invented. Nobody should get mail from this environment |
| The health check does not ask the database | If the database is away, replacing the servers would not bring it back |

`pnpm cloud check` tries the promises of S3 that the photos depend on: one upload per link, no other type or size, nothing without a link, no uploads from other sites.

Known limits: this is an environment to show the app, not to run it. There is one database in one zone without backups, and one server of each kind. Between CloudFront and the web server, the connection is private but not encrypted. Signing out of the app does not sign out of Cognito, so on a shared computer the next person can come back as the last one for up to an hour. Nobody has to use a second factor yet. Accounts have no address, so only the office can reset a password.

### Drills

`pnpm cloud drill` stops a container on purpose and measures what follows. Measured on 29 December 2026, once each:

| Stopped | Result |
|---|---|
| The only worker | A new one ran after 44 seconds. The emergency report of the drill reached the company once, and one mail was sent |
| The only web server | 49 of 115 requests failed, and the app was away for 56 seconds |
| One of two web servers | None of 117 requests failed |

So a second web server is what removes the gap. One is still the default, because this environment is only on for a demonstration.

What this does not show: the containers were stopped the normal way, with time to finish, and did not crash. There was one request per second, not real traffic. The database was not stopped, and it is still a single one.

CloudFront keeps an error page for 10 seconds unless told otherwise. That would make every gap look longer, so error pages are not kept.

## Sign-in

Two OpenID Connect providers, one for tenants and one for staff, through Auth.js: the authorization code flow with PKCE, state and nonce.

| Decision | Reason |
|---|---|
| A user is the provider and its subject, such as `staff:maya` | Auth.js alone gives a new id with every sign-in, and a tenant would lose their conversations |
| The provider decides which roles are possible | A tenant account cannot become a manager, whatever its token says. An unknown staff role gives nothing |
| The role comes from the token, but homes, properties and companies come from our database | They are looked up for every request, so moving out counts at once |
| The app checks the signature of the ID token | Auth.js trusts the connection for that. The keys are kept, and loaded again when a token has an unknown one, at most every ten seconds |
| Sessions are encrypted cookies for eight hours | They cannot be taken back, so they are short. Signing out clears only this browser |
| Addresses are built from `APP_URL` | The Host header is chosen by whoever sends the request |
| After signing in, people are sent only to pages of this app | An open redirect would lend our name to a copy of this site |
| The sign-in page shows the emergency notice first | Nobody should look for a password while they smell gas |
| If the session ends in the middle, the report page stays open and offers the sign-in in a new window | Nothing that was written is lost |

In development, `/api/dev-idp` is a small provider that speaks the real protocol with invented people and no passwords. It does not exist in a production build, nor when `APP_ENV` is not `development`, and there is no way back to it if the real settings are missing.

The real providers are two Amazon Cognito user pools. Known limits: a role that is taken away counts only with the next sign-in. There are no limits on how often somebody may ask. Tenancies have no dates, so a new tenant can see that there were tickets before, but not what was written.

## Links from the resident portal

The portal knows its tenant already. Its server sends the subject, the name and perhaps the home to `POST /api/handoff` and gets a link with a token. Opening the link asks "Continue as Ada L.?", and the click signs in.

| Decision | Reason |
|---|---|
| Facts go from server to server, and the link has only a random token | An address ends up in histories, logs and screenshots, and anybody can edit it |
| The portal cannot say which kind of user it means. A request with a role is refused | It can speak only for tenants, whoever holds its secret |
| The token is stored as a hash, with the short name and an end after two minutes | Whoever reads the table cannot use it |
| It is used up by one `UPDATE … WHERE spent_at IS NULL … RETURNING` | With a read first and a write later, several requests would get in |
| Tokens are in Postgres, not in Redis | One statement is enough here, and there is no second service to run |
| Opening a link changes nothing | Mail scanners and previews open links before people do |
| The page names the account and waits for a click, and says who is signed in already | Otherwise somebody could send a link of their own account and read what the victim reports in it |
| What the page shows comes from the database, never from the address | A made-up error with a "Try again" button could hide whose account it is |
| The link has no destination. The server derives it from the home that the portal named | An open redirect after a sign-in helps somebody who copies this site |
| No page can be framed, and the page with the token sends only the name of the site as a referrer | Clicks cannot be steered, and other sites do not learn the token |
| A used link is kept for a day and says that it was used | A tenant who sees this without having used it can tell the office. The log gets a line without the token |

Known limits: whoever has the secret of the portal can open the app as any tenant. A stronger way is to send the tenant's own token from the identity provider and to check it here (RFC 8693). The web server in front of the app must not log the query of `/handoff`, or at least not keep it. There is no limit yet on how many links a portal may ask for.

## Who can see what

How somebody is tied to a thing is looked up in the database for every request. What the tie allows is one table in `src/auth/policy.ts`, and every route names its action:

| Tie | Allows |
|---|---|
| Household: tenants of the home | Read the ticket (only their own words), see and book the visit |
| Manager of the property | Everything about the ticket, also the search for a company |
| Vendor who took the job or has a booked visit, while the ticket is open | Photos and brief |
| Author of a conversation | Read, write and share it |
| Reader: a manager of the property whom the author lets read it | Read it |

Without a tie the answer is 404, so it never confirms that something exists. With a tie it is 403 for what is not allowed: this person knows the ticket already, and "not found" would only confuse them.

A tenant can let the managers read the conversation behind a report:

| Decision | Reason |
|---|---|
| The tenant decides, not the manager | People write to an assistant differently than to their landlord. The report alone is enough for the repair |
| One conversation, only to read, for three days | The smallest permission that helps, and it covers a weekend |
| It is a row that is checked with every request, not a part of the session | A session cookie cannot be taken back |
| It also ends when the ticket is closed, when the tenant moves out and when the manager loses the property | These facts are in our own database, so nobody has to remember to end it |
| Every time it is opened is written down first, with who and under which permission. If that fails, nothing is shown | Otherwise nobody could say who read what |
| The author sees how often it was opened and when, but no names | Enough to notice something odd. The office can look up who it was |
| A manager gets who said what and when, without ids, drafts or model names | The rest is only needed to continue the conversation |

Known limits: the log has no page of its own and is never cleaned up. The app can change it, because it connects to the database as the owner of the tables. A manager can copy what they read.

Built so far for the table below: work orders, photos and briefs. The rest is the goal.

| Data | Tenant | Manager | Vendor |
|---|---|---|---|
| Work orders | Own unit | Managed properties | Assigned jobs only |
| Tenant contact details | Own | Yes | Masked relay, while the job is active |
| Unit address and access notes | Own | Yes | While the job is active |
| Conversation with the assistant | Own | While the tenant allows it | No |
| Photos | Own | Yes | Photos attached to the job, while it is active |
| Cost decision | Final result and reason | Full evidence | No |
| Vendor price | No | Yes | Own |
| Internal notes | No | Yes | No |

Queries are scoped by role in one data-access layer, and responses are built from an allow-list per role.

## Photo privacy

- Re-encode every image and drop all metadata, including EXIF and GPS. Check file type by content, not extension.
- The original is deleted after successful processing. Unprocessed files expire automatically.
- Only clean images reach the model, managers or vendors, through short-lived URLs.
- Faces, documents and screens can still appear in a clean image. Flag them for blurring before a vendor sees the photo.
- Logs hold media IDs, never image content or message text.

## No double dispatch

Three separate cases:

1. **Same submission sent twice** (double tap, retry): unique idempotency key.
2. **Same problem reported again**, perhaps by a roommate: look for an open ticket with the same unit and category. The tenant decides whether it is the same problem; nothing is merged silently. Reports for one unit are handled one after another by locking the unit row, because two people reporting at the same moment would otherwise both find nothing.
3. **Two bookings at once**: a unique index allows one row per vendor and time, and a partial unique index allows one booked visit per ticket.

An emergency never waits for the tenant's answer. It joins the open ticket, raises its severity and tightens the deadlines.

Known limit: two reports of the same problem under different categories are not matched.

## Data ownership

| Data | Source of truth | Copies |
|---|---|---|
| Conversations, photo metadata, submission attempts | Postgres | none |
| Rule tables and decisions | Repository (rules), Postgres (decisions) | Work order holds the outcome |
| Units, tenants, appliances, work orders | Salesforce | Postgres: IDs and the fields needed for scoping |
| Appointments and holds | Postgres | Salesforce: confirmed time |
| Photos | S3 | none |
| Rate limits, cache | Redis | rebuildable |

## Production rules

1. **The model reports, the server decides.** A persuasive message must not turn tenant damage into normal wear.
2. **A 200 is not always success.** A work order counts as created only after the response body has been checked.
3. **Never blindly retry an unsafe write.** After a timeout, look up the idempotency key before creating again, or two plumbers arrive.
4. **No personal data in URLs.** A link sent to a vendor must not contain a tenant's name, address or phone number.
5. **Test the alarms.** Force a missed deadline in a test environment and confirm the manager is paged.
