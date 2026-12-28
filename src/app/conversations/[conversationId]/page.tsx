import { orNotFound, userOf } from "@/app/load";
import { Account } from "@/auth/account";
import { requireConversation } from "@/db/access";
import { getConversation, loadMessages } from "@/db/conversations";
import { formatTime } from "@/domain/format-time";
import { idFrom } from "@/http/input";

// A conversation to read and nothing else. For a manager, every visit is written down.
export default async function ConversationPage({ params }: PageProps<"/conversations/[conversationId]">) {
  const given = (await params).conversationId;
  const user = await userOf(`/conversations/${given}`);
  const { id, sharedUntil } = await orNotFound(async () => {
    const id = idFrom(given, "conversation");
    return { id, ...(await requireConversation(user, id, "conversation:read")) };
  });
  const { home } = await getConversation(id);
  const messages = await loadMessages(id);
  return (
    <>
      {/* A page that stays open is loaded again when the permission ends, and is then not found. */}
      {sharedUntil && <meta httpEquiv="refresh" content={String(secondsUntil(sharedUntil))} />}
      <Account user={user} />
      <main>
        <h1>Conversation</h1>
        {sharedUntil && <p>Shared by the tenant until {formatTime(sharedUntil, home.timeZone)}. You can read it, but not change it.</p>}
        <div className="log">
          {/* Keys by position, so no ids reach the browser */}
          {messages.map(({ role, text }, index) => (
            <p key={index} className={role}>
              <strong>{role === "tenant" ? "Tenant" : "Assistant"}:</strong> {text}
            </p>
          ))}
        </div>
      </main>
    </>
  );
}

const secondsUntil = (end: Date) => Math.max(1, Math.ceil((end.getTime() - Date.now()) / 1000) + 1);
