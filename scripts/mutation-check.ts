// Run with: pnpm test:mutation (the database must be running)
// Puts one mistake at a time into the code and expects at least one test to fail.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// [mistake, file, correct code, wrong code]
const MISTAKES: [string, string, string, string][] = [
  ["handle reports for one unit in parallel", "src/db/tickets.ts", '.for("no key update", { of: units })', ""],
  ["skip the retry check", "src/db/tickets.ts", "if (earlier) {", "if (false) {"],
  [
    "accept a reused request id",
    "src/db/tickets.ts",
    "earlier.fingerprint !== fingerprint || ",
    "",
  ],
  [
    "open a second ticket without asking",
    "src/db/tickets.ts",
    "throw new PossibleDuplicateError(open);",
    "return undefined;",
  ],
  [
    "hold back an emergency because of an open ticket",
    "src/db/tickets.ts",
    'if (result.severity === "emergency") return open[0];',
    "",
  ],
  ["join a ticket of another unit", "src/db/tickets.ts", "and(eq(tickets.id, input.sameAs), eq(tickets.unitId, input.unitId))", "eq(tickets.id, input.sameAs)"],
  ["join a closed ticket", "src/db/tickets.ts", 'if (chosen.status !== "open") throw new TicketClosedError(chosen.status);', ""],
  ["let a calmer report lower the severity", "src/db/tickets.ts", "severity: raised ? result.severity : ticket.severity", "severity: result.severity"],
  ["postpone a deadline", "src/db/tickets.ts", "setWhere: sql`excluded.due_at < ${ticketDeadlines.dueAt}`,", ""],
  ["close a ticket twice", "src/db/tickets.ts", '.where(and(eq(tickets.id, ticketId), eq(tickets.status, "open")))', ".where(eq(tickets.id, ticketId))"],
  ["ignore the safety answers", "src/domain/triage.ts", "input.safety[trigger] || ", ""],
  ["ignore the keywords", "src/domain/triage.ts", " || EMERGENCY_RULES[trigger].keywords.test(input.description)", ""],
  ["use the server's month", "src/domain/triage.ts", '{ timeZone, month: "numeric" }', '{ timeZone: "UTC", month: "numeric" }'],
  ["let the latest deadline win", "src/domain/deadlines.ts", "a.durationMs - b.durationMs", "b.durationMs - a.durationMs"],
  ["apply one state's rule everywhere", "src/domain/deadlines.ts", "(r.jurisdiction ?? jurisdiction) === jurisdiction &&", ""],
  ["log what a tenant wrote", "src/http/handler.ts", "?.slice(messageStart + err.message.length)", "?.slice(0)"],
  ["read an upload to the end", "src/http/input.ts", "if (size > limit) {", "if (false) {"],
  ["ask the model before the rules", "src/ai/intake.ts", 'if (ruled.severity === "emergency") {', "if (false) {"],
  ["check only the newest message for danger", "src/ai/intake.ts", 'messages.filter((m) => m.role === "tenant").map(', "messages.slice(-1).map("],
  ["fail the request when the model fails", "src/ai/intake.ts", "onAiFailure(failure);", "throw failure;"],
  ["hide our own bugs as model failures", "src/ai/intake.ts", "if (!(failure instanceof AiCallError)) throw failure;", 'if (!(failure instanceof AiCallError)) return { turn: form, decidedBy: "fallback", modelId: null, usage: null };'],
  ["let the model decide what an emergency is", "src/ai/intake.ts", 'if (result.severity === "emergency") return byModel', "if (true) return byModel"],
  ["store the model's summary as the tenant's words", "src/ai/intake.ts", "ticketFor(turn.relatedTicket),\n        report: { category, room, description,", "ticketFor(turn.relatedTicket),\n        report: { category, room, description: problem,"],
  ["ask questions for ever", "src/ai/intake.ts", "if (mayAsk) return byModel(turn);", "if (true) return byModel(turn);"],
  ["let the output mode of Bedrock change with the model", "src/ai/ask.ts", "amazonBedrock: { structuredOutputMode: AI_OUTPUT_MODE }", "amazonBedrock: { structuredOutputMode: \"outputFormat\" }"],
  ["start the conversation with our greeting", "src/ai/intake.ts", 'recent.slice(recent.findIndex((m) => m.role === "tenant"))', "recent"],
  ["wait for the model without a limit", "src/ai/ask.ts", "signal ? AbortSignal.any([signal, deadline]) : deadline", "signal"],
  ["log the model's raw answer", "src/ai/errors.ts", 'new AiCallError("invalid_output", { name: err.name })', 'new AiCallError("invalid_output", { name: err.name + ("text" in err ? err.text : "") })'],
  ["allow the mock model in production", "src/config/env.ts", 'env.APP_ENV !== "development" && env.AI_PROVIDER === "mock"', "false"],
  ["give a vendor the tenant's phone number", "src/ai/brief.ts", 'audience === "vendor" ? redactPrivate', 'audience !== "vendor" ? redactPrivate'],
  ["keep an old brief after a prompt change", "src/ai/brief.ts", "ticket.id, audience, prompt.version, chat.modelId", "ticket.id, audience, chat.modelId"],
  ["keep an old brief after a new report", "src/ai/brief.ts", "chat.modelId, question]", "chat.modelId]"],
  ["pay for the same brief twice", "src/ai/brief.ts", "if (stored) return", "if (false) return"],
  ["store two briefs for one question", "src/db/briefs.ts", ".onConflictDoNothing()", ""],
  ["ignore the schema in the prompt version", "src/ai/prompts/compose.ts", "[text, z.toJSONSchema(schema), ...toolTexts]", "[text, ...toolTexts]"],
  ["show the model's own safety advice", "src/ai/intake.ts", '["question", "draft"] : ["draft"]', '["question", "draft", "emergency"] : ["draft"]'],
  ["show a question that will be replaced by the form", "src/ai/intake.ts", '["question", "draft"] : ["draft"]', '["question", "draft"] : ["question", "draft"]'],
  ["print the tenant's words when a stream fails", "src/ai/ask.ts", "onError: ({ error }) => void (streamError ??= error),", ""],
  ["report every stream failure as invalid output", "src/ai/ask.ts", "throw streamError ?? err;", "throw err;"],
  ["treat a failure during the answer as our own bug", "src/ai/errors.ts", "if (StreamProviderError.isInstance(err)) {", "if (false as boolean && StreamProviderError.isInstance(err)) {"],
  ["count a tenant who leaves as a model failure", "src/ai/intake.ts", "if (signal?.aborted) throw new CancelledError();", ""],
  ["keep paying after the tenant left the JSON route", "src/app/api/conversations/[conversationId]/turns/route.ts", "{ signal: req.signal }", "{ signal: new AbortController().signal }"],
  ["keep working after the body was cancelled", "src/http/sse.ts", "cancelled.abort();", ""],
  ["keep working after the connection dropped", "src/http/sse.ts", "[request.signal, cancelled.signal]", "[cancelled.signal]"],
  ["let a proxy hold back the frames", "src/http/sse.ts", '"X-Accel-Buffering": "no",', ""],
  ["let the model look things up for ever", "src/ai/ask.ts", "const MAX_STEPS = 3;", "const MAX_STEPS = 20;"],
  ["stop before the answer", "src/ai/ask.ts", "stopWhen: isStepCount(MAX_STEPS),", ""],
  ["report tools that never ran", "src/ai/ask.ts", "step.toolResults.map", "(step as unknown as { toolCalls: { toolName: string }[] }).toolCalls.map"],
  ["report the cost of the last step only", "src/ai/ask.ts", "answerOf(result.output, result.usage, result.steps)", "answerOf(result.output, result.finalStep.usage, result.steps)"],
  ["leave a wrong text on the screen", "src/ai/ask.ts", 'if (part.type === "tool-call") preview.onDiscard();', ""],
  ["believe a ticket that the model invented", "src/ai/tools.ts", "(ref && seen.get(ref)) || null", '(ref && (seen.get(ref) ?? { id: ref, status: "open", openedAt: now, closedAt: null })) || null'],
  ["show real ticket ids to the model", "src/ai/tools.ts", "const ref = `T${seen.size + 1}`;", "const ref = ticket.id;"],
  ["send a database error to the model", "src/app/api/conversations/take-turn.ts", "return null;", "throw err;"],
  ["show tickets of other homes", "src/db/tickets.ts", "eq(tickets.unitId, unitId),\n        eq(tickets.category, category)", "eq(tickets.category, category)"],
  ["show repairs from long ago", "src/db/tickets.ts", 'and(eq(status, "resolved"), gte(closedAt, since))', 'eq(status, "resolved")'],
  ["ignore the tools in the prompt version", "src/ai/prompts/compose.ts", ", ...toolTexts]", "]"],
  ["send the repair person to a room the tenant never named", "src/domain/rooms.ts", "mentioned.length > 0 && !mentioned.includes(room)", "false"],
  ["pick one of two rooms", "src/domain/rooms.ts", 'if (found.length > 1) return { room: null, match: "ambiguous" };', ""],
  ["pick one of two rooms in an emergency", "src/domain/rooms.ts", "found.length === 1 ? found[0] : null", "found[0] ?? null"],
  ["trust the model's spelling of a room", "src/ai/intake.ts", "groundRoom(turn.room, words)", '({ room: turn.room as Room | null, match: "exact" as const })'],
  ["leave a room out of the retry check", "src/db/tickets.ts", "if (room) parts.push(room);", ""],
  ["change the hash of reports without a room", "src/db/tickets.ts", "if (room) parts.push(room);", "parts.push(room ?? null);"],
  ["write a cache that nobody reads", "src/ai/ask.ts", 'tools && AI_PROMPT_CACHE !== "off"', 'AI_PROMPT_CACHE !== "off"'],
  ["never use the cache", "src/ai/ask.ts", 'tools && AI_PROMPT_CACHE !== "off"', "false"],
  ["hide what the cache did", "src/ai/ask.ts", "cache.cacheReadTokens ?? 0", "0"],
  ["pay again for a retried message", "src/app/api/conversations/take-turn.ts", "if (stored) return async () => replay(stored);", ""],
  ["overlook an answer stored after the first look", "src/app/api/conversations/take-turn.ts", "if (answered) return replay(answered);", ""],
  ["let an emergency wait for a running answer", "src/app/api/conversations/take-turn.ts", "{ force: urgent }", "{}"],
  ["store a slow answer behind an emergency", "src/db/conversations.ts", "if (conversation.leaseId !== lease || newer) throw new TurnSupersededError();", ""],
  ["answer an old message behind a newer one", "src/app/api/conversations/take-turn.ts", "if (newer && !urgent) throw new TurnSupersededError();", ""],
  ["ignore a danger in a closed conversation", "src/app/api/conversations/take-turn.ts", " && !newDanger()", ""],
  ["continue a closed conversation", "src/app/api/conversations/take-turn.ts", 'if (conversation.status !== "open" && ', "if (false && "],
  ["keep the lease when storing the message failed", "src/app/api/conversations/take-turn.ts", "    await releaseLease(conversationId, lease);\n    throw err;", "    throw err;"],
  ["keep the lease after answering", "src/app/api/conversations/take-turn.ts", ".finally(() => releaseLease(conversationId, lease))", ""],
  ["free the lease of another request", "src/db/conversations.ts", "and(eq(conversations.id, conversationId), eq(conversations.leaseId, lease))", "eq(conversations.id, conversationId)"],
  ["never let a lease expire", "src/db/conversations.ts", "or(isNull(conversations.leaseUntil), lt(conversations.leaseUntil, sql`now()`))", "isNull(conversations.leaseUntil)"],
  ["order messages by time", "src/db/conversations.ts", ".orderBy(asc(messages.seq))", ".orderBy(asc(messages.createdAt))"],
  ["accept a reused message id", "src/db/conversations.ts", "if (message.text !== text) throw new RequestIdReusedError();", ""],
  ["attach a conversation of another home", "src/db/tickets.ts", "eq(conversations.unitId, unitId), ", ""],
  ["count drafts as questions", "src/ai/intake.ts", 'm.kind === "question"', 'm.role === "assistant"'],
  ["treat an id in capitals as another id", "src/http/input.ts", "z.uuid().toLowerCase()", "z.uuid()"],
  ["let a conversation go on forever", "src/ai/intake.ts", "> MAX_TENANT_MESSAGES", "> Infinity"],
  ["trust the label of an upload", "src/http/image.ts", "if (actual !== announced.type) {", "if (false) {"],
  ["accept any number of pixels", "src/http/input.ts", ".max(MAX_SIDE)", ""],
  ["make up a size for a damaged PNG", "src/domain/image.ts", 'if (text(bytes, 12, 4) !== "IHDR") return null;', ""],
  ["take a table in a JPEG for its size", "src/domain/image.ts", " && ![0xc4, 0xc8, 0xcc].includes(marker)", ""],
  ["guess more characters of a serial number", "src/domain/appliances.ts", '.replace(/[IL]/g, "1")', '.replace(/[IL]/g, "1").replace(/B/g, "8")'],
  ["replace an unknown serial number by the model", "src/domain/appliances.ts", 'return { appliance: null, match: "unknown" };\n  }\n  if (model', "}\n  if (model"],
  ["pick one of two similar appliances", "src/domain/appliances.ts", "found.length === 1 ? found[0] : null", "found[0] ?? null"],
  ["show a serial number to whoever has the link", "src/ai/photo.ts", "model: appliance.model },", "model: appliance.model, serial: appliance.serial },"],
  ["keep values from an unreadable photo", "src/ai/photo.ts", "readable ? output :", "true ? output :"],
  ["ignore a danger in an unreadable photo", "src/ai/photo.ts", "danger ? {", "danger && readable ? {"],
  ["keep paying after the tenant left a photo", "src/ai/photo.ts", "    signal,\n  });", "  });"],
  ["pay again for the same photo", "src/app/api/conversations/[conversationId]/photos/[photoId]/reading/route.ts", "if (stored) return", "if (false) return"],
  ["read photos without a limit", "src/app/api/conversations/[conversationId]/photos/[photoId]/reading/route.ts", ">= MAX_READINGS", ">= Infinity"],
  ["accept photos for a closed conversation", "src/db/photos.ts", 'if (conversation.status !== "open") throw new ConversationClosedError();', ""],
  ["ask to retry a photo that can never work", "src/app/api/conversations/[conversationId]/photos/[photoId]/reading/route.ts", 'if (failure.reason === "bad_request")', "if (false)"],
  ["recognize appliances of other homes", "src/db/photos.ts", ".where(eq(appliances.unitId, unitId))", ""],
  ["count only the longest side of an image", "src/ai/image-tokens.ts", " && squares(width) * squares(height) <= MAX_TOKENS", ""],
  ["send two messages at once", "src/report/machine.ts", "if (!text || pending || problem) return state;", "if (!text) return state;"],
  ["forget a message that failed", "src/report/machine.ts", "pending: { ...pending, preview: null }, problem: event.problem", "pending: null, problem: event.problem"],
  ["lose the text of a superseded message", "src/report/machine.ts", "draft: join(pending.text, state.draft)", "draft: state.draft"],
  ["let a late reload remove a message", "src/report/machine.ts", 'if (problem?.kind !== "superseded") return state;\n      if (event.status', "if (event.status"],
  ["leave no way out after a failed reload", "src/report/machine.ts", 'return { ...state, problem: { kind: "fatal", message: event.message } };', "return state;"],
  ["show the reading of a replaced photo", "src/report/machine.ts", 'photo that was replaced\n      if (photo.status !== "reading" || photo.id !== event.id) return state;', "photo that was replaced"],
  ["send without asking about a similar ticket", "src/report/machine.ts", "(candidates.length === 0 || sameAs !== null) &&", ""],
  ["store a report twice after a lost answer", "src/report/machine.ts", "state.submit?.clientRequestId ?? event.clientRequestId", "event.clientRequestId"],
  ["reuse the id for an edited report", "src/report/machine.ts", "{ ...state, report, submit: null, problem: null }", "{ ...state, report, problem: null }"],
  ["talk on in an emergency", "src/report/machine.ts", "sending || state.safetyInstructions.length > 0", "sending"],
  ["call a message that is being answered a failure", "src/report/effects.ts", 'if (answer.code !== "turn_running")', "if (true)"],
  ["trust the shape of the server's answer", "src/report/effects.ts", 'return answer.success ? { type: "TURN_OK", ...answer.data } : NO_ANSWER;', 'return { type: "TURN_OK", ...(data as never) };'],
  ["show an answer for a conversation the tenant left", "src/browser/use-job.ts", "if (event && !abandoned.signal.aborted)", "if (event)"],
  ["leave the focus on a button that is gone", "src/report/report-page.tsx", '?.focus()', ""],
  ["show times in the time zone of the phone", "src/domain/format-time.ts", ", timeZone }", " }"],
  ["keep safety advice until the first message", "src/app/api/conversations/route.ts", "{ id, emergency }", "{ id, emergency: null }"],
  ["store the place where a photo was taken", "src/http/image.ts", "if (extra.length > 0) {", "if (false) {"],
  ["believe the announced size of an upload", "src/http/image.ts", "if (bytes.length !== announced.bytes ||", "if (false && bytes.length !== announced.bytes ||"],
  ["overlook a second picture behind a JPEG", "src/domain/image-content.ts", 'if (at < bytes.length) parts.push({ name: "data after the end", start: at, end: bytes.length, allowed: false });\n      return', "return"],
  ["overlook a preview in the header", "src/domain/image-content.ts", " && bytes[data + 12] === 0 && bytes[data + 13] === 0", ""],
  ["stop looking at the first scan", "src/domain/image-content.ts", "if (next !== 0x00 && next !== 0xff && !(next >= 0xd0 && next <= 0xd7)) return at;", "if (next === 0xd9) return at;"],
  ["call a damaged file clean", "src/domain/image-content.ts", '["damaged"]', "[]"],
  ["keep a refused file", "src/app/api/conversations/[conversationId]/photos/[photoId]/complete/route.ts", "    await store.remove(photo.storageKey);\n", ""],
  ["replace a photo after the check", "src/storage/local.ts", 'flag: "wx"', 'flag: "w"'],
  ["accept a changed upload link", "src/storage/local.ts", "if (!valid ||", "if ("],
  ["let an upload link work for ever", "src/storage/local.ts", "|| Number(get(\"expires\")) * 1000 < Date.now()", ""],
  ["accept another file than the link allows", "src/storage/local.ts", 'if (req.headers.get("content-type") !== type || body.length !== bytes)', "if (false)"],
  ["leave type and length out of the S3 signature", "src/storage/s3.ts", "allHeaders: true", "allHeaders: false"],
  ["call an S3 outage a missing photo", "src/storage/s3.ts", "if (res.status === 404)", "if (!res.ok)"],
  ["send bytes to the model that were not checked", "src/app/api/conversations/[conversationId]/photos/[photoId]/reading/route.ts", ' || createHash("sha256").update(bytes).digest("hex") !== imageHash', ""],
  ["accept any number of uploads", "src/app/api/conversations/[conversationId]/photos/route.ts", ">= MAX_PHOTOS", ">= Infinity"],
  ["attach a photo of another conversation", "src/db/tickets.ts", "eq(photos.conversationId, input.conversationId),", ""],
  ["attach a photo that was not checked", "src/db/tickets.ts", 'eq(photos.status, "stored"),', ""],
  ["clean up photos of a report", "src/db/photos.ts", "and(isNull(photos.reportId), lt(photos.createdAt, before))", "lt(photos.createdAt, before)"],
  ["keep photos on the server's disk in production", "src/config/env.ts", 'env.APP_ENV !== "development" && env.PHOTO_STORE === "local"', "false"],
  ["remove the rotation mark of a sideways photo", "src/report/prepare-photo.ts", " || extraParts(bytes, type).length > 0", ""],
  ["send more than the model sees", "src/report/prepare-photo.ts", "imageTokens(size).width !== size.width || ", ""],
  ["lose a photo that could not be read", "src/report/machine.ts", "event.stored ? [...state.photos, event.stored] : state.photos", "state.photos"],
  ["send a photo that the tenant removed", "src/report/effects.ts", "photoIds: photos.map((photo) => photo.id),", 'photoIds: ["s1"],'],
  ["add 24 hours instead of a calendar day", "src/domain/visits.ts", "  const guess = wall - offsetAt(wall);\n  return new Date(wall - offsetAt(guess));", "  return new Date(wall - offsetAt(day.getTime() - 86_400_000));"],
  ["convert a time without looking at the clock change", "src/domain/visits.ts", "return new Date(wall - offsetAt(guess));", "return new Date(guess);"],
  ["offer weekends", "src/domain/visits.ts", "if (weekday === 0 || weekday === 6) return false;", ""],
  ["work on an observed holiday", "src/domain/visits.ts", "return !observed && ", "return "],
  ["send somebody within the hour", "src/domain/visits.ts", ">= LEAD_MS", ">= 0"],
  ["offer times in an emergency", "src/db/visits.ts", "status === \"open\" && severity !== \"emergency\" ?", "status === \"open\" ?"],
  ["send a vendor of another trade", "src/db/visits.ts", "arrayContains(vendors.trades, [category]), ", ""],
  ["send a vendor from another state", "src/db/visits.ts", "and(arrayContains(vendors.trades, [category]), eq(vendors.jurisdiction, jurisdiction))", "arrayContains(vendors.trades, [category])"],
  ["show the tenant's own hold as taken", "src/db/visits.ts", "        ne(visits.ticketId, ticketId),\n", ""],
  ["call a time taken if one of two vendors is busy", "src/db/visits.ts", "?? 0) < team.length", "?? 0) < 1"],
  ["take the hold of another ticket", "src/db/visits.ts", "and(eq(visits.status, \"held\"), lt(visits.expiresAt, sql`now()`))", "eq(visits.status, \"held\")"],
  ["keep the id of a hold that was taken over", "src/db/visits.ts", "set: { id: sql`excluded.id`, ticketId,", "set: { ticketId,"],
  ["give up after the first vendor", "src/db/visits.ts", "    if (hold) return hold;\n  }", "    return hold;\n  }"],
  ["give the old time back too early", "src/db/visits.ts", "    const hold = (await renew(", "    await tx.delete(visits).where(and(held(ticketId), ne(visits.startsAt, startsAt)));\n    const hold = (await renew("],
  ["keep every time that was ever chosen", "src/db/visits.ts", "    await tx.delete(visits).where(inArray(visits.id, earlier));\n", ""],
  ["wait for a row that another ticket is taking", "src/db/visits.ts", ".for(\"update\", { skipLocked: true })", ".for(\"update\")"],
  ["hold a second time for the same ticket", "src/db/visits.ts", "(await renew(tx, ticketId, startsAt)) ?? ", ""],
  ["change a visit while the ticket is being closed", "src/db/visits.ts", ".for(\"no key update\", { of: tickets })", ""],
  ["confirm a hold that ended", "src/db/visits.ts", "eq(visits.id, holdId), gt(visits.expiresAt, sql`now()`)", "eq(visits.id, holdId)"],
  ["confirm the hold of another ticket", "src/db/visits.ts", "and(held(ticketId), eq(visits.id, holdId),", "and(eq(visits.id, holdId),"],
  ["refuse a confirmation that is sent again", "src/db/visits.ts", "if (earlier?.id === holdId) return", "if (false) return"],
  ["call any confirmation of a booked ticket a retry", "src/db/visits.ts", "earlier?.id === holdId", "earlier"],
  ["send a vendor to a closed ticket", "src/db/tickets.ts", "      await cancelVisits(tx, ticketId, now);\n", ""],
  ["forget a visit that took place", "src/db/visits.ts", "or(eq(visits.status, \"held\"), gt(visits.startsAt, now))", "undefined"],
  ["reserve a time while the tenant looks at the list", "src/visit/machine.ts", "? { ...state, chosen: event.startsAt, notice: null }", "? { ...state, chosen: event.startsAt, notice: null, holding: true }"],
  ["keep the choice of a time that was taken", "src/visit/machine.ts", "windows, chosen: null, holding: false", "windows, holding: false"],
  ["hide why the times were loaded again", "src/visit/machine.ts", "chosen, holding: false, notice }", "chosen, holding: false, notice: null }"],
  ["ask to try again when it can never work", "src/visit/effects.ts", "if (status >= 400 && status < 500 && status !== 429) {", "if (false) {"],
  ["leave the date out of the phone's time", "src/visit/time.ts", "return here === range(window, timeZone) ? null : here;", "return here.slice(12) === range(window, timeZone).slice(12) ? null : here;"],
  ["answer without a sign-in", "src/auth/signed-in.ts", "if (!user) throw new Problem(\"sign_in_required\", \"sign in and send the request again\");", "if (!user) return { id: \"\", name: \"\", role: null } as const;"],
  ["open the conversation of a roommate", "src/db/access.ts", "and(eq(conversations.userId, user.id), member(user, eq(memberships.unitId, conversations.unitId)))", "member(user, eq(memberships.unitId, conversations.unitId))"],
  ["open the conversation of a tenant who moved out", "src/db/access.ts", "and(eq(conversations.userId, user.id), member(user, eq(memberships.unitId, conversations.unitId)))", "eq(conversations.userId, user.id)"],
  ["report for the home of somebody else", "src/db/access.ts", "and(eq(units.id, unitId), member(user, eq(memberships.unitId, units.id)))", "eq(units.id, unitId)"],
  ["let a manager report as a tenant", "src/db/access.ts", "user.role === \"tenant\" ? await", "user.role ? await"],
  ["forget to ask who lives in a home that starts a conversation", "src/app/api/conversations/route.ts", "  await requireHome(user, body.unitId);\n", ""],
  ["forget to ask who lives in a home that gets a report", "src/app/api/reports/route.ts", "  await requireHome(user, body.unitId);\n", ""],
  ["show tenants the tickets of the whole house", "src/db/access.ts", "tenant: (user) => member(user, eq(memberships.unitId, tickets.unitId))", "tenant: () => sql`true`"],
  ["show managers the tickets of other properties", "src/db/access.ts", "manager: (user) => member(user, eq(memberships.propertyId, units.propertyId))", "manager: () => sql`true`"],
  ["show a vendor every job of the company's trade", "src/db/access.ts", "eq(visits.ticketId, tickets.id), ", ""],
  ["show a vendor a job that is only held", "src/db/access.ts", "eq(visits.status, \"booked\"), ", ""],
  ["ignore what a tie allows", "src/auth/policy.ts", "allowed.includes(action) ? \"allow\" : \"forbidden\"", "\"allow\""],
  ["let a tenant close a ticket", "src/app/api/tickets/[ticketId]/route.ts", "\"ticket:close\"", "\"ticket:read\""],
  ["show tenants what a roommate wrote", "src/domain/ticket-view.ts", "user.role === \"manager\" ? ticket.reports : ticket.reports.filter(own)", "ticket.reports"],
  ["show the ids of other people", "src/domain/ticket-view.ts", "userId: undefined, ", ""],
  ["send a report with the conversation of a roommate", "src/db/tickets.ts", ", eq(conversations.userId, userId)", ""],
  ["answer a roommate with the report of another", "src/db/tickets.ts", " || earlier.userId !== input.userId", ""],
  ["make a tenant account a manager", "src/auth/identity.ts", "  if (realm === \"tenants\") return \"tenant\";\n", "  if (realm === \"tenants\" && !claim) return \"tenant\";\n"],
  ["use one id for two people of two providers", "src/auth/identity.ts", "`${realm}:${subject}`", "subject"],
  ["send people to another site after the sign-in", "src/auth/identity.ts", "if (url.origin !== new URL(appUrl).origin) return fallback;", ""],
  ["lead people back to the sign-in page", "src/auth/identity.ts", 'url.pathname === "/sign-in" ? fallback : ', ""],
  ["ask somebody who is signed in to sign in", "src/app/sign-in/page.tsx", "  if (await currentUser()) redirect(goal);\n", ""],
  ["trust an ID token without its signature", "src/auth/config.ts", "const claims = await verifyIdToken(account.id_token, provider);", "const claims = JSON.parse(Buffer.from(account.id_token.split(\".\")[1], \"base64url\").toString());"],
  ["sign in without state", "src/auth/config.ts", '"state" as const, ', ""],
  ["sign in without a nonce", "src/auth/config.ts", ', "nonce" as const', ""],
  ["build addresses from the Host header", "src/auth/config.ts", "  process.env.AUTH_URL = APP_URL;\n", ""],
  ["remember that a provider was down", "src/auth/id-token.ts", "  keys.catch(() => keySets.delete(issuer)); // a failure must not be remembered\n", ""],
  ["ask for the keys with every bad token", "src/auth/id-token.ts", "cooldownDuration: 10_000", "cooldownDuration: 0"],
  ["accept a token for another app", "src/auth/id-token.ts", "audience: clientId, ", ""],
  ["allow invented people in a production build", "src/dev-idp/provider.ts", "process.env.NODE_ENV !== \"production\" && ", ""],
  ["allow invented people on a staging server", "src/dev-idp/provider.ts", " && settings.APP_ENV === \"development\"", ""],
  ["fall back to invented people", "src/auth/providers.ts", "return devAllowed\n", "return true\n"],
  ["start in production without saying so", "src/config/env.ts", "if (values.NODE_ENV === \"production\" && !values.APP_ENV)", "if (false)"],
  ["run in production with the development secret", "src/config/env.ts", "env.APP_ENV !== \"development\" && env.AUTH_SECRET === DEV_SECRET", "false"],
  ["compare only the start of the redirect address", "src/dev-idp/provider.ts", "params.get(\"redirect_uri\") !== expectedRedirect", "!params.get(\"redirect_uri\")?.startsWith(expectedRedirect)"],
  ["accept a code twice", "src/dev-idp/provider.ts", "  state().codes.delete(code);\n", ""],
  ["accept a code without the verifier", "src/dev-idp/provider.ts", " ||\n    !sameText(grant.challenge, challenge)", ""],
  ["accept a code of the other realm", "src/dev-idp/provider.ts", "    grant.realm !== realm ||\n", ""],
  ["accept an old code", "src/dev-idp/provider.ts", "    grant.expiresAt <= now ||\n", ""],
  ["accept any client", "src/app/api/dev-idp/[realm]/[...path]/route.ts", "if (!hasCredentials(req, DEV_CLIENT.id, DEV_CLIENT.secret))", "if (false)"],
  ["let another site frame the sign-in", "src/dev-idp/page.ts", "  \"X-Frame-Options\": \"DENY\",\n", ""],
  ["put text of the address into the page", "src/dev-idp/page.ts", "value=\"${escaped(params.get(name)!)}\"", "value=\"${params.get(name)!}\""],
  ["take the person from the address", "src/dev-idp/page.ts", "\"code_challenge_method\"];", "\"code_challenge_method\", \"sub\"];"],
  ["lose the text when the sign-in ends", "src/report/effects.ts", "  if (isSignedOut(failure)) return { kind: \"retryable\", message: SIGNED_OUT };\n", ""],
  ["use a link twice", "src/db/handoffs.ts", "isNull(handoffs.spentAt), ", ""],
  ["use a link after its end", "src/db/handoffs.ts", ", gt(handoffs.expiresAt, sql`now()`)))", "))"],
  ["use up a link by looking at it", "src/db/handoffs.ts", "  if (!isToken(token)) return { state: \"unknown\" };\n", "  if (!isToken(token)) return { state: \"unknown\" };\n  await spendHandoff(token);\n"],
  ["read a token first and mark it later", "src/db/handoffs.ts", "    .where(and(eq(handoffs.tokenHash, hashOf(token)), isNull(handoffs.spentAt), gt(handoffs.expiresAt, sql`now()`)))", "    .where((await findHandoff(token)).state === \"ready\" ? eq(handoffs.tokenHash, hashOf(token)) : sql`false`)"],
  ["keep the token itself", "src/db/handoffs.ts", "tokenHash: hashOf(token), ...person", "tokenHash: hashOf(token), ...person, name: token"],
  ["keep the full name of the tenant", "src/db/handoffs.ts", "name: shortName(name) }", "name }"],
  ["let the portal open a home of somebody else", "src/db/handoffs.ts", "  if (unitId) await requireHome(tenantOf(person), unitId);\n", ""],
  ["keep links for ever", "src/db/handoffs.ts", "  await db().delete(handoffs).where(lt(handoffs.expiresAt, sql`now() - interval '1 day'`));\n", ""],
  ["call a used link unknown", "src/db/handoffs.ts", "  if (found?.spentAt) return { state: \"used\" };\n", ""],
  ["give links to anybody", "src/app/api/handoff/route.ts", "!hasCredentials(req, \"portal\", PORTAL_SECRET)", "false"],
  ["take a missing secret for a secret", "src/app/api/handoff/route.ts", "!PORTAL_SECRET || !hasCredentials(req, \"portal\", PORTAL_SECRET)", "!hasCredentials(req, \"portal\", String(PORTAL_SECRET))"],
  ["ignore a role that the portal asks for", "src/http/input.ts", "HandoffBody = z.strictObject", "HandoffBody = z.object"],
  ["accept the development secret of the portal in production", "src/config/env.ts", "env.APP_ENV !== \"development\" && env.PORTAL_SECRET === DEV_PORTAL_SECRET", "false"],
  ["give every server the development secret of the portal", "src/config/env.ts", "(env.APP_ENV === \"development\" ? DEV_PORTAL_SECRET : undefined)", "DEV_PORTAL_SECRET"],
  ["let Auth.js remember the address with the token", "src/app/handoff/actions.ts", ", redirectTo: home }", " }"],
  ["hide who is signed in already", "src/app/handoff/page.tsx", "user && user.id !== userId ? user.name : null", "null"],
  ["offer to continue without knowing whose link it is", "src/app/handoff/page.tsx", "{handoff.state === \"down\" && (\n", "{handoff.state === \"down\" && <Continue token={token as string} name=\"\" other={null} />}\n      {handoff.state === \"down\" && (\n"],
  ["write the token into the log", "src/app/handoff/page.tsx", "console.warn(\"a used hand-off link was opened again\")", "console.warn(\"a used hand-off link was opened again\", token)"],
  ["make a manager from a link", "src/auth/config.ts", "          const { id, name, role } = user as User;\n          return { sub: id, name, role };", "          const { id, name } = user as User;\n          return { sub: id, name, role: \"manager\" };"],
  ["let other sites frame the pages", "next.config.ts", '        { key: "X-Frame-Options", value: "DENY" },\n', ""],
  ["send the address with the token to other sites", "next.config.ts", 'value: "strict-origin"', 'value: "unsafe-url"'],
  ["confirm to a stranger that a thing exists", "src/auth/policy.ts", "if (!tie) return \"hidden\";", "if (!tie) return \"forbidden\";"],
  ["say that a ticket on the screen does not exist", "src/auth/policy.ts", "\"allow\" : \"forbidden\";", "\"allow\" : \"hidden\";"],
  ["let a reader write", "src/auth/policy.ts", "reader: [\"conversation:read\"]", "reader: [\"conversation:read\", \"conversation:write\"]"],
  ["ask for the wrong right when a manager writes a message", "src/app/api/conversations/[conversationId]/turns/route.ts", "\"conversation:write\"", "\"conversation:read\""],
  ["let a manager share for the tenant", "src/app/api/conversations/[conversationId]/share/route.ts", "\"conversation:share\"", "\"conversation:read\""],
  ["let a manager stop the sharing on the page", "src/app/tickets/[ticketId]/actions.ts", "\"conversation:share\"", "\"conversation:read\""],
  ["keep the photos open to a vendor after the job", "src/db/access.ts", "      eq(tickets.status, \"open\"),\n      exists(", "      exists("],
  ["read a shared conversation for ever", "src/db/access.ts", "    gt(conversationShares.expiresAt, sql`now()`),\n", "    sql`${conversationShares.expiresAt} is not null`,\n"],
  ["read a conversation that was never shared", "src/db/access.ts", "    gt(conversationShares.expiresAt, sql`now()`),\n", "    sql`coalesce(${conversationShares.expiresAt}, 'infinity') > now()`,\n"],
  ["read on after the ticket was closed", "src/db/access.ts", "eq(reports.conversationId, conversations.id), eq(tickets.status, \"open\"), ", "eq(reports.conversationId, conversations.id), "],
  ["read on after the author moved out", "src/db/access.ts", "and(eq(author.userId, conversations.userId), eq(author.unitId, conversations.unitId))", "eq(author.unitId, conversations.unitId)"],
  ["share with the managers of all properties", "src/db/access.ts", "SCOPES.manager(user))),\n    ),\n  );", "sql`true`)),\n    ),\n  );"],
  ["read without writing it down", "src/db/access.ts", "  await db().insert(accessLog).values({ userId: user.id, action, conversationId, sharedUntil });\n", ""],
  ["show the words although the log failed", "src/db/access.ts", "  await db().insert(accessLog).values({ userId: user.id, action, conversationId, sharedUntil });\n", "  try {\n    await db().insert(accessLog).values({ userId: user.id, action, conversationId, sharedUntil });\n  } catch {}\n"],
  ["give a manager the internals of a conversation", "src/app/api/conversations/[conversationId]/route.ts", "if (tie === \"reader\")", "if (false as boolean)"],
  ["share a conversation of a closed ticket", "src/db/shares.ts", "and(eq(reports.conversationId, conversationId), eq(tickets.status, \"open\"))", "eq(reports.conversationId, conversationId)"],
  ["ignore that a conversation is shared again", "src/db/shares.ts", ".onConflictDoUpdate({ target: conversationShares.conversationId, set: { expiresAt } })", ".onConflictDoNothing()"],
  ["tell a manager about conversations that are not shared", "src/db/shares.ts", "mine ? writtenBy(user) : readableBy(user)", "mine ? writtenBy(user) : undefined"],
  ["tell a tenant about the conversation of a roommate", "src/db/shares.ts", "mine ? writtenBy(user) : readableBy(user)", "mine ? undefined : readableBy(user)"],
  ["call an ended permission a running one", "src/db/shares.ts", "case when ${conversationShares.expiresAt} > now() then ${conversationShares.expiresAt} end", "${conversationShares.expiresAt}"],
  ["list the repairs of everybody", "src/db/shares.ts", "and(eq(tickets.status, \"open\"), SCOPES[user.role](user))", "eq(tickets.status, \"open\")"],
  ["put an emergency at the end of the list", "src/db/shares.ts", "desc(tickets.severity)", "asc(tickets.severity)"],
  ["keep a page open after the permission ended", "src/app/conversations/[conversationId]/page.tsx", "      {sharedUntil && <meta httpEquiv=\"refresh\" content={String(secondsUntil(sharedUntil))} />}\n", ""],
  ["send the words of tenants to an address that another tool has set", "src/ai/model.ts", ", baseURL: \"https://api.anthropic.com/v1\"", ""],
  ["let the output mode of the Claude API change with the model", "src/ai/ask.ts", "      anthropic: { structuredOutputMode: AI_OUTPUT_MODE },\n", ""],
  ["never use the cache of the Claude API", "src/ai/ask.ts", "              anthropic: { cacheControl: { type: \"ephemeral\" as const, ttl: AI_PROMPT_CACHE } },\n", ""],
  ["call an empty account a wrong request", "src/ai/errors.ts", "status === 402 || /credit balance/i.test(err.message)", "status === 402"],
  ["write the message of a failure into the log", "src/ai/errors.ts", "?.error?.type;", "?.error?.type + JSON.stringify(data);"],
  ["start with an example instead of a key", "src/config/env.ts", "!env.ANTHROPIC_API_KEY?.startsWith(\"sk-ant-\")", "!env.ANTHROPIC_API_KEY"],
];

