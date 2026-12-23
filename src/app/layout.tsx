import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Sanctiva - Enterprise AI Platform",
  description: "Enterprise AI platform for research, development, automation, and business productivity.",
  icons: {
    icon: "/icon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark">
      <body className="bg-[#080C14] text-slate-100 antialiased selection:bg-cyan-500 selection:text-black">
        {children}
      </body>
    </html>
  );
}
