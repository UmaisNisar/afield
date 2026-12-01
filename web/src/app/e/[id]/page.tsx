import { notFound, permanentRedirect } from "next/navigation";
import { getEventDetail } from "@/lib/server/events";

export const revalidate = 1800;

export async function generateStaticParams(): Promise<Array<{ id: string }>> {
  return [];
}

/** /e/[id] without a slug: send it to the canonical /e/[id]/[slug]. */
export default async function EventIdOnly({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const event = await getEventDetail(id);
  if (!event) notFound();
  permanentRedirect(`/e/${encodeURIComponent(event.id)}/${encodeURIComponent(event.slug)}`);
}
