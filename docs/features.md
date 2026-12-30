# What works today

- **Everybody sees only what is theirs.** Tenants reach their home, managers their properties and vendors the jobs they are booked for. What each of them may do is one [table](../tests/unit/policy.test.ts). Tests call every API route without a sign-in and as a stranger, so a new one cannot be forgotten.
- **A link never says who somebody is.** The resident portal can open the app for a tenant it has signed in. Its server gets a link with a random token that works once, for two minutes, and only after a click next to the tenant's name.
- **Roommates share tickets, not words.** A conversation belongs to the person who wrote it.
- **A manager reads a conversation only if the tenant allows it.** Only that one, only to read, and for three days at most. The tenant can end it at any time, and every time it is opened is written down and shown to the tenant.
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
- **The report page has no dead ends.** It is a state machine, and every transition is listed in a [reviewed table](../tests/unit/report-transitions.md), also those of the [visit](../tests/unit/visit-transitions.md). A tenant can switch to the plain form at any time, and sending again never creates a second report.
- **Nobody is promised the same hour twice.** A tenant holds a time for five minutes and then confirms it. One row per vendor and time decides who gets it, and confirming twice gives the same visit.
- **8:00 means 8:00 at the home.** Times follow the clock of the home through daylight saving and holidays. A phone in another time zone shows its own time as an addition.
- **Words of a tenant are not instructions.** The model gets them in a block with a name that nobody can guess, and it has no tool that changes anything. Everything it says is checked before a person sees it: links and phone numbers are taken out, and promises of money or appointments are replaced. Safety advice never comes from the model, so nothing can hide it.
- **A tenant who leaves stops the model call.** The intake can stream its answer, and text is shown early only if the checked answer will show it too.
- **An emergency looks for help by itself.** The search for a company starts in the same transaction as the ticket. It asks one company after another, with ten minutes for each, and tells the manager when nobody is left.
- **Long work survives a restart.** No request waits for a model or a person. A worker takes one step at a time from Postgres, and when it dies, another one goes on. A click that is sent again is the same search.
- **No mail is lost, and none is about something that did not happen.** Mail is written down in the transaction of what it reports. What cannot be sent is tried twelve times, about twenty minutes on average, and then a person decides.
- **Two companies never get the same job.** A yes, the end of the time and a closed ticket can come at the same moment, and only one of them counts.
- **One problem, one ticket.** A retried request is stored once. A second report of the same problem is matched to the open ticket, even when two people send it at the same moment.
- **Deadlines are data.** Rules for California and Alabama sit next to company policy. The earliest one wins, and the ticket keeps a copy of the rule that was used.
- **Logs hold identifiers only**, never what a tenant wrote.

The reasons are in the [design notes](design.md).
