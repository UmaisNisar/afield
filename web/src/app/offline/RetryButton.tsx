"use client";

import { Button } from "@/components/Button";

export function RetryButton() {
  return <Button onClick={() => window.location.reload()}>Try again</Button>;
}
