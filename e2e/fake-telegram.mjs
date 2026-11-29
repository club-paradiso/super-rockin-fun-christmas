// The stand-in Telegram of the E2E run: `node e2e/fake-telegram.mjs <port>`.
//
// The E2E servers are pointed at it by TELEGRAM_API_ROOT (e2e/env.ts), so a test run never calls
// the real Telegram. It is up for the whole run, started by the Playwright config, because two
// features send to the one staff chat: photo-review alerts (lib/notify, D127) from any spec that
// leaves a photo waiting for a person, and 문의 채팅 (lib/inquiry, D128) from e2e/help.spec.ts.
// It answers every Bot API method with ok and remembers what was sent; a spec reads that back
// from GET /__fake/sent. Nothing here is a real credential or reaches a network.
import { createServer } from "node:http";

const port = Number(process.argv[2]);
if (!Number.isInteger(port) || port <= 0) {
  console.error("usage: node e2e/fake-telegram.mjs <port>");
  process.exit(2);
}

/** @type {{ id: number, method: string, text: string, replyTo: number | null }[]} */
const sent = [];
/** @type {Record<string, unknown> | null} */
let webhook = null;
let nextMessageId = 7000;

createServer((req, res) => {
  /** @type {Buffer[]} */
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const answer = (/** @type {unknown} */ value) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(value));
    };
    if (req.url === "/__fake/sent") return answer({ sent, webhook });

    const method = req.url?.split("/").pop() ?? "";
    // sendPhoto arrives as a form (a picture and its caption): only JSON bodies are read.
    /** @type {Record<string, any>} */
    let body = {};
    if (String(req.headers["content-type"] ?? "").includes("application/json")) {
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        body = {};
      }
    }
    /** @type {unknown} */
    let result = true;
    if (method === "sendMessage" || method === "sendPhoto") {
      const id = nextMessageId++;
      sent.push({
        id,
        method,
        text: typeof body.text === "string" ? body.text : "",
        replyTo:
          typeof body.reply_parameters?.message_id === "number"
            ? body.reply_parameters.message_id
            : null,
      });
      result = { message_id: id };
    } else if (method === "setWebhook") webhook = body;
    else if (method === "getWebhookInfo")
      result = { url: webhook?.url ?? "", pending_update_count: 0 };
    answer({ ok: true, result });
  });
}).listen(port, "127.0.0.1", () => console.log(`fake telegram on 127.0.0.1:${port}`));
