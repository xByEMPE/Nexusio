# Mapa de parques en Sitios — plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mapa de México con un punto por parque arriba de la lista de Sitios, solo para admin.

**Architecture:** Funciones puras agrupan los sitios por coordenada y arman el GeoJSON; un componente cliente
MapLibre (fuente GeoJSON con `cluster`) los pinta; la página de Sitios pasa a `requireAdmin` y la navegación
oculta «Sitios» a técnicos.

**Tech Stack:** Next.js 16, TypeScript, MapLibre GL 6, vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-mapa-parques-design.md`

## Global Constraints
- Textos en español de México; solo el sitio de cada parque, nunca turbinas.
- Reutilizar `nexusStyle`/`satelliteStyle`, `WORKER_URL_PATH`, `isFatalMapError`/`mapErrorDetail` y la clase `nexus-map-tip`.
- Ruta de detalle: `/admin/inspecciones/sitios/{id}`.

## Review Focus
- Varios parques con la misma coordenada exacta: un solo punto, panel con todos.
- Cambiar a Satélite y volver: la capa de parques debe reaparecer (setStyle borra fuentes propias).
- Filtro de organización sin parques con coordenadas: mapa centrado en México y aviso.
- Técnico que entra directo a `/admin/inspecciones/sitios`: redirigido, sin ver el catálogo.
- Sitio sin coordenadas (NEXUS): listado bajo el mapa, sin romper los límites.

---

### Task 1: Agrupación y GeoJSON (`src/lib/inspections/site-map.ts`)
**Interfaces — Produces:**
- `type MapSite = { id: string; name: string; state: string | null; city: string | null; lat: number | null; lon: number | null; assets: number }`
- `type SiteGroup = { key: string; lat: number; lon: number; sites: MapSite[] }` (sitios ordenados por nombre)
- `groupSitesByLocation(sites: MapSite[]): { groups: SiteGroup[]; unlocated: MapSite[] }` — clave = lat/lon a 5 decimales.
- `siteGroupsGeoJSON(groups: SiteGroup[]): GeoJSON.FeatureCollection<GeoJSON.Point, { key: string; parks: number }>`
- `siteTooltip(group: SiteGroup): { title: string; lines: string[] }` — 1 parque: nombre / «Estado · Municipio» / «N máquinas»; varios: «N parques» / nombres.

- [ ] Tests en `site-map.test.ts`: mismos puntos → 1 grupo con 2 sitios ordenados; nulos → `unlocated`; GeoJSON `[lon, lat]` y `parks`; tooltip singular «1 máquina» y plural.
- [ ] Implementar, `npx vitest run src/lib/inspections/site-map.test.ts` en verde, commit.

### Task 2: `requireAdmin` y navegación
- [ ] Test en `viewer.test.ts` para la regla pura `isAdminViewer(v)`; `requireAdmin()` redirige técnicos a `/admin/inspecciones`.
- [ ] `InspectionsNav` recibe `isAdmin` y oculta «Sitios» si no lo es; el layout lo pasa.
- [ ] Commit.

### Task 3: Componente `SitesMap` + página
- [ ] `src/components/inspections/map/SitesMap.tsx` (cliente) y `SitesMapLoader.tsx` (dynamic, ssr:false).
  Fuente `parks` con `cluster: true`, `clusterProperties: { parks: ["+", ["get","parks"]] }`; capas círculo/número
  para grupos y puntos; hover → tooltip; clic grupo → `getClusterExpansionZoom` + `easeTo`; clic punto de 1 parque →
  `router.push`; de varios → panel con enlaces. Re-agregar capas en `style.load`.
- [ ] `sitios/page.tsx`: `requireAdmin`, consulta con `lat, lon`, mapa antes de la lista, aviso de sitios sin ubicación.
- [ ] `npx tsc --noEmit`, `npx vitest run`, `npx next build`; revisión visual con datos; commit.
