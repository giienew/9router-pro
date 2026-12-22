import { Suspense } from "react";
import { CardSkeleton } from "@/shared/components/Loading";
import ProviderLimits from "../usage/components/ProviderLimits";
import CommunityUsageCard from "./CommunityUsageCard";

export default function QuotaPage() {
  return (
    <div className="space-y-6">
      <CommunityUsageCard providerId="kryzen-team" />
      <Suspense fallback={<CardSkeleton />}>
        <ProviderLimits />
      </Suspense>
    </div>
  );
}
