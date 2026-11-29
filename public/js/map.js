// Local wind & station context map powered by MapLibre GL + free OpenFreeMap vector tiles.
import { Map as LibreMap, Marker, NavigationControl, Popup } from '/vendor/maplibre/maplibre-gl.mjs';

const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';

function loadMapStyles() {
  const existing = document.querySelector('#maplibre-styles');
  if (existing) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const link = document.createElement('link');
    link.id = 'maplibre-styles';
    link.rel = 'stylesheet';
    link.href = '/vendor/maplibre/maplibre-gl.css';
    link.onload = resolve;
    link.onerror = () => reject(new Error('MapLibre stylesheet could not be loaded'));
    document.head.append(link);
  });
}

export async function createCityMap(container, fallbackEl) {
  await loadMapStyles();
  let map = null;
  let markers = [];
  let unavailable = false;

  function showFallback(msg) {
    unavailable = true;
    container.hidden = true;
    fallbackEl.hidden = false;
    fallbackEl.textContent = msg;
  }

  function clearMarkers() {
    for (const m of markers) m.remove();
    markers = [];
  }

  function makePin(color, label, interactive = false) {
    const el = document.createElement(interactive ? 'button' : 'span');
    if (interactive) {
      el.type = 'button';
      el.setAttribute('aria-label', label);
    } else {
      el.setAttribute('aria-hidden', 'true');
    }
    el.className = interactive ? 'map-pin map-pin-btn' : 'map-pin';
    el.style.backgroundColor = color;
    el.title = label;
    return el;
  }

  function update({ lat, lon, place, stations }) {
    clearMarkers();
    if (unavailable) return;

    if (!map) {
      try {
        map = new LibreMap({
          container,
          style: STYLE_URL,
          center: [lon, lat],
          zoom: 10,
          attributionControl: true,
        });
        map.addControl(new NavigationControl({ showCompass: false }), 'bottom-right');
        map.on('error', () => {
          if (!map.loaded()) showFallback(`Map tiles could not load offline; live coordinates ${lat.toFixed(2)}, ${lon.toFixed(2)}.`);
        });
      } catch {
        showFallback(`Interactive map unavailable in this browser (WebGL off). Coordinates: ${lat.toFixed(2)}, ${lon.toFixed(2)}.`);
        return;
      }
    } else {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      map.jumpTo({ center: [lon, lat], zoom: 10 });
      if (!reduced) map.resize();
    }

    markers.push(new Marker({ element: makePin('#e39b2d', `${place} (CAMS grid center)`) }).setLngLat([lon, lat]).addTo(map));

    for (const s of stations?.items ?? []) {
      const col = s.pm25 <= 35.4 ? '#4f6b45' : s.pm25 <= 55.4 ? '#c98a1c' : '#b9522a';
      const el = makePin(col, `${s.name}: ${s.pm25} µg/m³`, true);
      const popup = new Popup({ offset: 14 }).setText(`${s.name}: ${s.pm25} µg/m³ (${s.distanceKm ?? '?'} km)`);
      markers.push(new Marker({ element: el }).setLngLat([s.lon, s.lat]).setPopup(popup).addTo(map));
    }
  }

  return { update };
}
