import { FIELD_LIMITS } from '../types/marketplace';

const MAX_DIMENSION = 720;
const THUMBNAIL_DIMENSION = 420;
const MAX_THUMBNAIL_BYTES = 48000;
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Unable to read file: ${file.name}`));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
    img.src = src;
  });
}

function renderScaledJpeg(
  img: HTMLImageElement,
  maxDimension: number,
  maxBytes: number,
  initialQuality: number
): string {
  const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
  const width = Math.max(1, Math.round(img.width * scale));
  const height = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to initialize image processor.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  let quality = initialQuality;
  let output = canvas.toDataURL('image/jpeg', quality);

  while (output.length > maxBytes && quality > 0.35) {
    quality -= 0.1;
    output = canvas.toDataURL('image/jpeg', quality);
  }

  if (output.length > maxBytes) {
    throw new Error('Image exceeds the compressed upload size limit.');
  }

  return output;
}

export async function compressUploadedPhoto(file: File): Promise<string> {
  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    throw new Error(
      `"${file.name}" must be a JPEG, PNG, or WebP photo.`
    );
  }
  if (file.size <= 0 || file.size > MAX_UPLOAD_BYTES) {
    throw new Error(`"${file.name}" must be under 12 MB before compression.`);
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadImage(rawDataUrl);
  return renderScaledJpeg(img, MAX_DIMENSION, FIELD_LIMITS.maxPhotoBytes, 0.74);
}

export async function createCompactThumbnail(src: string): Promise<string> {
  if (src.startsWith('/src/assets/images/')) {
    return src;
  }
  const img = await loadImage(src);
  return renderScaledJpeg(img, THUMBNAIL_DIMENSION, MAX_THUMBNAIL_BYTES, 0.68);
}
