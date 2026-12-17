import 'maplibre-gl/dist/maplibre-gl.css';
import maplibregl from 'maplibre-gl';
import { useEffect, useRef } from 'react';
import type { BBox } from '../lib/near';

export interface Pin {
  id: string;
  lat: number;
  lng: number;
  kind: 'ticket' | 'p0' | 'shelter' | 'blankets' | 'meals';
  label: string;
}

const KEY = import.meta.env.VITE_LOCATION_API_KEY as string | undefined;
const REGION = (import.meta.env.VITE_LOCATION_REGION as string | undefined) ?? 'ap-southeast-2';
const COLORS: Record<Pin['kind'], string> = { ticket: '#c2410c', p0: '#b91c1c', shelter: '#1d4ed8', blankets: '#047857', meals: '#7c3aed' };

/**
 * Coordinators only. Amazon Location style with India's political view. Reports its viewport
 * on every move, so the page fetches only what is in view.
 */
export default function CoordinatorMap({ pins, onSelect, onViewport }: { pins: Pin[]; onSelect: (id: string) => void; onViewport?: (b: BBox) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);

  useEffect(() => {
    if (!KEY || !el.current) return;
    map.current = new maplibregl.Map({
      container: el.current,
      style: `https://maps.geo.${REGION}.amazonaws.com/v2/styles/Standard/descriptor?key=${encodeURIComponent(KEY)}&political-view=IND`,
      center: [85.3096, 23.3441],
      zoom: 11,
    });
    map.current.addControl(new maplibregl.NavigationControl(), 'top-right');
    const report = () => {
      const b = map.current?.getBounds();
      if (b) onViewport?.({ minLat: b.getSouth(), minLng: b.getWest(), maxLat: b.getNorth(), maxLng: b.getEast() });
    };
    map.current.on('load', report);
    map.current.on('moveend', report);
    return () => map.current?.remove();
  }, []); // the map is created once

  useEffect(() => {
    if (!map.current) return;
    markers.current.forEach((m) => m.remove());
    markers.current = pins.map((p) => {
      const dot = document.createElement('button');
      dot.className = `pin pin-${p.kind}`;
      dot.style.background = COLORS[p.kind];
      dot.title = p.label;
      dot.onclick = () => onSelect(p.id);
      return new maplibregl.Marker({ element: dot }).setLngLat([p.lng, p.lat]).addTo(map.current!);
    });
  }, [pins, onSelect]);

  if (!KEY) return <Schematic pins={pins} onSelect={onSelect} />;
  return <div ref={el} className="map" />;
}

/** Fallback when no Location API key is configured (local dev): relative positions only, no basemap. */
function Schematic({ pins, onSelect }: { pins: Pin[]; onSelect: (id: string) => void }) {
  if (pins.length === 0) return null;
  const lats = pins.map((p) => p.lat);
  const lngs = pins.map((p) => p.lng);
  const [minLat, maxLat, minLng, maxLng] = [Math.min(...lats), Math.max(...lats), Math.min(...lngs), Math.max(...lngs)];
  const pad = 0.01;
  const x = (lng: number) => ((lng - minLng + pad) / (maxLng - minLng + 2 * pad)) * 100;
  const y = (lat: number) => 100 - ((lat - minLat + pad) / (maxLat - minLat + 2 * pad)) * 100;
  return (
    <figure className="schematic">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label="Schematic map of tickets and supply">
        {pins.map((p) => (
          <circle key={p.id} cx={x(p.lng)} cy={y(p.lat)} r={p.kind === 'shelter' || p.kind === 'blankets' ? 1.6 : 2.2} fill={COLORS[p.kind]} onClick={() => onSelect(p.id)}>
            <title>{p.label}</title>
          </circle>
        ))}
      </svg>
      <figcaption>Schematic view (no map key set). Red: tickets, blue: shelters, green: blanket depots.</figcaption>
    </figure>
  );
}
