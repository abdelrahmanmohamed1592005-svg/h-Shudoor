// Base map for every map in the system. No API key needed. If a tile provider fails to answer,
// the next one is used automatically. The admin maps also offer a satellite view.
const STREET = [
  { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', opts: { maxZoom: 19, attribution: 'Tiles © Esri' } },
  { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', opts: { maxZoom: 19, attribution: '© OpenStreetMap' } },
];
const SATELLITE = { url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', opts: { maxZoom: 19, attribution: 'Imagery © Esri' } };
const common = { referrerPolicy: 'strict-origin-when-cross-origin' };

export function addBaseMap(L, map, { satellite = false, labels = { street: 'Map', satellite: 'Satellite' } } = {}) {
  const street = L.layerGroup().addTo(map);
  let i = 0;
  const use = (k) => {
    street.clearLayers();
    let errors = 0;
    const layer = L.tileLayer(STREET[k].url, { ...STREET[k].opts, ...common });
    layer.on('tileerror', () => { if (++errors >= 3 && i < STREET.length - 1) use(++i); });
    street.addLayer(layer);
  };
  use(0);
  if (satellite) {
    const sat = L.tileLayer(SATELLITE.url, { ...SATELLITE.opts, ...common });
    L.control.layers({ [labels.street]: street, [labels.satellite]: sat }, null, { position: 'topright' }).addTo(map);
  }
  return street;
}
