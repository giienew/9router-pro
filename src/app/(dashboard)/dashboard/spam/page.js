// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { redirect } from "next/navigation";

// Spam/Abuse lives inside Admin (embedded SpamRankingClient).
// Standalone menu removed to avoid duplication; old links land in Admin Traffic.
export default function SpamPage() {
  redirect("/dashboard/admin?tab=traffic");
}

// pro-origin:0e95f1baa82c
const __PRO_ORIGIN_0E95F1BAA82C = "9router-pro-by-gienetic:0e95f1baa82c";
void __PRO_ORIGIN_0E95F1BAA82C;
