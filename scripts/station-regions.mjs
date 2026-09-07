// US Census boundaries supplied by the existing us-atlas dependency.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { feature } from 'topojson-client';
import { geoContains } from 'd3-geo';

const atlas = JSON.parse(fs.readFileSync(new URL('../node_modules/us-atlas/states-10m.json', import.meta.url)));
const states = feature(atlas, atlas.objects.states).features;
const abbreviations = Object.fromEntries(`01 AL,02 AK,04 AZ,05 AR,06 CA,08 CO,09 CT,10 DE,11 DC,12 FL,13 GA,15 HI,16 ID,17 IL,18 IN,19 IA,20 KS,21 KY,22 LA,23 ME,24 MD,25 MA,26 MI,27 MN,28 MS,29 MO,30 MT,31 NE,32 NV,33 NH,34 NJ,35 NM,36 NY,37 NC,38 ND,39 OH,40 OK,41 OR,42 PA,44 RI,45 SC,46 SD,47 TN,48 TX,49 UT,50 VT,51 VA,53 WA,54 WV,55 WI,56 WY,72 PR`.split(',').map(s => s.split(' ')));
// Canadian stations are outside this atlas. Quantico sits just outside the
// simplified Virginia coastline; do not guess coastal states by proximity.
const overrides = { MTR: 'QC', SLQ: 'QC', VAC: 'BC', NFS: 'ON', TWO: 'ON', QAN: 'VA' };

export function stationRegion(station) {
  if (overrides[station.id]) return overrides[station.id];
  const matches = states.filter(state => geoContains(state, [station.lon, station.lat]));
  if (matches.length !== 1 || !abbreviations[matches[0].id]) {
    throw new Error(`Review state/province for station ${station.id}: ${station.name}`);
  }
  return abbreviations[matches[0].id];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const stops = JSON.parse(fs.readFileSync(0, 'utf8'));
  for (const station of Object.values(stops)) station.state = stationRegion(station);
  process.stdout.write(JSON.stringify(stops));
}
