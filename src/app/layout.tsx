import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Rental Maintenance Assistant",
  description: "Report a problem in your home and follow the repair.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
