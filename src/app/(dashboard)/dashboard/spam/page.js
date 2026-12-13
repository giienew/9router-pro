import { redirect } from "next/navigation";

// Spam/Abuse lives inside Admin (embedded SpamRankingClient).
// Standalone menu removed to avoid duplication; old links land in Admin Traffic.
export default function SpamPage() {
  redirect("/dashboard/admin?tab=traffic");
}
