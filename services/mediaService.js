const crypto = require('crypto');
const path = require('path');
const fsp = require('fs/promises');
const sharp = require('sharp');

function escapeXml(str) {
  return String(str).replace(/[&<>'"]/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    "'": '&apos;',
    '"': '&quot;'
  }[ch]));
}

function normalizeQuality(quality) {
  const num = Number(quality);
  if (!Number.isFinite(num)) {
    return 80;
  }
  return Math.min(95, Math.max(30, Math.round(num)));
}

function createWatermarkSvg(text, targetWidth, targetHeight) {
  const maxAllowedWidth = Math.max(1, targetWidth - 16);
  const maxAllowedHeight = Math.max(1, targetHeight - 16);

  const svgWidth = Math.min(360, maxAllowedWidth);
  const svgHeight = Math.min(44, maxAllowedHeight);

  if (svgWidth < 20 || svgHeight < 14) {
    return null;
  }

  const fontSize = Math.max(11, Math.min(18, Math.floor(svgHeight * 0.42)));
  const safeText = escapeXml(text);

  const svg =
    `<svg width="${svgWidth}" height="${svgHeight}" xmlns="http://www.w3.org/2000/svg">` +
    `<rect x="0" y="0" width="${svgWidth}" height="${svgHeight}" rx="6" fill="rgba(0,0,0,0.5)" />` +
    `<text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" ` +
    `font-family="Arial, sans-serif" font-size="${fontSize}" fill="rgba(255,255,255,0.92)">` +
    `${safeText}` +
    `</text>` +
    `</svg>`;

  return Buffer.from(svg, 'utf8');
}

async function processImage(buffer, uploadsDir, options = {}) {
  const id = crypto.randomUUID();
  const quality = normalizeQuality(options.quality);
  const rawWatermark = typeof options.watermarkText === 'string'
    ? options.watermarkText.trim().slice(0, 30)
    : '';

  const rotatedPipeline = sharp(buffer, { failOn: 'error' }).rotate();
  const metadata = await rotatedPipeline.metadata();

  if (!metadata.width || !metadata.height) {
    const err = new Error('Не удалось определить размеры изображения');
    err.statusCode = 400;
    throw err;
  }

  const thumbFileName = `${id}-thumb.webp`;
  const fullFileName = `${id}-full.webp`;
  const thumbPath = path.join(uploadsDir, thumbFileName);
  const fullPath = path.join(uploadsDir, fullFileName);

  await sharp(buffer, { failOn: 'error' })
    .rotate()
    .resize(300, 300, { fit: 'cover' })
    .webp({ quality: 75 })
    .toFile(thumbPath);

  let fullPipeline = sharp(buffer, { failOn: 'error' })
    .rotate()
    .resize({ width: 1200, withoutEnlargement: true });

  const expectedWidth = Math.min(metadata.width, 1200);
  const expectedHeight = Math.round(metadata.height * (expectedWidth / metadata.width));

  if (rawWatermark.length > 0) {
    const svgBuffer = createWatermarkSvg(rawWatermark, expectedWidth, expectedHeight);
    if (svgBuffer) {
      fullPipeline = fullPipeline.composite([
        {
          input: svgBuffer,
          gravity: 'southeast'
        }
      ]);
    }
  }

  await fullPipeline
    .webp({ quality })
    .toFile(fullPath);

  const fullStat = await fsp.stat(fullPath);
  const originalSize = buffer.length;
  const processedSize = fullStat.size;
  const savingsPercent = originalSize > 0
    ? Number((((originalSize - processedSize) / originalSize) * 100).toFixed(1))
    : 0;

  return {
    id,
    originalFormat: options.originalFormat || 'unknown',
    originalSize,
    processedSize,
    savingsPercent,
    quality,
    watermarkText: rawWatermark,
    width: expectedWidth,
    height: expectedHeight,
    thumbUrl: `/uploads/${thumbFileName}`,
    fullUrl: `/uploads/${fullFileName}`,
    createdAt: new Date().toISOString()
  };
}

module.exports = { processImage };
