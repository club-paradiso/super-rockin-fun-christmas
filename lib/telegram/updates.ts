/**
 * Reading one webhook update. Pure. Only what the 문의 채팅 needs is kept: a text message from a
 * person, in which chat, and which message it answers. Everything else an update can carry
 * (edits, joins, photos, polls, other bots) is "ignore".
 */
export interface StaffMessage {
  updateId: number;
  chatId: string;
  messageId: number;
  /** The message this one was sent as a reply to, or null for a plain message. */
  replyToMessageId: number | null;
  /**
   * True when that message was written by a person: staff answering each other in the chat, which
   * is no business of ours. False for a bot's message, and when Telegram did not say.
   */
  replyToPerson: boolean;
  text: string;
  /** For the staff console only ("텔레그램 · 이름"). Never shown to a visitor. */
  fromName: string;
}

export type ParsedUpdate =
  | { kind: "message"; message: StaffMessage }
  /** A reply that carries no text (a photo, a sticker, a voice note). */
  | {
      kind: "not_text";
      updateId: number;
      chatId: string;
      messageId: number;
      isReply: boolean;
      replyToPerson: boolean;
    }
  | { kind: "ignore" };

export function parseUpdate(body: unknown): ParsedUpdate {
  if (!body || typeof body !== "object") return { kind: "ignore" };
  const u = body as { update_id?: unknown; message?: unknown };
  if (typeof u.update_id !== "number" || !u.message || typeof u.message !== "object")
    return { kind: "ignore" };
  const m = u.message as {
    message_id?: unknown;
    chat?: { id?: unknown };
    from?: { is_bot?: unknown; first_name?: unknown };
    text?: unknown;
    reply_to_message?: { message_id?: unknown; from?: { is_bot?: unknown } };
    new_chat_members?: unknown;
    left_chat_member?: unknown;
  };
  if (
    typeof m.message_id !== "number" ||
    (typeof m.chat?.id !== "number" && typeof m.chat?.id !== "string")
  )
    return { kind: "ignore" };
  // Our own messages and other bots; people joining or leaving the group.
  if (m.from?.is_bot === true || m.new_chat_members || m.left_chat_member)
    return { kind: "ignore" };
  const chatId = String(m.chat.id);
  const replyTo =
    typeof m.reply_to_message?.message_id === "number" ? m.reply_to_message.message_id : null;
  const replyToPerson = replyTo !== null && m.reply_to_message?.from?.is_bot === false;
  if (typeof m.text !== "string" || !m.text.trim())
    return {
      kind: "not_text",
      updateId: u.update_id,
      chatId,
      messageId: m.message_id,
      isReply: replyTo !== null,
      replyToPerson,
    };
  return {
    kind: "message",
    message: {
      updateId: u.update_id,
      chatId,
      messageId: m.message_id,
      replyToMessageId: replyTo,
      replyToPerson,
      text: m.text.trim(),
      fromName: typeof m.from?.first_name === "string" ? m.from.first_name.slice(0, 40) : "",
    },
  };
}

/** "/note 내용", "/close", "/close@our_bot": the command and what follows it. */
export function parseCommand(text: string): { command: "note" | "close"; rest: string } | null {
  const m = text.match(/^\/(note|close)(?:@\w+)?(?:\s+([\s\S]*))?$/i);
  return m ? { command: m[1]!.toLowerCase() as "note" | "close", rest: (m[2] ?? "").trim() } : null;
}
