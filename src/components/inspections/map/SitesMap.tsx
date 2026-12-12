"use client";

import { adminRoutes } from "@/lib/admin/routes";
import "maplibre-gl/dist/maplibre-gl.css";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MlMap, MapLayerMouseEvent } from "maplibre-gl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { boundsOf } from "@/lib/inspections/map";
import { groupSitesByLocation, siteGroupsGeoJSON, siteTooltip, type MapSite, type SiteGroup } from "@/lib/inspections/site-map";
import { isFatalMapError, mapErrorDetail } from "@/lib/maplibre/map-errors";
import { WORKER_URL_PATH } from "@/lib/maplibre/worker-url";
import { FONT, nexusStyle, satelliteStyle } from "./nexus-style";

maplibregl.setWorkerUrl(`${WORKER_URL_PATH}?v=${maplibregl.getVersion()}`);

const SOURCE = "parks";
const LAYERS = { clusters: "parks-clusters", clusterCount: "parks-cluster-count", points: "parks-points", pointCount: "parks-point-count" };
/** Azul de acento NEXUS (--accent-primary). */
const PARK_COLOR = "#2F7BFD";
const SITE_PATH = adminRoutes.parks;

function tipContent(group: SiteGroup): HTMLElement {
  const { title, lines } = siteTooltip(group);
  const el = document.createElement("div");
  const t = document.createElement("div");
  t.style.fontWeight = "600";
  t.textContent = title;
  el.append(t);
  for (const line of lines.slice(0, 8)) {
    const l = document.createElement("div");
    l.className = "nexus-map-tip-status";
    l.textContent = line;
    el.append(l);
  }
  if (lines.length > 8) {
    const more = document.createElement("div");
    more.className = "nexus-map-tip-status";
    more.textContent = `y ${lines.length - 8} más`;
    el.append(more);
  }
  return el;
}

/** Fuente agrupada y capas de parques; se vuelven a poner tras cambiar de estilo (setStyle las borra). */
function addParkLayers(map: MlMap, data: ReturnType<typeof siteGroupsGeoJSON>) {
  if (map.getSource(SOURCE)) return;
  map.addSource(SOURCE, {
    type: "geojson",
    data,
    cluster: true,
    clusterRadius: 36,
    clusterMaxZoom: 9,
    clusterProperties: { parks: ["+", ["get", "parks"]] },
  });
  map.addLayer({
    id: LAYERS.clusters,
    type: "circle",
    source: SOURCE,
    filter: ["has", "point_count"],
    paint: {
      "circle-color": PARK_COLOR,
      "circle-opacity": 0.85,
      "circle-radius": ["step", ["get", "parks"], 14, 5, 18, 15, 23],
      "circle-stroke-width": 2,
      "circle-stroke-color": "#F8FAFC",
    },
  });
  map.addLayer({
    id: LAYERS.clusterCount,
    type: "symbol",
    source: SOURCE,
    filter: ["has", "point_count"],
    layout: { "text-field": ["to-string", ["get", "parks"]], "text-font": FONT, "text-size": 12, "text-allow-overlap": true },
    paint: { "text-color": "#FFFFFF" },
  });
  map.addLayer({
    id: LAYERS.points,
    type: "circle",
    source: SOURCE,
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-color": PARK_COLOR,
      "circle-radius": ["case", [">", ["get", "parks"], 1], 11, 7],
      "circle-stroke-width": 2,
      "circle-stroke-color": "#F8FAFC",
    },
  });
  map.addLayer({
    id: LAYERS.pointCount,
    type: "symbol",
    source: SOURCE,
    filter: ["all", ["!", ["has", "point_count"]], [">", ["get", "parks"], 1]],
    layout: { "text-field": ["to-string", ["get", "parks"]], "text-font": FONT, "text-size": 11, "text-allow-overlap": true },
    paint: { "text-color": "#FFFFFF" },
  });
}

