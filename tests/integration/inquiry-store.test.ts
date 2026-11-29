// @vitest-environment node
import { describe } from "vitest";
import { createInquiryClient, SupabaseInquiryStore } from "@/lib/inquiry/supabase-store";
import { inquiryStoreContract } from "../helpers/inquiry-contract";

/**
 * The 문의 채팅 store on a real Supabase stack (tables, functions and grants of
 * supabase/migrations/20261129090000_inquiry_chat.sql, through PostgREST as the service role).
 * Skipped unless `npm run test:supabase` provides the stack.
 */
const url = process.env.SUPABASE_TEST_URL;
const key = process.env.SUPABASE_TEST_SERVICE_ROLE_KEY;

describe.skipIf(!url || !key)("Supabase inquiry store (integration)", () => {
  inquiryStoreContract(
    "supabase",
    async () => new SupabaseInquiryStore(createInquiryClient({ url: url!, serviceRoleKey: key! })),
  );
});
