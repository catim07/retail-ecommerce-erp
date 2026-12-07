const GEO_CACHE = new Map();
const MAX_GEO_CACHE_SIZE = 500;

const setGeoCache = (key, value) => {
  if (GEO_CACHE.has(key)) {
    GEO_CACHE.delete(key);
  } else if (GEO_CACHE.size >= MAX_GEO_CACHE_SIZE) {
    const oldestKey = GEO_CACHE.keys().next().value;
    if (oldestKey !== undefined) {
      GEO_CACHE.delete(oldestKey);
    }
  }
  GEO_CACHE.set(key, value);
};

const CITY_COORDINATES = {
  'Hà Nội': { lat: 21.0285, lng: 105.8542 },
  'Hồ Chí Minh': { lat: 10.8231, lng: 106.6297 },
  'HCM': { lat: 10.8231, lng: 106.6297 },
  'Đà Nẵng': { lat: 16.0544, lng: 108.2022 },
  'Vũng Tàu': { lat: 10.3501, lng: 107.0843 },
  'Nha Trang': { lat: 12.2388, lng: 109.1967 },
  'Cần Thơ': { lat: 10.0452, lng: 105.7469 },
  'Bình Dương': { lat: 11.0025, lng: 106.6520 },
  'Hải Phòng': { lat: 20.8449, lng: 106.6881 },
  'Đồng Nai': { lat: 10.9453, lng: 106.8243 }
};

export async function geocodeAddress(addressStr) {
  if (!addressStr || typeof addressStr !== 'string') {
    return null;
  }

  const normalized = addressStr.trim();
  if (!normalized) return null;

  if (GEO_CACHE.has(normalized)) {
    return GEO_CACHE.get(normalized);
  }

  // 1. Try Nominatim (OSM geocoding) with proper AbortSignal.timeout
  try {
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(normalized)}&format=json&limit=1`;
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'LotteMartERP/1.0 (contact@lottemart.vn)'
      },
      signal: AbortSignal.timeout(3000)
    });

    if (response.ok) {
      const data = await response.json();
      if (Array.isArray(data) && data.length > 0) {
        const result = {
          lat: parseFloat(data[0].lat),
          lng: parseFloat(data[0].lon)
        };
        setGeoCache(normalized, result);
        return result;
      }
    }
  } catch (error) {
    console.warn(`[Geocoder] OSM request failed for "${normalized}":`, error.message);
  }

  // 2. Deterministic fallback to city keyword matching (no random jitter)
  const lowerNormalized = normalized.toLowerCase();
  for (const [city, coords] of Object.entries(CITY_COORDINATES)) {
    if (lowerNormalized.includes(city.toLowerCase())) {
      const result = { lat: coords.lat, lng: coords.lng, is_approximate: true };
      setGeoCache(normalized, result);
      return result;
    }
  }

  // 3. Deterministic absolute fallback: Center of Vietnam (no random jitter)
  const defaultCoords = {
    lat: 14.0583,
    lng: 108.2772,
    is_approximate: true
  };
  setGeoCache(normalized, defaultCoords);
  return defaultCoords;
}

// Simple Haversine distance in kilometers
export function calculateHaversineDistance(lat1, lng1, lat2, lng2) {
  if (!lat1 || !lng1 || !lat2 || !lng2) return 0;
  const R = 6371; // radius of Earth in km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  const distance = R * c;
  return parseFloat(distance.toFixed(2));
}
