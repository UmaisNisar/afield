import type { Metadata } from "next";
import { SavedScreen } from "./SavedScreen";

export const metadata: Metadata = { title: "Saved" };

export default function SavedPage() {
  return <SavedScreen />;
}
