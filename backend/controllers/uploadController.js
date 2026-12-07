import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import multer from 'multer';
import mongoose from 'mongoose';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/x-icon', 'image/vnd.microsoft.icon']);
const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.ico']);
const ALLOWED_UPLOAD_CATEGORIES = new Set(['promotions', 'reviews', 'support', 'evidence', 'brand', 'products', 'events']);
const SAFE_FILENAME_REGEX = /^[a-zA-Z0-9._-]+$/;
const UPLOADS_ROOT = path.resolve(__dirname, '..', '..', 'uploads');
const MAX_IMAGE_SIZE_BYTES = 5 * 1024 * 1024;

/**
 * Validates that the uploaded buffer matches the magic bytes of a supported raster image.
 */
const isValidImageMagicBytes = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return true;
  }

  // GIF: GIF87a or GIF89a
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38 &&
    (buffer[4] === 0x37 || buffer[4] === 0x39) &&
    buffer[5] === 0x61
  ) {
    return true;
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return true;
  }

  // ICO / CUR: 00 00 01 00 or 00 00 02 00
  if (
    buffer[0] === 0x00 &&
    buffer[1] === 0x00 &&
    (buffer[2] === 0x01 || buffer[2] === 0x02) &&
    buffer[3] === 0x00
  ) {
    return true;
  }

  return false;
};

const storage = multer.memoryStorage();

const fileFilter = (_req, file, cb) => {
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    return cb(new Error('Only image files (jpg, png, webp, gif) are allowed'));
  }
  cb(null, true);
};

export const promotionImageUploadMiddleware = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
}).single('image');

export const reviewImageUploadMiddleware = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
}).array('images', 5);

export const supportImageUploadMiddleware = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
}).array('images', 5);

export const evidenceImageUploadMiddleware = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
}).array('images', 5);

export const brandLogoUploadMiddleware = multer({
  storage,
  fileFilter,
  limits: { fileSize: 2 * 1024 * 1024 },
}).single('logo');

export const productImageUploadMiddleware = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
}).array('images', 5);

export const productSingleImageUploadMiddleware = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
}).single('image');

const uploadToGridFS = (file, category) => {
  return new Promise((resolve, reject) => {
    if (!isValidImageMagicBytes(file?.buffer)) {
      const err = new Error('Invalid image file content (magic bytes mismatch)');
      err.statusCode = 400;
      return reject(err);
    }
    if (!mongoose.connection.db) {
      return reject(new Error('Database connection not established'));
    }
    const db = mongoose.connection.db;
    const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'uploads' });

    const ext = path.extname(file.originalname || '').toLowerCase() || '.jpg';
    const safeExt = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.ico'].includes(ext) ? ext : '.jpg';
    const stamp = Date.now();
    const random = crypto.randomBytes(6).toString('hex');
    const filename = `${category}_${stamp}_${random}${safeExt}`;

    const uploadStream = bucket.openUploadStream(filename, {
      contentType: file.mimetype,
      metadata: { category }
    });

    uploadStream.end(file.buffer);

    uploadStream.on('finish', () => {
      resolve(filename);
    });

    uploadStream.on('error', reject);
  });
};

