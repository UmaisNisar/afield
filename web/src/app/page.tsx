import { connection } from "next/server";
import { DiscoverScreen } from "@/components/discover/DiscoverScreen";
import { parseDiscoveryContext, serialiseDiscoveryContext } from "@/lib/discovery-context";

export default async function DiscoverPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Rendered per request: the contextual title depends on the current Toronto time.
  await connection();
  const query = serialiseDiscoveryContext(parseDiscoveryContext(await searchParams));
  return <DiscoverScreen initialNow={new Date().toISOString()} initialQuery={query} />;
}
