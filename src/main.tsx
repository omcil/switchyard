import { createRoot } from "react-dom/client";
import { App } from "./app";
import { Guard } from "./items";
import { start } from "./store";
import "./styles.css";

const root = createRoot(document.getElementById("root")!);
start().then(
  () => root.render(<Guard><App /></Guard>),
  (e) => root.render(<div className="empty"><p>Switchyard could not start. {String(e)}</p></div>),
);