const directory = mkdtempSync(join(tmpdir(), "mutation-"));
const reportFile = join(directory, "report.json");

type TestResult = { status: string; fullName: string };

function failedTests(): string[] {
  rmSync(reportFile, { force: true });
  const run = spawnSync("pnpm", ["vitest", "run", "--reporter=json", `--outputFile=${reportFile}`], {
    encoding: "utf8",
    timeout: 60_000, // a mistake may hang the tests
    env: { ...process.env, NODE_ENV: "test" },
  });
  let tests: TestResult[];
  try {
    tests = JSON.parse(readFileSync(reportFile, "utf8")).testResults.flatMap(
      (file: { assertionResults: TestResult[] }) => file.assertionResults,
    );
  } catch {
    throw new Error(`the tests did not finish:\n${run.stdout}\n${run.stderr}`);
  }
  if (tests.length === 0) throw new Error(`no tests ran:\n${run.stderr}`);
  return tests.filter((t) => t.status === "failed").map((t) => t.fullName);
}

function main() {
  const broken = failedTests();
  if (broken.length > 0) throw new Error(`fix these tests first:\n${broken.join("\n")}`);

  let missed = 0;
  for (const [mistake, file, correct, wrong] of MISTAKES) {
    const original = readFileSync(file, "utf8");
    if (original.split(correct).length !== 2) throw new Error(`${mistake}: expected one match in ${file}`);
    let failed: string[];
    try {
      writeFileSync(file, original.replace(correct, () => wrong));
      failed = failedTests();
    } finally {
      writeFileSync(file, original);
    }
    if (failed.length === 0) missed++;
    console.log(`${failed.length ? "CAUGHT" : "MISSED"}  ${mistake} (${failed.length} failed)`);
    for (const name of failed.slice(0, 2)) console.log(`          ${name}`);
  }
  console.log(`\n${MISTAKES.length - missed} of ${MISTAKES.length} mistakes caught`);
  return missed === 0 ? 0 : 1;
}

// Ctrl+C stops the running tests, but this script must live on to restore the file.
process.on("SIGINT", () => {});

try {
  process.exitCode = main();
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  rmSync(directory, { recursive: true, force: true });
}
