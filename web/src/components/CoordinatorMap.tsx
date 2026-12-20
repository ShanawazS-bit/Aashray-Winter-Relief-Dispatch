import "maplibre-gl/dist/maplibre-gl.css";
import maplibregl from "maplibre-gl";
import { useEffect, useRef, useState } from "react";
import { clampBBox, type BBox } from "../lib/near";

export interface Pin {
  id: string;
  lat: number;
  lng: number;
  kind: "ticket" | "p0" | "shelter" | "blankets" | "meals" | "team";
  title: string;
  subtitle?: string;
}

const KEY = import.meta.env.VITE_LOCATION_API_KEY as string | undefined;
const REGION =
  (import.meta.env.VITE_LOCATION_REGION as string | undefined) ??
  "ap-southeast-2";

const OSM_WARM_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    osm: {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      attribution: "© OpenStreetMap contributors",
    },
  },
  layers: [{ id: "osm-tiles", type: "raster", source: "osm" }],
};

export interface HeatPoint {
  lat: number;
  lng: number;
  weight: number;
}

export interface CoordinatorMapProps {
  pins: Pin[];
  /** When set, a heatmap of these points is drawn under the pins. */
  heat?: HeatPoint[];
  onSelect: (id: string) => void;
  onViewport?: (b: BBox) => void;
  center?: [number, number];
  recenterSignal?: number;
  height?: number;
}

/**
 * Interactive warm-paper slippy map using MapLibre GL (Amazon Location when key is configured,
 * OSM raster fallback otherwise) with neo-brutalist #14533C pickup pins and #81C8DE shelter pins.
 */
export default function CoordinatorMap({
  pins,
  heat,
  onSelect,
  onViewport,
  center = [85.3096, 23.3441],
  recenterSignal = 0,
  height = 380,
}: CoordinatorMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const [webglFailed, setWebglFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!el.current) return;
    setLoaded(false); // a new map instance: wait for its own style
    try {
      const style = KEY
        ? `https://maps.geo.${REGION}.amazonaws.com/v2/styles/Standard/descriptor?key=${encodeURIComponent(KEY)}&political-view=IND`
        : OSM_WARM_STYLE;

      const m = new maplibregl.Map({
        container: el.current,
        style,
        center,
        zoom: 12,
        minZoom: 9.5,
      });
      map.current = m;
      m.addControl(
        new maplibregl.NavigationControl({ showCompass: false }),
        "top-right",
      );

      const report = () => {
        const b = m.getBounds();
        if (b) {
          onViewport?.(
            clampBBox({
              minLat: b.getSouth(),
              minLng: b.getWest(),
              maxLat: b.getNorth(),
              maxLng: b.getEast(),
            }),
          );
        }
      };
      m.on("load", report);
      m.on("load", () => setLoaded(true));
      m.on("moveend", report);
      m.on("error", () => {
        /* tile/network errors shouldn't crash map container */
      });

      return () => {
        m.remove();
        map.current = null;
      };
    } catch {
      setWebglFailed(true);
    }
  }, []);

  // Heatmap: one GeoJSON source, drawn only while `heat` is set.
  useEffect(() => {
    const m = map.current;
    if (!m || !loaded) return;
    const apply = () => {
      const data: Parameters<maplibregl.GeoJSONSource["setData"]>[0] = {
        type: "FeatureCollection",
        features: (heat ?? []).map((h) => ({
          type: "Feature",
          properties: { w: h.weight },
          geometry: { type: "Point", coordinates: [h.lng, h.lat] },
        })),
      };
      const src = m.getSource("heat") as maplibregl.GeoJSONSource | undefined;
      if (src) src.setData(data);
      else {
        m.addSource("heat", { type: "geojson", data });
        m.addLayer({
          id: "heat",
          type: "heatmap",
          source: "heat",
          paint: {
            "heatmap-weight": [
              "interpolate",
              ["linear"],
              ["get", "w"],
              1,
              0.6,
              6,
              1,
            ],
            "heatmap-intensity": [
              "interpolate",
              ["linear"],
              ["zoom"],
              9,
              1.2,
              15,
              2.5,
            ],
            "heatmap-radius": [
              "interpolate",
              ["linear"],
              ["zoom"],
              9,
              25,
              15,
              60,
            ],
            "heatmap-opacity": 0.8,
            "heatmap-color": [
              "interpolate",
              ["linear"],
              ["heatmap-density"],
              0,
              "rgba(242,193,78,0)",
              0.1,
              "rgba(242,193,78,0.6)",
              0.4,
              "#E07A2E",
              0.8,
              "#81C8DE",
              1,
              "#8E1F14",
            ],
          },
        });
      }
      m.setLayoutProperty("heat", "visibility", heat ? "visible" : "none");
    };
    const run = () => {
      try {
        apply();
      } catch {
        /* a heatmap failure must never take down the map or the page */
      }
    };
    if (m.isStyleLoaded()) run();
    else m.once("idle", run);
  }, [heat, loaded]);

  useEffect(() => {
    if (map.current && recenterSignal > 0) {
      map.current.flyTo({ center, zoom: 12.5 });
    }
  }, [recenterSignal, center]);

  useEffect(() => {
    if (!map.current) return;
    markers.current.forEach((m) => m.remove());
    markers.current = pins.map((p) => {
      const isShelter =
        p.kind === "shelter" || p.kind === "blankets" || p.kind === "meals";
      const pinColor =
        p.kind === "team" ? "#2F5D8A" : isShelter ? "#81C8DE" : "#14533C";

      const wrap = document.createElement("button");
      wrap.type = "button";
      wrap.style.cssText =
        "display:flex;align-items:flex-start;gap:4px;background:transparent;border:0;box-shadow:none;padding:0;margin:0;cursor:pointer;text-align:left;";
      wrap.onclick = () => onSelect(p.id);

      const dot = document.createElement("span");
      dot.style.cssText = `width:22px;height:22px;border-radius:9999px;background:${pinColor};border:2px solid #0D0D0D;box-shadow:2px 2px 0 #0D0D0D;display:inline-flex;align-items:center;justify-content:center;color:#EDDBBB;font-size:11px;font-weight:800;flex-shrink:0;`;
      dot.textContent =
        p.kind === "p0" ? "!" : p.kind === "team" ? "➤" : isShelter ? "⌂" : "•";
      wrap.setAttribute(
        "aria-label",
        `${p.title}${p.subtitle ? `, ${p.subtitle}` : ""}`,
      );

      const card = document.createElement("span");
      card.style.cssText =
        "background:#EDDBBB;border:2px solid #0D0D0D;border-radius:8px;box-shadow:2px 2px 0 #0D0D0D;padding:3px 7px;color:#0D0D0D;line-height:1.15;max-width:130px;";

      const title = document.createElement("span");
      title.style.cssText =
        "display:block;font-size:10.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
      title.textContent = p.title;
      card.appendChild(title);

      if (p.subtitle) {
        const sub = document.createElement("span");
        sub.style.cssText =
          "display:block;font-size:9.5px;font-weight:600;color:#524C44;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
        sub.textContent = p.subtitle;
        card.appendChild(sub);
      }

      wrap.appendChild(dot);
      wrap.appendChild(card);

      return new maplibregl.Marker({ element: wrap, anchor: "left" })
        .setLngLat([p.lng, p.lat])
        .addTo(map.current!);
    });
  }, [pins, onSelect]);

  if (webglFailed) {
    return (
      <FallbackSchematic pins={pins} onSelect={onSelect} height={height} />
    );
  }

  return (
    <div
      ref={el}
      className="map nb-map-tiles"
      style={{
        height,
        borderRadius: 12,
        border: "2px solid #0D0D0D",
        overflow: "hidden",
        background: "#E9E0CE",
      }}
    />
  );
}

