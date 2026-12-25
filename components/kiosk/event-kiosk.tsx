"use client";

import { eventServer } from "./event-server";
import { KioskApp } from "./kiosk-app";

type Props = Omit<React.ComponentProps<typeof KioskApp>, "mode" | "server">;

/** The booth with its server (/kiosk and its legacy renderer): uploads, QR, wall, help. */
export function EventKiosk(props: Props) {
  return <KioskApp {...props} mode="event" server={eventServer} />;
}
