const path = require('path');
const fs = require('fs');
const fsp = require('fs/promises');
const express = require('express');
const multer = require('multer');
const { detectImageFormat } = require('./utils/magicBytes');
const { processImage } = require('./services/mediaService');

const app = express();
const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const MANIFEST_PATH = path.join(UPLOADS_DIR, 'manifest.json');

function ensureStorageSync() {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  if (!fs.existsSync(MANIFEST_PATH)) {
    fs.writeFileSync(MANIFEST_PATH, '[]', 'utf8');
  }
}

async function readManifest() {
  ensureStorageSync();
  try {
    const raw = await fsp.readFile(MANIFEST_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeManifest(items) {
  ensureStorageSync();
  await fsp.writeFile(MANIFEST_PATH, JSON.stringify(items, null, 2), 'utf8');
}

function isSafeId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id);
}

ensureStorageSync();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024,
    files: 1
  }
});

app.use(express.static(PUBLIC_DIR));
app.use('/uploads', express.static(UPLOADS_DIR));

app.get('/api/images', async (req, res, next) => {
  try {
    const items = await readManifest();
    res.json(items);
  } catch (err) {
    next(err);
  }
});

app.post('/api/images', upload.single('image'), async (req, res, next) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: 'Файл изображения не передан (поле image)' });
    }

    const format = detectImageFormat(req.file.buffer);
    if (!format) {
      return res.status(400).json({
        error: 'Файл не является допустимым изображением (поддерживаются JPEG, PNG, WebP)'
      });
    }

    const record = await processImage(req.file.buffer, UPLOADS_DIR, {
      originalFormat: format,
      watermarkText: req.body?.watermark || '',
      quality: req.body?.quality
    });

    const items = await readManifest();
    items.unshift(record);
    await writeManifest(items);

    return res.status(201).json(record);
  } catch (err) {
    if (err?.statusCode === 400 || err?.code === 'VIPS_ERROR') {
      return res.status(400).json({
        error: 'Повреждённый или некорректный файл изображения'
      });
    }
    return next(err);
  }
});

app.delete('/api/images/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!isSafeId(id)) {
      return res.status(400).json({ error: 'Некорректный идентификатор изображения' });
    }

    const items = await readManifest();
    const index = items.findIndex((item) => item.id === id);
    if (index === -1) {
      return res.status(404).json({ error: 'Изображение не найдено' });
    }

    const thumbPath = path.join(UPLOADS_DIR, `${id}-thumb.webp`);
    const fullPath = path.join(UPLOADS_DIR, `${id}-full.webp`);

    for (const filePath of [thumbPath, fullPath]) {
      try {
        await fsp.unlink(filePath);
      } catch (err) {
        if (err.code !== 'ENOENT') {
          throw err;
        }
      }
    }

    const [removed] = items.splice(index, 1);
    await writeManifest(items);

    return res.json({ deleted: true, id: removed.id });
  } catch (err) {
    return next(err);
  }
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: 'Файл превышает лимит 5 МБ' });
    }
    return res.status(400).json({ error: `Ошибка загрузки: ${err.code}` });
  }

  console.error('Ошибка сервера:', err);
  return res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

app.listen(PORT, () => {
  console.log(`Сервер запущен: http://localhost:${PORT}`);
});
