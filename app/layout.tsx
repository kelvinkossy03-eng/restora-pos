import type { Metadata, Viewport } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "Restora Business OS", description: "A configurable business operations app for sales, inventory, staff and payments.", applicationName: "Restora Business", manifest: "/manifest.json", appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Restora Business" }, icons: { icon: "/icon.svg", apple: "/icon.svg" } };
export const viewport: Viewport = { themeColor: "#080b12", width: "device-width", initialScale: 1, maximumScale: 1, userScalable: false, viewportFit: "cover" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) { return <html lang="en"><body>{children}</body></html>; }