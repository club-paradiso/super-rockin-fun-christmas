// @vitest-environment node
import { MemoryInquiryStore } from "@/lib/inquiry/store";
import { inquiryStoreContract } from "../helpers/inquiry-contract";

inquiryStoreContract("memory", async () => new MemoryInquiryStore());
