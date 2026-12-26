import "./theme/themeInit";
import { MotionProvider } from "@madronis/motion";
import { Toaster, ToastProvider, TooltipProvider } from "@madronis/react";
import { ThemeProvider } from "@madronis/themes";
import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { ThemeAttributesBridge } from "./theme/ThemeAttributesBridge";
import "./styles/app.css";

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Missing #root mount element.");
}

createRoot(rootElement).render(
  <React.StrictMode>
    <ThemeProvider config={{ defaultAccent: "purple", defaultMode: "dark" }}>
      <ThemeAttributesBridge />
      <MotionProvider>
        <TooltipProvider>
          <ToastProvider>
            <ErrorBoundary>
              <App />
            </ErrorBoundary>
            <Toaster />
          </ToastProvider>
        </TooltipProvider>
      </MotionProvider>
    </ThemeProvider>
  </React.StrictMode>,
);