function FallbackSchematic({
  pins,
  onSelect,
  height,
}: {
  pins: Pin[];
  onSelect: (id: string) => void;
  height: number;
}) {
  const lats = pins.length ? pins.map((p) => p.lat) : [23.32, 23.4];
  const lngs = pins.length ? pins.map((p) => p.lng) : [85.29, 85.36];
  const [minLat, maxLat, minLng, maxLng] = [
    Math.min(...lats),
    Math.max(...lats),
    Math.min(...lngs),
    Math.max(...lngs),
  ];
  const pad = 0.015;
  const x = (lng: number) =>
    ((lng - minLng + pad) / (maxLng - minLng + 2 * pad)) * 100;
  const y = (lat: number) =>
    100 - ((lat - minLat + pad) / (maxLat - minLat + 2 * pad)) * 100;

  return (
    <div
      style={{
        position: "relative",
        height,
        borderRadius: 12,
        border: "2px solid #0D0D0D",
        overflow: "hidden",
        background: "#E8DFCC",
      }}
    >
      <svg
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        width="100%"
        height="100%"
        role="img"
        aria-label="Map of pickups and shelters"
      >
        <path
          d="M0 20 L100 14 M0 55 L100 65 M22 0 L30 100 M74 0 L68 100"
          stroke="#CFC4AE"
          strokeWidth="1.8"
        />
        <path
          d="M0 38 L100 35 M48 0 L52 100"
          stroke="#EDDBBB"
          strokeWidth="2.8"
        />
        {pins.map((p) => {
          const isShelter =
            p.kind === "shelter" || p.kind === "blankets" || p.kind === "meals";
          return (
            <circle
              key={p.id}
              cx={x(p.lng)}
              cy={y(p.lat)}
              r={2.8}
              fill={isShelter ? "#81C8DE" : "#14533C"}
              stroke="#0D0D0D"
              strokeWidth="0.6"
              style={{ cursor: "pointer" }}
              onClick={() => onSelect(p.id)}
            >
              <title>{`${p.title}${p.subtitle ? ` (${p.subtitle})` : ""}`}</title>
            </circle>
          );
        })}
      </svg>
    </div>
  );
}