/** Mapa de México con un punto por parque (nunca turbinas). Clic: abre el parque, lista los del punto o acerca el grupo. */
export default function SitesMap({ sites, satelliteEnabled }: { sites: MapSite[]; satelliteEnabled: boolean }) {
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const [satellite, setSatellite] = useState(false);
  const [picked, setPicked] = useState<SiteGroup | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  const { groups, unlocated } = useMemo(() => groupSitesByLocation(sites), [sites]);
  const data = useMemo(() => siteGroupsGeoJSON(groups), [groups]);
  const byKey = useMemo(() => new Map(groups.map((g) => [g.key, g])), [groups]);

  const dataRef = useRef(data);
  const byKeyRef = useRef(byKey);
  const routerRef = useRef(router);
  useEffect(() => {
    dataRef.current = data;
    byKeyRef.current = byKey;
    routerRef.current = router;
  });

  // El mapa se crea una vez; los datos nuevos (filtro de organización) se cargan con setData.
  useEffect(() => {
    if (!box.current) return;
    const bounds = boundsOf(groups);
    let map: MlMap;
    try {
      map = new maplibregl.Map({
        container: box.current,
        style: nexusStyle(),
        ...(bounds ? { bounds, fitBoundsOptions: { padding: 50, maxZoom: 8 } } : { center: [-102, 23] as [number, number], zoom: 4 }),
        attributionControl: { compact: false },
      });
    } catch (err) {
      console.error("[mapa de parques] No se pudo crear el mapa", err);
      setFailure(mapErrorDetail(err));
      return;
    }
    mapRef.current = map;
    let loaded = false;
    let dead = false;
    map.once("load", () => {
      loaded = true;
    });
    map.on("error", (ev) => {
      console.error("[mapa de parques] error de MapLibre", ev.error ?? ev);
      if (dead || !isFatalMapError(ev, { loaded })) return;
      dead = true;
      setFailure(mapErrorDetail(ev));
      map.remove();
      mapRef.current = null;
    });
    map.on("style.load", () => addParkLayers(map, dataRef.current));
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

    const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14, className: "nexus-map-tip" });
    const groupAt = (e: MapLayerMouseEvent) => byKeyRef.current.get(String(e.features?.[0]?.properties?.key ?? ""));

    map.on("mouseenter", LAYERS.points, (e) => {
      map.getCanvas().style.cursor = "pointer";
      const g = groupAt(e);
      if (g) tip.setLngLat([g.lon, g.lat]).setDOMContent(tipContent(g)).addTo(map);
    });
    map.on("mouseleave", LAYERS.points, () => {
      map.getCanvas().style.cursor = "";
      tip.remove();
    });
    map.on("mouseenter", LAYERS.clusters, () => {
      map.getCanvas().style.cursor = "pointer";
    });
    map.on("mouseleave", LAYERS.clusters, () => {
      map.getCanvas().style.cursor = "";
    });
    map.on("click", LAYERS.points, (e) => {
      const g = groupAt(e);
      if (!g) return;
      tip.remove();
      if (g.sites.length === 1) routerRef.current.push(`${SITE_PATH}/${g.sites[0]!.id}`);
      else setPicked(g);
    });
    map.on("click", LAYERS.clusters, async (e) => {
      const f = e.features?.[0];
      const id = f?.properties?.cluster_id;
      if (f?.geometry.type !== "Point" || typeof id !== "number") return;
      const source = map.getSource<GeoJSONSource>(SOURCE);
      if (!source) return;
      try {
        const zoom = await source.getClusterExpansionZoom(id);
        map.easeTo({ center: f.geometry.coordinates as [number, number], zoom });
      } catch (err) {
        console.error("[mapa de parques] no se pudo acercar el grupo", err);
      }
    });

    return () => {
      dead = true;
      tip.remove();
      if (mapRef.current === map) {
        map.remove();
        mapRef.current = null;
      }
    };
  }, []);

  // Cambio de filtro: nuevos puntos y encuadre.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.getSource<GeoJSONSource>(SOURCE)?.setData(data);
    const bounds = boundsOf(groups);
    if (bounds) map.fitBounds(bounds, { padding: 50, maxZoom: 8, duration: 0 });
    setPicked(null);
  }, [data, groups]);

  function toggleSatellite() {
    const key = process.env.NEXT_PUBLIC_ESRI_API_KEY;
    const map = mapRef.current;
    if (!map || !key) return;
    const next = !satellite;
    setSatellite(next);
    map.setStyle(next ? satelliteStyle(key) : nexusStyle());
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="panel relative h-[max(24rem,55dvh)] overflow-hidden">
        <div ref={box} className="h-full w-full" aria-label="Mapa de parques" role="region" />
        {failure && (
          <div role="alert" className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-surface-layer p-6 text-center text-sm">
            <p className="font-medium">No se pudo cargar el mapa. La lista de parques sigue abajo.</p>
            <details className="max-w-full text-xs text-foreground-muted">
              <summary className="cursor-pointer">Detalle técnico</summary>
              <p className="mt-1 break-words">{failure}</p>
            </details>
          </div>
        )}
        {satelliteEnabled && !failure && (
          <button
            type="button"
            onClick={toggleSatellite}
            className="absolute bottom-8 left-3 z-10 rounded border border-border-subtle bg-surface-layer px-2.5 py-1.5 text-xs hover:bg-surface-raised"
          >
            {satellite ? "Sencilla" : "Satélite"}
          </button>
        )}
        {picked && !failure && (
          <div className="absolute left-3 top-3 z-10 w-64 max-w-[calc(100%-1.5rem)] rounded border border-border-subtle bg-surface-layer p-3 text-sm shadow-lg">
            <div className="flex items-center justify-between gap-2">
              <span className="label-caps">{picked.sites.length} parques en este punto</span>
              <button type="button" onClick={() => setPicked(null)} className="text-foreground-muted hover:text-foreground" aria-label="Cerrar">
                ×
              </button>
            </div>
            <ul className="mt-2 divide-y divide-border-subtle">
              {picked.sites.map((s) => (
                <li key={s.id}>
                  <Link href={`${SITE_PATH}/${s.id}`} className="flex justify-between gap-2 py-1.5 hover:underline">
                    <span className="truncate">{s.name}</span>
                    <span className="tabular whitespace-nowrap text-xs text-foreground-muted">{s.assets}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
        {groups.length === 0 && !failure && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-foreground-muted">
            Ningún parque tiene ubicación.
          </div>
        )}
      </div>
      {unlocated.length > 0 && (
        <p className="text-xs text-foreground-muted">
          {unlocated.length === 1 ? "1 sitio sin ubicación" : `${unlocated.length} sitios sin ubicación`}:{" "}
          {unlocated.map((s) => s.name).join(", ")}
        </p>
      )}
    </div>
  );
}
