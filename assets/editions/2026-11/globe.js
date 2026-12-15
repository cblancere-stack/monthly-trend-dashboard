const radians = Math.PI / 180;

export function wrapLongitude(value) {
  return ((value + 180) % 360 + 360) % 360 - 180;
}

export function limitLatitude(value) {
  return Math.max(-82, Math.min(82, value));
}

export function globeProjection(camera, width, height) {
  const x = width * .5;
  const y = height * .51;
  const radius = Math.min(width * .432, height * .415) * camera.scale;
  const sinLat = Math.sin(camera.lat * radians);
  const cosLat = Math.cos(camera.lat * radians);

  function project(lon, lat) {
    const longitude = wrapLongitude(lon - camera.lon) * radians;
    const phi = lat * radians;
    const east = Math.cos(phi) * Math.sin(longitude);
    const local = Math.cos(phi) * Math.cos(longitude);
    const north = cosLat * Math.sin(phi) - sinLat * local;
    const depth = sinLat * Math.sin(phi) + cosLat * local;
    return [x + radius * east, y - radius * north, depth];
  }

  function unproject(px, py) {
    const east = (px - x) / radius;
    const north = (y - py) / radius;
    const squared = east * east + north * north;
    if (squared > 1) return null;
    const depth = Math.sqrt(1 - squared);
    const latitude = Math.asin(Math.max(-1, Math.min(1, sinLat * depth + cosLat * north)));
    const longitude = Math.atan2(east, cosLat * depth - sinLat * north);
    return [wrapLongitude(camera.lon + longitude / radians), latitude / radians];
  }

  return {x, y, radius, project, unproject};
}

// Solve for the view center that keeps an earth coordinate at the same screen point.
export function centerOnAnchor(camera, width, height, anchor, px, py) {
  const {x, y, radius} = globeProjection(camera, width, height);
  const east = (px - x) / radius;
  const north = (y - py) / radius;
  const squared = east * east + north * north;
  if (squared >= 1) return camera;

  const depth = Math.sqrt(1 - squared);
  const inclination = Math.atan2(north, depth);
  const ratio = Math.sin(anchor[1] * radians) / Math.hypot(depth, north);
  if (Math.abs(ratio) > 1) return camera;

  const root = Math.asin(ratio);
  const options = [root - inclination, Math.PI - root - inclination];
  const latitudes = options.map(phi=>wrapLongitude(phi / radians));
  const latitude = latitudes.reduce((nearest, candidate)=>
    Math.abs(candidate - camera.lat) < Math.abs(nearest - camera.lat) ? candidate : nearest);
  const lat = limitLatitude(latitude);
  const phi = lat * radians;
  const longitude = Math.atan2(east, Math.cos(phi) * depth - Math.sin(phi) * north);
  return {...camera,lon:wrapLongitude(anchor[0] - longitude / radians),lat};
}

function ringContains(ring, lon, lat) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i];
    const [c, d] = ring[j];
    if ((b > lat) !== (d > lat) && lon < (c - a) * (lat - b) / (d - b) + a) inside = !inside;
  }
  return inside;
}

export function buildRegionLookup(world, regions) {
  const keys = new Map(Object.entries(regions).flatMap(([key,region])=>
    (region.countries ?? []).map(code=>[code,key])));
  const land = world.flatMap(([code,polygons])=>{
    const key = keys.get(code);
    if (!key) return [];
    return polygons.map(rings=>{
      const xs = rings[0].map(([lon])=>lon);
      const ys = rings[0].map(([,lat])=>lat);
      return {key,rings,west:Math.min(...xs),east:Math.max(...xs),south:Math.min(...ys),north:Math.max(...ys)};
    });
  });
  return ([lon,lat])=>land.find(({rings,west,east,south,north})=>
    west <= lon && lon <= east && south <= lat && lat <= north &&
    ringContains(rings[0],lon,lat) && !rings.slice(1).some(ring=>ringContains(ring,lon,lat))
  )?.key;
}
