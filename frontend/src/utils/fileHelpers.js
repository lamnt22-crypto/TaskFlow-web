export const ACCEPTED_COPILOT_FILES =
  'image/png,image/jpeg,image/webp,image/gif,.pdf,.docx,.xlsx,.xls,.csv,.txt,.md';

export const MAX_COPILOT_FILE_BYTES = 10 * 1024 * 1024; // 10MB

export const formatFileSize = (bytes = 0) => {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
};

export const getFileVisualInfo = (fileName = '', mimeType = '') => {
  const lowerName = String(fileName).toLowerCase();
  const lowerMime = String(mimeType).toLowerCase();

  if (lowerMime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/.test(lowerName)) {
    return { icon: '🖼️', tag: 'IMAGE', badgeClass: 'bg-sky-500/15 text-sky-600 dark:text-sky-300 border-sky-500/30' };
  }
  if (lowerMime === 'application/pdf' || lowerName.endsWith('.pdf')) {
    return { icon: '📕', tag: 'PDF', badgeClass: 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30' };
  }
  if (lowerMime.includes('wordprocessingml') || lowerName.endsWith('.docx')) {
    return { icon: '📘', tag: 'WORD', badgeClass: 'bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/30' };
  }
  if (
    lowerMime.includes('spreadsheetml') ||
    lowerMime.includes('ms-excel') ||
    lowerMime === 'text/csv' ||
    /\.(xlsx|xls|csv)$/.test(lowerName)
  ) {
    return { icon: '📗', tag: 'EXCEL', badgeClass: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 border-emerald-500/30' };
  }
  return { icon: '📄', tag: 'DOC', badgeClass: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30' };
};

/**
 * Downscale oversized raster images before upload to keep text legible
 * while cutting upload latency and Gemini Vision token cost by 50-70%.
 */
export const optimizeImageForUpload = async (file, maxDimension = 1600, quality = 0.86) => {
  if (!file || !String(file.type || '').startsWith('image/') || file.type === 'image/gif') {
    return file;
  }
  if (file.size <= 450 * 1024) {
    return file;
  }

  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);

    img.onload = () => {
      try {
        let { width, height } = img;
        if (width <= maxDimension && height <= maxDimension && file.size <= 900 * 1024) {
          URL.revokeObjectURL(objectUrl);
          return resolve(file);
        }

        const scale = Math.min(1, maxDimension / Math.max(width, height));
        const targetW = Math.max(1, Math.round(width * scale));
        const targetH = Math.max(1, Math.round(height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const targetMime = file.type === 'image/png' ? 'image/webp' : 'image/jpeg';
        const baseName = file.name.replace(/\.[^.]+$/, '') || 'image';
        const nextExt = targetMime === 'image/webp' ? 'webp' : 'jpg';

        canvas.toBlob(
          (blob) => {
            URL.revokeObjectURL(objectUrl);
            if (!blob || blob.size >= file.size) {
              return resolve(file);
            }
            resolve(new File([blob], `${baseName}.${nextExt}`, { type: targetMime }));
          },
          targetMime,
          quality,
        );
      } catch (_) {
        URL.revokeObjectURL(objectUrl);
        resolve(file);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };

    img.src = objectUrl;
  });
};
