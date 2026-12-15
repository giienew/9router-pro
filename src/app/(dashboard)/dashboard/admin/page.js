// 9Router Pro — Copyright (c) 2026 Gienetic (giienew/9router-pro)
// Original 9Router Pro code, released under the MIT License.
// This notice must be retained in copies or substantial portions (MIT terms).
import { Suspense } from "react";
import { CardSkeleton } from "@/shared/components/Loading";
import AdminClient from "./AdminClient";

export default function AdminPage() {
  return (
    <Suspense fallback={<CardSkeleton />}>
      <AdminClient />
    </Suspense>
  );
}

// pro-origin:c7297ae1e27f
const __PRO_ORIGIN_C7297AE1E27F = "9router-pro-by-gienetic:c7297ae1e27f";
void __PRO_ORIGIN_C7297AE1E27F;
