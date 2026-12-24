/* @refresh reload */
import { render } from "solid-js/web";
import App from "./App";
import { initSentry } from "./lib/sentry";
import "open-props/style";
import "open-props/normalize";
import "open-props/durations";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-700.css";
import "./styles.css";

initSentry();

const root = document.getElementById("root");

if (!root) {
  throw new Error("Root element #root was not found");
}

render(() => <App />, root);
