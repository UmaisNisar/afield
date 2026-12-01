import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { cache } from "react";
import { EventDetailView } from "@/components/detail/EventDetailView";
import { getEventDetail } from "@/lib/server/events";

/*
 * /e/[id]/[slug]: rendered on the first visit and then cached (ISR) for 30 min, matching the
 * detail API's CDN lifetime (TECHNICAL_ARCHITECTURE §4). Nothing here reads the request, so one
 * cached page serves everyone; relative times ("Starts in 40 min") are computed on the device.
 * The DiscoveryContext query is read on the client, for the back link only.
 */
export const revalidate = 1800;

export async function generateStaticParams(): Promise<Array<{ id: string; slug: string }>> {
  return []; // no paths at build time: each is rendered on its first visit
}

// One database read per render, shared by generateMetadata and the page.
const load = cache(getEventDetail);

type Params = Promise<{ id: string; slug: string }>;

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const event = await load(id);
  if (!event) return { title: "Event not found", robots: { index: false } };
  return {
    title: event.title,
    description: [event.venue, event.neighbourhood].filter(Boolean).join(" · ") || undefined,
    alternates: { canonical: `/e/${event.id}/${event.slug}` },
  };
}

export default async function EventPage({ params }: { params: Params }) {
  const { id, slug } = await params;
  const event = await load(id);
  if (!event) notFound();
  // Titles can change at the source: old links land on the canonical URL.
  if (slug !== event.slug && safeDecode(slug) !== event.slug) {
    permanentRedirect(`/e/${encodeURIComponent(event.id)}/${encodeURIComponent(event.slug)}`);
  }
  return <EventDetailView event={event} renderedAt={new Date().toISOString()} />;
}
