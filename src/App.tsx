import "./App.css";
import { BrowserRouter, useLocation, useNavigate } from "react-router-dom";
import { DialogProvider } from "./services/providers/DialogProvider";
import AppRoutes from "./routes/AppRoutes";
import { DrawerShellProvider } from "./services/providers/DrawerShellProvider";

import { App as NativeApp } from "@capacitor/app";
import { StatusBar } from "@capacitor/status-bar";
import { Capacitor } from "@capacitor/core";
import { useEffect } from "react";
import { runTopBackHandler } from "./services/backButton";
import { CanvasDataProvider } from "./services/providers/CanvasDataProvider";
import { SettingsProvider } from "./services/providers/SettingsProvider";
import AdsSettingsProvider from "./services/providers/AdsSettingsProvider";
import { ColorPaletteProvider } from "./components/color-picker/ColorPalette";

/** Android back: close the top overlay, then return home, then leave the app. */
const BackButton = () => {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const handle = NativeApp.addListener("backButton", () => {
      if (runTopBackHandler()) return;
      if (pathname === "/") NativeApp.minimizeApp();
      else navigate("/");
    });
    return () => {
      handle.then((h) => h.remove());
    };
  }, [navigate, pathname]);

  return null;
};

function App() {
  useEffect(() => {
    const enableFullscreen = async () => {
      if (!Capacitor.isNativePlatform()) return;

      try {
        await StatusBar.hide();
      } catch (error) {
        console.warn("StatusBar.hide failed", error);
      }
    };

    enableFullscreen();
  }, []);
  return (
    <div className="h-screen w-full flex flex-col">
      <BrowserRouter>
        <BackButton />
        <AdsSettingsProvider>
          <SettingsProvider>
            <DialogProvider>
              <ColorPaletteProvider>
                <CanvasDataProvider>
                  <DrawerShellProvider>
                    <AppRoutes />
                  </DrawerShellProvider>
                </CanvasDataProvider>
              </ColorPaletteProvider>
            </DialogProvider>
          </SettingsProvider>
        </AdsSettingsProvider>
      </BrowserRouter>
    </div>
  );
}

export default App;
