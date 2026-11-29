import { NextResponse } from "next/server";
import { NO_STORE } from "@/lib/server/http";
import { staffRoute } from "@/lib/server/staff-route";
import { toStaffThread, type ConsoleData } from "@/lib/inquiry/admin";
import {
  getInquiry,
  getInquiryEnv,
  sweepInquirySoon,
  telegramWebhookUrl,
} from "@/lib/inquiry/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Staff: every conversation (waiting first), the last day's failures, and what is set up. */
export const GET = staffRoute("admin_inquiries", async () => {
  sweepInquirySoon();
  const env = getInquiryEnv();
  const { threads, incidents } = await getInquiry().console();
  const data: ConsoleData = {
    threads: threads.map(toStaffThread),
    incidents,
    setup: {
      telegram: env.telegram ? "on" : env.telegramProblem ? "problem" : "off",
      telegramProblem: env.telegramProblem,
      ai: env.ai ? "on" : env.aiProblem ? "problem" : "off",
      aiProblem: env.aiProblem,
      aiName: env.ai ? (env.ai.kind === "mock" ? "mock" : `${env.ai.id} · ${env.ai.model}`) : null,
      aiFallbackProblem: env.aiFallbackProblem,
      webhookUrl: telegramWebhookUrl(),
    },
  };
  return NextResponse.json(data, { headers: NO_STORE });
});
