import type { Metadata, Viewport } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "Restora POS", description: "A configurable business operations app for sales, inventory, staff and payments.", applicationName: "Restora POS", manifest: "/manifest.json", appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Restora POS" }, icons: { icon: "/icon.svg", apple: "/icon.svg" } };
export const viewport: Viewport = { themeColor: "#0c0d0f", width: "device-width", initialScale: 1, maximumScale: 1, userScalable: false, viewportFit: "cover" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }