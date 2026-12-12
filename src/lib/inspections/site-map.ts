/** Mapa de parques (página Sitios): un punto por sitio, nunca turbinas. */

export type MapSite = {
  id: string;
  name: string;
  state: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  /** Número de máquinas (activos) del sitio. */
  assets: number;
};

/** Sitios que comparten exactamente la misma coordenada (p. ej. La Venta I–III). */
export type SiteGroup = { key: string; lat: number; lon: number; sites: MapSite[] };

export type SiteFeature = {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [number, number] };
  properties: { key: string; parks: number };
};
export type SiteFeatureCollection = { type: "FeatureCollection"; features: SiteFeature[] };

const byName = (a: MapSite, b: MapSite) => a.name.localeCompare(b.name, "es");

/** Agrupa por coordenada (5 decimales ≈ 1 m) y separa los sitios sin ubicación. */
export function groupSitesByLocation(sites: MapSite[]): { groups: SiteGroup[]; unlocated: MapSite[] } {
  const groups = new Map<string, SiteGroup>();
  const unlocated: MapSite[] = [];
  for (const s of sites) {
    if (s.lat == null || s.lon == null) {
      unlocated.push(s);
      continue;
    }
    const key = `${s.lat.toFixed(5)},${s.lon.toFixed(5)}`;
    const g = groups.get(key);
    if (g) g.sites.push(s);
    else groups.set(key, { key, lat: s.lat, lon: s.lon, sites: [s] });
  }
  for (const g of groups.values()) g.sites.sort(byName);
  return { groups: [...groups.values()], unlocated: unlocated.sort(byName) };
}

/** GeoJSON para la fuente agrupada de MapLibre; `parks` se suma en los grupos. */
export function siteGroupsGeoJSON(groups: SiteGroup[]): SiteFeatureCollection {
  return {
    type: "FeatureCollection",
    features: groups.map((g) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [g.lon, g.lat] },
      properties: { key: g.key, parks: g.sites.length },
    })),
  };
}

/** Texto del recuadro al pasar el cursor sobre un punto. */
export function siteTooltip(group: SiteGroup): { title: string; lines: string[] } {
  if (group.sites.length > 1) return { title: `${group.sites.length} parques`, lines: group.sites.map((s) => s.name) };
  const s = group.sites[0]!;
  const place = [s.state, s.city].filter(Boolean).join(" · ");
  const machines = `${s.assets} ${s.assets === 1 ? "máquina" : "máquinas"}`;
  return { title: s.name, lines: place ? [place, machines] : [machines] };
}
