import "hosanna-ui/styles.css";
import "@morphscreen/ui/morphscreenui.css";
import "./app.css";
import { ThemeProvider, ToastProvider } from "hosanna-ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { Router } from "./router.tsx";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <ThemeProvider defaultTheme="dark">
      <ToastProvider position="bottom-center">
        <Router>
          <App />
        </Router>
      </ToastProvider>
    </ThemeProvider>
  </StrictMode>,
);
