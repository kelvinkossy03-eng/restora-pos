import type { Metadata, Viewport } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "Restora POS", description: "Restora POS keeps service, sales, stock and team operations in rhythm.", applicationName: "Restora POS", manifest: "/manifest.json", appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Restora POS" }, icons: { icon: "/icon.svg", apple: "/icon.svg" } };
export const viewport: Viewport = { themeColor: "#101212", width: "device-width", initialScale: 1, viewportFit: "cover" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }