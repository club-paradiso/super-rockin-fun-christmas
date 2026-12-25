import { createRoot } from "react-dom/client";
import "./styles";
import { LocalKiosk, type LocalKioskProps } from "@/components/kiosk/local-kiosk";

// The local booth (/booth) for iPadOS 15: its own bundle, so nothing of the event booth's server
// side is in it (tests/unit/local-booth-bundle.test.ts).
const container = document.getElementById("legacy-kiosk");
if (container?.dataset.config) {
  const props = JSON.parse(container.dataset.config) as LocalKioskProps;
  delete container.dataset.config;
  createRoot(container).render(<LocalKiosk {...props} frontend="legacy" />);
}
