'use client';

import 'leaflet/dist/leaflet.css';
import type * as Leaflet from 'leaflet';
import { useEffect, useRef, useState } from 'react';
import type { Point } from '@/lib/types';
import { Icon } from './Icon';

/**
 * OpenStreetMap's own tiles, as in the web app: no key and no bill, for light use only
 * (operations.osmfoundation.org/policies/tiles). CARTO's lighter map asks for a key now.
 */
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const CREDIT =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const DHAKA: Point = { lat: 23.7806, lng: 90.407 };
const CITY_ZOOM = 12;
const STREET_ZOOM = 16;

const CAR = `<svg viewBox="0 0 44 44" width="44" height="44" aria-hidden="true">
  <circle cx="22" cy="22" r="22" fill="#0b7266" fill-opacity=".2"/>
  <rect x="12" y="3" width="20" height="38" rx="7" fill="#131a1a" stroke="#fff" stroke-width="2"/>
  <rect x="15" y="11" width="14" height="7" rx="2" fill="#a9ded4"/>
  <rect x="16" y="30" width="12" height="5" rx="2" fill="#a9ded4"/>
</svg>`;

interface Shown {
  leaflet: typeof Leaflet;
  map: Leaflet.Map;
}

/** Where the driver is. The map follows them until they drag it; the round button follows again. */
export function DriverMap({ point }: { point: Point | null }) {
  const box = useRef<HTMLDivElement>(null);
  const car = useRef<Leaflet.Marker | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [following, setFollowing] = useState(true);

  // Leaflet needs a browser, so it is not part of the page that the build writes.
  useEffect(() => {
    let map: Leaflet.Map | null = null;
    let resized: ResizeObserver | null = null;
    let gone = false;
    void import('leaflet').then((leaflet) => {
      if (gone || !box.current) {
        return;
      }
      map = leaflet.map(box.current, {
        center: DHAKA,
        zoom: CITY_ZOOM,
        zoomControl: false,
        scrollWheelZoom: false,
        inertia: false, // a quick flick would throw the map past its loaded tiles
      });
      map.attributionControl.setPosition('bottomleft').setPrefix(false);
      leaflet.tileLayer(TILES, { attribution: CREDIT, maxZoom: 19 }).addTo(map);
      map.on('dragstart', () => setFollowing(false));
      // The map is taller while online. Leaflet only notices when the window changes.
      const made = map;
      resized = new ResizeObserver(() => made.invalidateSize());
      resized.observe(box.current);
      setShown({ leaflet, map });
    });
    return () => {
      gone = true;
      resized?.disconnect();
      map?.remove();
      car.current = null;
    };
  }, []);

  const lat = point?.lat;
  const lng = point?.lng;
  useEffect(() => {
    if (!shown || lat === undefined || lng === undefined) {
      return;
    }
    const { leaflet, map } = shown;
    if (car.current) {
      car.current.setLatLng([lat, lng]);
    } else {
      car.current = leaflet
        .marker([lat, lng], {
          icon: leaflet.divIcon({
            html: CAR,
            className: '',
            iconSize: [44, 44],
          }),
          interactive: false,
          keyboard: false,
        })
        .addTo(map);
    }
    if (following) {
      map.setView([lat, lng], Math.max(map.getZoom(), STREET_ZOOM));
    }
  }, [shown, lat, lng, following]);

  return (
    <div className="map">
      <div ref={box} className="map-box" role="region" aria-label="Map" />
      {point && !following && (
        <button
          type="button"
          className="round"
          aria-label="Show where I am"
          onClick={() => setFollowing(true)}
        >
          <Icon name="target" />
        </button>
      )}
    </div>
  );
}
