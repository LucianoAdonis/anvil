import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { watchFirstFrame } from "./lib/startup";
import { initTheme } from "./lib/theme";
import { initTextSize, watchTextSize } from "./lib/textSize";
import { initLang } from "./lib/i18n";
import { resumeSetup } from "./lib/setupAll";
import { ErrorBoundary, installGlobalErrorLogging } from "./components/ErrorBoundary";

// Paint the saved theme before anything renders.
initTheme();

async function start() {
  // Outside Tauri (a plain browser) there is no backend: use the browser preview mock.
  if (!("__TAURI_INTERNALS__" in window)) {
    const { installBrowserPreview } = await import("./lib/devMock");
    installBrowserPreview();
  } else {
    watchFirstFrame();
    // A plain browser has its own zoom; the app window needs these.
    initTextSize();
    watchTextSize();
  }
  installGlobalErrorLogging();
  await initLang();
  void resumeSetup();
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <ErrorBoundary area="Anvil" root>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

void start();