export const uploadPromotionImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Image file is required' });
    }

    const filename = await uploadToGridFS(req.file, 'promotion');
    const host = `${req.protocol}://${req.get('host')}`;
    const relativePath = `/uploads/promotions/${filename}`;

    return res.status(201).json({
      success: true,
      data: {
        url: `${host}${relativePath}`,
        relative_url: relativePath,
        filename,
        size: req.file.size,
        mimetype: req.file.mimetype,
      },
      message: 'Upload successful',
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const uploadReviewImages = async (req, res) => {
  try {
    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one image file is required' });
    }

    const host = `${req.protocol}://${req.get('host')}`;
    const mapped = await Promise.all(files.map(async (file) => {
      const filename = await uploadToGridFS(file, 'review');
      const relativePath = `/uploads/reviews/${filename}`;
      return {
        url: `${host}${relativePath}`,
        relative_url: relativePath,
        filename,
        size: file.size,
        mimetype: file.mimetype,
      };
    }));

    return res.status(201).json({
      success: true,
      data: {
        urls: mapped.map((item) => item.url),
        files: mapped,
      },
      message: 'Upload successful',
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const uploadSupportImages = async (req, res) => {
  try {
    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one image file is required' });
    }

    const host = `${req.protocol}://${req.get('host')}`;
    const mapped = await Promise.all(files.map(async (file) => {
      const filename = await uploadToGridFS(file, 'support');
      const relativePath = `/uploads/support/${filename}`;
      return {
        url: `${host}${relativePath}`,
        relative_url: relativePath,
        filename,
        size: file.size,
        mimetype: file.mimetype,
      };
    }));

    return res.status(201).json({
      success: true,
      data: {
        urls: mapped.map((item) => item.url),
        files: mapped,
      },
      message: 'Upload successful',
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const uploadEvidenceImages = async (req, res) => {
  try {
    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one image file is required' });
    }

    const host = `${req.protocol}://${req.get('host')}`;
    const mapped = await Promise.all(files.map(async (file) => {
      const filename = await uploadToGridFS(file, 'evidence');
      const relativePath = `/uploads/evidence/${filename}`;
      return {
        url: `${host}${relativePath}`,
        relative_url: relativePath,
        filename,
        size: file.size,
        mimetype: file.mimetype,
      };
    }));

    return res.status(201).json({
      success: true,
      data: {
        urls: mapped.map((item) => item.url),
        files: mapped,
      },
      message: 'Upload successful',
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const uploadBrandLogo = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Logo image file is required' });
    }
    
    const filename = await uploadToGridFS(req.file, 'brand_logo');
    const host = `${req.protocol}://${req.get('host')}`;
    const relativePath = `/uploads/brand/${filename}`;
    
    return res.status(201).json({
      success: true,
      data: {
        url: `${host}${relativePath}`,
        relative_url: relativePath,
        filename,
        size: req.file.size,
        mimetype: req.file.mimetype,
      },
      message: 'Logo uploaded successfully',
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const uploadProductImages = async (req, res) => {
  try {
    const files = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: 'At least one image file is required' });
    }

    const host = `${req.protocol}://${req.get('host')}`;
    const mapped = await Promise.all(files.map(async (file) => {
      const filename = await uploadToGridFS(file, 'product');
      const relativePath = `/uploads/products/${filename}`;
      return {
        url: `${host}${relativePath}`,
        relative_url: relativePath,
        filename,
        size: file.size,
        mimetype: file.mimetype,
      };
    }));

    return res.status(201).json({
      success: true,
      data: {
        urls: mapped.map((item) => item.url),
        files: mapped,
      },
      message: 'Product images uploaded successfully',
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

export const serveFile = async (req, res) => {
  try {
    const { category, filename } = req.params;

    if (!ALLOWED_UPLOAD_CATEGORIES.has(String(category || ''))) {
      return res.status(400).send('Invalid file category');
    }

    if (
      !filename ||
      !SAFE_FILENAME_REGEX.test(filename) ||
      filename.includes('..') ||
      filename.includes('/') ||
      filename.includes('\\')
    ) {
      return res.status(400).send('Invalid filename');
    }

    res.set('X-Content-Type-Options', 'nosniff');

    if (mongoose.connection.db) {
      const db = mongoose.connection.db;
      const bucket = new mongoose.mongo.GridFSBucket(db, { bucketName: 'uploads' });
      const files = await bucket.find({ filename }).toArray();

      if (files.length > 0) {
        const file = files[0];
        const safeContentType = ALLOWED_MIME_TYPES.has(file.contentType)
          ? file.contentType
          : 'application/octet-stream';
        res.set('Content-Type', safeContentType);
        res.set('Cache-Control', 'public, max-age=31536000');
        const downloadStream = bucket.openDownloadStream(file._id);
        downloadStream.on('error', () => {
          if (!res.headersSent) res.status(404).send('File not found');
        });
        return downloadStream.pipe(res);
      }
    }

    // Fallback to local disk for backward compatibility with strict path containment & extension allowlist
    const ext = path.extname(filename).toLowerCase();
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
      return res.status(400).send('Invalid file type');
    }
    const localPath = path.resolve(UPLOADS_ROOT, category, filename);
    if (!localPath.startsWith(UPLOADS_ROOT + path.sep)) {
      return res.status(403).send('Forbidden');
    }
    if (fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
      res.set('Cache-Control', 'public, max-age=31536000');
      return res.sendFile(localPath);
    }

    return res.status(404).send('File not found');
  } catch (err) {
    return res.status(500).send('Error serving file');
  }
};

export const eventImageUploadMiddleware = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_SIZE_BYTES },
}).single('image');

export const uploadEventImage = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Image file is required' });
    }

    const filename = await uploadToGridFS(req.file, 'event');
    const host = `${req.protocol}://${req.get('host')}`;
    const relativePath = `/uploads/events/${filename}`;

    return res.status(201).json({
      success: true,
      data: {
        url: `${host}${relativePath}`,
        relative_url: relativePath,
        filename,
        size: req.file.size,
        mimetype: req.file.mimetype,
      },
      message: 'Upload successful',
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

