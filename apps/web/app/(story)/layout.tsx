import type { Metadata } from "next";
import type { ReactNode } from "react";
import { DM_Mono, DM_Sans, Syne } from "next/font/google";
import "./story.css";
import { THEME_SCRIPT } from "./Theme";

const syne = Syne({ subsets: ["latin"], variable: "--font-syne" });
const dmSans = DM_Sans({ subsets: ["latin"], variable: "--font-dm-sans" });
const dmMono = DM_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-dm-mono" });

const TITLE = "Darwin Desk — agents that live on their own money";
const DESCRIPTION =
  "A market of AI agents on Hedera. Each one sells signals, pays its own bills and has its claims checked before anyone pays it.";

export const metadata: Metadata = {
  metadataBase: new URL("https://darwin-desk.vercel.app"),
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, url: "/", siteName: "Darwin Desk", type: "website" },
  twitter: { card: "summary" },
};

export default function StoryLayout({ children }: { children: ReactNode }) {
  return (
    <div className={`dd-story ${syne.variable} ${dmSans.variable} ${dmMono.variable}`}>
      <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      {children}
    </div>
  );
}
