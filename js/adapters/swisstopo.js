/* swisstopo.js — Switzerland, from the Federal Spatial Data Infrastructure.
 *
 * Every endpoint below is public, key-less and CORS-enabled.
 * Terms: https://www.geo.admin.ch/en/general-terms-of-use-fsdi
 */

import { defineAdapter } from './adapter.js';
import { BUILDING_APPEARANCE, STRUCTURE_APPEARANCE, STRUCTURE_LINES } from './swisstopo-buildings.js';
import { TRANSPORT } from './swisstopo-transport.js';

export const swisstopo = defineAdapter({
  id: 'swisstopo',
  label: 'Switzerland',
  attribution: '© swisstopo',
  attributionUrl: 'https://www.geo.admin.ch/en/general-terms-of-use-fsdi',

  // Outranks any future continental or global source over the same ground.
  priority: 100,

  // Slightly wider than the border so edge tiles are not clipped away.
  bounds: [5.75, 45.7, 10.6, 47.9],

  // Well above the ridgeline, so the first frame is the region rather than
  // the side of whichever mountain happens to be nearest.
  home: { lon: 8.7943, lat: 46.1712, height: 6000, label: 'Locarno' },

  /**
   * Cesium Quantized Mesh 1.0 over a TMS global-geodetic grid, rebuilt from
   * swissALTI3D (0.5 to 2 m) in May 2025, levels 0 to 18. A triangulated mesh
   * rather than a raster heightmap, so vertices already sit where the terrain
   * needs them: cliffs cost triangles, flat lake surfaces cost almost none.
   */
  terrain: {
    codec: 'quantized-mesh',
    crs: 'EPSG:4326',
    // No tile URL here on purpose. The service files its tiles under a dated
    // directory that changes whenever swissALTI3D is reprocessed, and
    // layer.json is what publishes the current one along with the level range
    // and the cache-busting version. Read it, do not guess it.
    //
    // layer.json declares global bounds, so coverage comes from this
    // adapter's own bounds. Which finer tiles exist inside them is published
    // by the tiles themselves (every tenth level carries it), and the loader
    // reads it from there; see js/engine/terrain/source.js.
    layerJson: 'https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/layer.json',
  },

  /**
   * SWISSIMAGE via WMTS REST in Web Mercator. Mercator is the best-supported
   * matrix set here and reaches 0.25 m at zoom 27; the mismatch with geodetic
   * terrain is resolved analytically per vertex, not by reprojecting pixels.
   */
  imagery: {
    crs: 'EPSG:3857',
    url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
    tileSize: 256,
    minLevel: 8,
    maxLevel: 20,
    format: 'image/jpeg',
  },

  /**
   * swisstopo's base map as Mapbox Vector Tiles (ch.swisstopo.base.vt, the
   * tiles of map.geo.admin.ch's vector base map), five hosts, zooms 0 to 14.
   * Roads and railways are drawn from them per pixel (js/engine/vector).
   * Zoom 14 has the tiles' full precision (0.4 m); zoom 13 has every road
   * and track too, at 0.8 m, for a quarter of the download of the same
   * ground; zoom 12 and coarser leave out the small ones (measured
   * 2026-10-28). `layers`: what each layer used is called and drawn as
   * (swisstopo-transport.js); the other layers (water, land cover, names…)
   * are there for later steps and are skipped unread.
   */
  vector: {
    tilejson: 'https://vectortiles.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/tiles.json',
    detailLevel: 14,
    overviewLevel: 13,
    layers: { transportation: TRANSPORT },
    // Each road's own width class near the camera: swissTLM3D's roads from
    // swisstopo's identify service (formats/road-widths.js; research doc
    // §8), at most `limit` rows an answer (its cap), for the detail tiles
    // within `reach` metres. Not compressed: measured 2026-10-28, the tile
    // round Zürich HB took 20 calls and 1.35 MB (0.5 MB a km²), Göschenen's
    // one call and 80 KB; kept afterwards (workers/index-cache.js).
    // `closed`: which value of which field says a road is closed to general
    // traffic ("Allgemeine Verkehrsbeschränkung"; the other is "Keine"): with
    // the class, what tells a walking passage from a street's tunnel
    // (engine/tunnels/ways.js).
    widths: {
      identify: 'https://api3.geo.admin.ch/rest/services/api/MapServer/identify',
      layer: 'ch.swisstopo.swisstlm3d-strassen', field: 'objektart', limit: 200, reach: 600,
      closed: { field: 'verkehrsbeschraenkung', value: 1900 },
    },
  },

  /**
   * 3D Tiles sets. `kind` picks how the engine draws a set ('buildings' sets
   * are drawn and solid); `setting` is the Layers switch it answers to. The
   * sets of other kinds are declared for the steps that add them.
   */
  features: [
    {
      id: 'buildings', label: 'Buildings', kind: 'buildings', codec: 'b3dm',
      // swissBUILDINGS3D: nested tilesets of b3dm tiles, LOD2 roof shapes.
      tileset: 'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json',
      // The screen-space error swisstopo's own viewer uses for this layer.
      maxError: 10,
      // Which batch table columns say what each building is and which one it
      // is, and how Swiss buildings look (swisstopo-buildings.js): what each
      // type is made of, and the rules for the ordinary ones by region,
      // altitude and shape. Underground and invisible ones are not drawn.
      attributes: { id: 'EGID', type: 'OBJEKTART', appearance: BUILDING_APPEARANCE },
    },
    {
      id: 'structures', label: 'Bridges & structures', kind: 'buildings', setting: 'structures', codec: 'b3dm',
      // swissTLM3D's objects modelled in 3D: bridges, cable cars and other
      // structures, which swisstopo's own 3D viewer shows next to the
      // buildings. The terrain model has bridges removed (it is the bare
      // ground), so without this layer a road over a valley is only a
      // picture on the valley floor.
      tileset: 'https://3d.geo.admin.ch/ch.swisstopo.swisstlm3d.3d/v1/tileset.json',
      maxError: 10,
      // Few objects, so a quarter of the building memory setting is plenty.
      memoryShare: 0.25,
      // Concrete, and anything that is an ordinary building is left to the
      // building layer. Cable cars are drawn as ropes and pylons, not as the
      // tubes they are modelled as (swisstopo-buildings.js, STRUCTURE_LINES).
      attributes: { type: 'OBJEKTART', appearance: STRUCTURE_APPEARANCE, lines: STRUCTURE_LINES },
      // Its upward faces are bridge decks: the roads, tracks and paths over
      // a bridge (base.vt's bridges) are drawn on them (vector.wgsl).
      decks: true,
    },
    { id: 'vegetation', label: 'Trees', kind: 'vegetation', codec: 'b3dm',
      tileset: 'https://3d.geo.admin.ch/ch.swisstopo.vegetation.3d/v1/tileset.json' },
    { id: 'names', label: 'Place names', kind: 'names', codec: 'glb',
      tileset: 'https://3d.geo.admin.ch/ch.swisstopo.swissnames3d.3d/v2/tileset.json' },
  ],

  /**
   * Communes, every name printed on the national map, postcodes and addresses.
   * `sr=4326` returns lon/lat directly, which is what the camera wants.
   *
   * No bbox filter. This service expresses one in Swiss grid metres, and
   * sending degrees silently matched nothing. Proximity ranking belongs on our
   * side anyway, where it works the same for every country.
   */
  search: {
    url: 'https://api3.geo.admin.ch/rest/services/ech/SearchServer',
    queryParam: 'searchText',
    params: { type: 'locations', sr: '4326', limit: '8', origins: 'gg25,gazetteer,zipcode,address' },
    items: (body) => body.results || [],
    /** Strips the API's HTML label and normalises one result. */
    map(result) {
      const a = result.attrs || {};
      return {
        label: String(a.label || '').replace(/<[^>]*>/g, '').trim(),
        kind: a.origin,
        lon: a.lon,
        lat: a.lat,
        // The result's extent, kept for whatever wants the size of a place
        // (a flight there arrives at the height it left from, whatever it is).
        extent: parseBox(a.geom_st_box2d),
      };
    },
  },
});

/* "BOX(lon lat,lon lat)": with sr=4326 the corners are WGS84 degrees. A
 * point result has two equal corners. Anything else is no extent. */
function parseBox(text) {
  const m = /^BOX\(\s*(-?[\d.]+)\s+(-?[\d.]+)\s*,\s*(-?[\d.]+)\s+(-?[\d.]+)\s*\)$/.exec(String(text || ''));
  if (!m) return null;
  const [west, south, east, north] = m.slice(1).map(Number);
  if (![west, south, east, north].every(Number.isFinite) || east < west || north < south) return null;
  return { west, south, east, north };
}

export default swisstopo;
