const defaultBackendHost = 'http://127.0.0.1:3001';

const normalizeHost = (host: string) => host.replace(/\/+$/, '');

export const getBackendHost = (): string => {
  const envHost = String(import.meta.env.VITE_API_HOST || '').trim();
  if (envHost) return normalizeHost(envHost);

  if (typeof window !== 'undefined') {
    const origin = window.location.origin;
    if (origin.includes('localhost:5173') || origin.includes('127.0.0.1:5173')) {
      return defaultBackendHost;
    }
    if (origin.includes('localhost:3000') || origin.includes('127.0.0.1:3000')) {
      return defaultBackendHost;
    }
    return origin;
  }

  return defaultBackendHost;
};

/** Clean branded inline SVG placeholder for missing product images (zero external dependency) */
const PLACEHOLDER_SVG =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='400' height='400' viewBox='0 0 400 400'%3E%3Crect width='400' height='400' rx='24' fill='%23f8fafc'/%3E%3Crect x='24' y='24' width='352' height='352' rx='20' fill='none' stroke='%23e2e8f0' stroke-width='2' stroke-dasharray='8 8'/%3E%3Cg transform='translate(148 128)' fill='none' stroke='%23c1121f' stroke-width='6' stroke-linecap='round' stroke-linejoin='round' opacity='0.82'%3E%3Cpath d='M8 14h18l14 54h52l12-38H30'/%3E%3Ccircle cx='46' cy='86' r='7' fill='%23c1121f'/%3E%3Ccircle cx='86' cy='86' r='7' fill='%23c1121f'/%3E%3C/g%3E%3Ctext x='200' y='268' text-anchor='middle' font-family='system-ui,-apple-system,sans-serif' font-size='20' font-weight='800' fill='%23c1121f' letter-spacing='1'%3ELOTTE Mart%3C/text%3E%3Ctext x='200' y='294' text-anchor='middle' font-family='system-ui,-apple-system,sans-serif' font-size='13' font-weight='600' fill='%2394a3b8'%3ES%E1%BA%A3n ph%E1%BA%A9m ch%C3%ADnh h%C3%A3ng%3C/text%3E%3C/svg%3E";

const categoryImages: Record<string, string> = {
  'hai-san': 'https://images.unsplash.com/photo-1519708227418-c8fd9a32b7a2?auto=format&fit=crop&w=800&q=80',
  'mi-bun-pho': 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=800&q=80',
  'trai-cay': 'https://images.unsplash.com/photo-1528825871115-3581a5387919?auto=format&fit=crop&w=800&q=80',
  'thit-cac-loai': 'https://images.unsplash.com/photo-1602470520998-f4a52199a3d6?auto=format&fit=crop&w=800&q=80',
  'nuoc-sot-nuoc-cham': 'https://images.unsplash.com/photo-1584269600464-37b1b58a9fe7?auto=format&fit=crop&w=800&q=80',
  'banh-keo-do-an-vat': 'https://images.unsplash.com/photo-1499636136210-6f4ee915583e?auto=format&fit=crop&w=800&q=80',
  'hoa-my-pham-gia-dung': 'https://images.unsplash.com/photo-1563453392212-326f5e854473?auto=format&fit=crop&w=800&q=80',
  'rau-cu': 'https://images.unsplash.com/photo-1576045057995-568f588f82fb?auto=format&fit=crop&w=800&q=80',
  'trung': 'https://images.unsplash.com/photo-1582722418955-41717b414d0c?auto=format&fit=crop&w=800&q=80',
  'sua-san-pham-sua': 'https://images.unsplash.com/photo-1563636619-e9143da7973b?auto=format&fit=crop&w=800&q=80',
  'gia-vi-nguyen-lieu': 'https://images.unsplash.com/photo-1506368249639-73a05d6f6488?auto=format&fit=crop&w=800&q=80',
  'cham-soc-ca-nhan': 'https://images.unsplash.com/photo-1535585209827-a15fcdbc4c2d?auto=format&fit=crop&w=800&q=80',
  'banh-mi-banh-ngot': 'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=800&q=80',
  'thuc-pham-dong-lanh': 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=800&q=80',
  'thuc-pham-an-lien': 'https://images.unsplash.com/photo-1569718212165-3a8278d5f624?auto=format&fit=crop&w=800&q=80',
  'gao': 'https://images.unsplash.com/photo-1586201375761-83865001e31c?auto=format&fit=crop&w=800&q=80',
  'do-uong': 'https://images.unsplash.com/photo-1629203851122-3726ecdf080e?auto=format&fit=crop&w=800&q=80',
};

/** Known defunct/ORB-blocked external URLs mapped to clean working replacements */
const BROKEN_EXTERNAL_REPLACEMENTS: Record<string, string> = {
  // ORB-blocked dental/personal care Unsplash photo found during Chrome inspection
  'photo-1559591937-e620a0149794': 'https://images.unsplash.com/photo-1556228578-0d85b1a4d571?auto=format&fit=crop&w=800&q=80',
};

export const resolveImageUrl = (src?: string | null): string => {
  const value = String(src || '').trim();
  if (
    !value ||
    value === 'null' ||
    value === 'undefined' ||
    value === 'N/A' ||
    value === 'none' ||
    value === 'NaN' ||
    value === '[object Object]'
  ) {
    return PLACEHOLDER_SVG;
  }

  // Intercept defunct external placeholder services & ephemeral Google Stitch URLs
  if (
    value.includes('via.placeholder.com') ||
    value.includes('source.unsplash.com') ||
    value.includes('lh3.googleusercontent.com/aida-public/')
  ) {
    return PLACEHOLDER_SVG;
  }

  // Replace known ORB-blocked Unsplash IDs
  for (const [brokenId, replacement] of Object.entries(BROKEN_EXTERNAL_REPLACEMENTS)) {
    if (value.includes(brokenId)) {
      return replacement;
    }
  }

  if (value.startsWith('data:')) return value;
  if (value.startsWith('/logo-mark.png') || value.startsWith('/favicon.') || value.startsWith('/apple-touch-icon.png')) {
    return value;
  }
  if (value.startsWith('http://') || value.startsWith('https://')) return value;
  if (value.startsWith('//')) return `${window.location.protocol}${value}`;

  if (value.includes('/assets/products/')) {
    const filename = value.substring(value.indexOf('/assets/products/') + '/assets/products/'.length);
    const slug = filename.split('.')[0];
    if (categoryImages[slug]) {
      return categoryImages[slug];
    }
  }

  if (value.startsWith('/uploads')) {
    return `${getBackendHost()}${value}`;
  }
  if (value.startsWith('uploads/')) {
    return `${getBackendHost()}/${value}`;
  }

  return `${getBackendHost()}/uploads/${value.replace(/^\/+/, '')}`;
};

export const fallbackProductImage = PLACEHOLDER_SVG;
