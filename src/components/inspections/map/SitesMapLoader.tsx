"use client";

import dynamic from "next/dynamic";
import type { MapSite } from "@/lib/inspections/site-map";

const SitesMap = dynamic(() => import("./SitesMap"), {
  ssr: false,
  loading: () => <div className="panel h-[max(24rem,55dvh)] animate-pulse" />,
});

/** Carga MapLibre solo en Sitios; el botón Satélite aparece si hay NEXT_PUBLIC_ESRI_API_KEY. */
export function SitesMapLoader({ sites }: { sites: MapSite[] }) {
  return <SitesMap sites={sites} satelliteEnabled={!!process.env.NEXT_PUBLIC_ESRI_API_KEY} />;
}
