import { createRoot } from "react-dom/client";
import "./styles";
import { EventKiosk } from "@/components/kiosk/event-kiosk";

const container = document.getElementById("legacy-kiosk");
if (container?.dataset.config) {
  const props = JSON.parse(container.dataset.config) as React.ComponentProps<typeof EventKiosk>;
  delete container.dataset.config;
  createRoot(container).render(<EventKiosk {...props} frontend="legacy" />);
}
