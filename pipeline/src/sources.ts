// Prague's obec (municipality) code in RÚIAN.
const PRAGUE_OBEC_CODE = 554782;

// IPR's map server, where the city's open data layers live.
const IPR_LAYERS = "https://mp.iprpraha.cz/arcgis/rest/services/Hosted";

/** Layers read from IPR's map server, with the fields the build uses. */
export const LAYERS = {
  zps: {
    url: `${IPR_LAYERS}/DOP_CUR_DOP_ZPS_PARKUSEKY_P/FeatureServer/0`,
    fields: ["code", "category", "tariftext"],
  },
  letni: {
    url: `${IPR_LAYERS}/DOP_CUR_DOP_TSK_LU_TERMINY_P/FeatureServer/0`,
    fields: ["nazev", "day"],
  },
} as const;

// ČÚZK's RÚIAN "Ulice" layer: nationwide street centerlines, filtered to Prague and to
// segments that actually carry a name (unnamed service ways aren't useful to show).
export const STREETS_URL = `https://ags.cuzk.gov.cz/arcgis/rest/services/RUIAN/MapServer/4/query?f=geojson&outFields=nazev&returnGeometry=true&where=${encodeURIComponent(`obec=${PRAGUE_OBEC_CODE} AND nazev IS NOT NULL`)}`;
