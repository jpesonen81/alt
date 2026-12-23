/* @refresh reload */
import { render } from "solid-js/web";
import App from "./App";
import "open-props/style";
import "open-props/normalize";
import "open-props/durations";
import "./styles.css";

const root = document.getElementById("root");

if (!root) {
  throw new Error("Root element #root was not found");
}

render(() => <App />, root);
