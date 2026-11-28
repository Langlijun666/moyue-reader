import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AppErrorBoundary } from "./components/AppErrorBoundary";
import { installGlobalDiagnostics } from "./lib/diagnostics";
import { IS_ANDROID } from "./lib/platform";
import { recoverPendingRestore, RestoreRecoveryError } from "./lib/backup";
import "./styles.css";

if (IS_ANDROID) {
  document.documentElement.dataset.platform = "android";
}

installGlobalDiagnostics();

const root = ReactDOM.createRoot(document.getElementById("root")!);

async function start() {
  try {
    await recoverPendingRestore();
  } catch (error) {
    console.error(error);
    if (error instanceof RestoreRecoveryError) {
      root.render(
        <main className="empty-state" role="alert">
          <p>{error.message}</p>
          <button className="button button--primary" onClick={() => window.location.reload()}>
            重试回滚
          </button>
        </main>,
      );
      return;
    }
  }
  root.render(
    <React.StrictMode>
      <AppErrorBoundary>
        <App />
      </AppErrorBoundary>
    </React.StrictMode>,
  );
}

void start();
