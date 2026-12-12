import { describe, expect, it } from "vitest";
import { groupSitesByLocation, siteGroupsGeoJSON, siteTooltip, type MapSite } from "./site-map";

const site = (over: Partial<MapSite>): MapSite => ({
  id: "s",
  name: "Parque",
  state: "Oaxaca",
  city: "Juchitán",
  lat: 16.5,
  lon: -94.9,
  assets: 10,
  ...over,
});

describe("groupSitesByLocation", () => {
  it("junta en un punto los parques con la misma coordenada y los ordena por nombre", () => {
    const { groups, unlocated } = groupSitesByLocation([
      site({ id: "b", name: "LA VENTA II", lat: 16.580131, lon: -94.81654 }),
      site({ id: "a", name: "LA VENTA I", lat: 16.580131, lon: -94.81654 }),
      site({ id: "c", name: "ARRIAGA", lat: 16.188408, lon: -93.94381 }),
    ]);
    expect(unlocated).toEqual([]);
    expect(groups).toHaveLength(2);
    const venta = groups.find((g) => g.sites.length === 2)!;
    expect(venta.sites.map((s) => s.name)).toEqual(["LA VENTA I", "LA VENTA II"]);
    expect(venta).toMatchObject({ lat: 16.580131, lon: -94.81654 });
  });

  it("separa los sitios sin coordenadas", () => {
    const { groups, unlocated } = groupSitesByLocation([
      site({ id: "n", name: "NEXUS", lat: null, lon: null }),
      site({ id: "x", name: "SOLO LAT", lon: null }),
      site({ id: "a", name: "AMISTAD I" }),
    ]);
    expect(groups).toHaveLength(1);
    expect(unlocated.map((s) => s.name)).toEqual(["NEXUS", "SOLO LAT"]);
  });

  it("no junta parques que solo se parecen en los primeros decimales", () => {
    const { groups } = groupSitesByLocation([site({ id: "a", lat: 16.5 }), site({ id: "b", lat: 16.5001 })]);
    expect(groups).toHaveLength(2);
  });
});

describe("siteGroupsGeoJSON", () => {
  it("usa [lon, lat] y cuenta los parques de cada punto", () => {
    const { groups } = groupSitesByLocation([site({ id: "a" }), site({ id: "b", name: "Otro" })]);
    const fc = siteGroupsGeoJSON(groups);
    expect(fc.type).toBe("FeatureCollection");
    expect(fc.features).toHaveLength(1);
    expect(fc.features[0]!.geometry).toEqual({ type: "Point", coordinates: [-94.9, 16.5] });
    expect(fc.features[0]!.properties).toEqual({ key: groups[0]!.key, parks: 2 });
  });
});

describe("siteTooltip", () => {
  it("un parque: nombre, estado · municipio y máquinas", () => {
    const { groups } = groupSitesByLocation([site({ name: "SANTO DOMINGO", assets: 80 })]);
    expect(siteTooltip(groups[0]!)).toEqual({ title: "SANTO DOMINGO", lines: ["Oaxaca · Juchitán", "80 máquinas"] });
  });

  it("singular de máquina y sin estado ni municipio", () => {
    const { groups } = groupSitesByLocation([site({ name: "GUERRERO NEGRO", state: null, city: null, assets: 1 })]);
    expect(siteTooltip(groups[0]!)).toEqual({ title: "GUERRERO NEGRO", lines: ["1 máquina"] });
  });

  it("varios parques en el mismo punto", () => {
    const { groups } = groupSitesByLocation([site({ id: "a", name: "TRES MESAS II" }), site({ id: "b", name: "TRES MESAS I" })]);
    expect(siteTooltip(groups[0]!)).toEqual({ title: "2 parques", lines: ["TRES MESAS I", "TRES MESAS II"] });
  });
});
