import { kioskProbe } from "@/lib/kiosk/frontend-html";

export const dynamic = "force-dynamic";

export const GET = (request: Request) => kioskProbe(request, "/booth");
