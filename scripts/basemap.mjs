import fs from 'node:fs';
import { feature } from 'topojson-client';
import { geoAlbers, geoPath } from 'd3-geo';
const us = JSON.parse(
  fs.readFileSync('node_modules/us-atlas/states-10m.json', 'utf8'),
);
const project = geoAlbers().scale(1100).translate([500, 320]);
const path = geoPath(project);
const states = feature(us, us.objects.states).features.filter(
  (f) => !['02', '15', '72'].includes(f.id),
);
fs.writeFileSync(
  'public/data/states.json',
  JSON.stringify(
    states.map((f) => ({ name: f.properties.name, path: path(f) })),
  ),
);
