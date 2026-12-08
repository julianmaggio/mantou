import type { ReactNode } from "react";
import type { Metadata } from "@core/client/meta";
import { RouteProgress } from "@core/client/RouteProgress";
import { useThemeShortcut } from "@core/client/theme";
import "@/styles/main.scss";

export const metadata: Metadata = {
  metadataBase: "https://example.com",
  title: {
    default: "Mantou",
    template: "%s — Mantou",
  },
  description:
    "Full-stack Bun, ElysiaJS, Vite, and React starter with file-based routing and SSG prerendering.",
  openGraph: {
    type: "website",
    siteName: "Mantou",
    locale: "en_US",
  },
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#fafaf9" },
    { media: "(prefers-color-scheme: dark)", color: "#141413" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  useThemeShortcut("d");

  return (
    <>
      <RouteProgress />
      {children}
    </>
  );
}
