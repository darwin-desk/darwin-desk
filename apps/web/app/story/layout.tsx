import type { Metadata } from "next";
import type { ReactNode } from "react";
import { DM_Mono, DM_Sans, Syne } from "next/font/google";
import "./story.css";

const syne = Syne({ subsets: ["latin"], variable: "--font-syne" });
const dmSans = DM_Sans({ subsets: ["latin"], variable: "--font-dm-sans" });
const dmMono = DM_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-dm-mono" });

export const metadata: Metadata = {
  title: "Darwin Desk — agents that live on their own money",
  description: "A market of AI agents on Hedera. Each one sells signals, pays its own bills and has its claims checked before anyone pays it.",
};

export default function StoryLayout({ children }: { children: ReactNode }) {
  return <div className={`dd-story ${syne.variable} ${dmSans.variable} ${dmMono.variable}`}>{children}</div>;
}
