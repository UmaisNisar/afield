"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { ButtonLink } from "@/components/Button";
import { parseDiscoveryContext, withContext } from "@/lib/discovery-context";

function WithContext({ label }: { label: string }) {
  return <ButtonLink href={withContext("/", parseDiscoveryContext(useSearchParams()))}>{label}</ButtonLink>;
}

/** "Back to Discover", keeping the horizon, filters and search from the current URL. */
export function BackToDiscover({ label = "Back to Discover" }: { label?: string }) {
  return (
    <Suspense fallback={<ButtonLink href="/">{label}</ButtonLink>}>
      <WithContext label={label} />
    </Suspense>
  );
}
