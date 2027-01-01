/** What DeviantArt and the server take. The server checks it again. */
const TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};
export const UPLOAD_TYPES = [...new Set(Object.values(TYPES))];
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const extensionOf = ({ name }: File) => /\.([^.]+)$/.exec(name)?.[1].toLowerCase() ?? '';

/** The type of a file, or null if it cannot be used. Some systems do not know it for a video. */
export function uploadType(file: File): string | null {
  const type = file.type || TYPES[extensionOf(file)];
  return UPLOAD_TYPES.includes(type) ? type : null;
}

/** Why a file cannot be used: in two words, and what to do. Null if it can. */
export function whyNotUsable(file: File): { short: string; text: string } | null {
  if (!uploadType(file)) {
    const kind = extensionOf(file).toUpperCase() || 'This file type';
    const isPicture = file.type.startsWith('image/');
    return {
      short: 'wrong type',
      text: isPicture
        ? `${kind} is not supported. Save it as PNG or JPEG.`
        : `${kind} is not supported. Use PNG, JPEG, GIF, WebP, MP4, WebM or MOV.`,
    };
  }
  if (file.size === 0) return { short: 'empty', text: 'The file is empty.' };
  if (file.size > MAX_UPLOAD_BYTES) {
    const size = Math.ceil(file.size / 1024 / 1024);
    return { short: 'too large', text: `It has ${size} MB. The limit is 50 MB.` };
  }
  return null;
}

export interface MediaSize {
  width?: number;
  height?: number;
  /** Seconds, of a video */
  duration?: number;
}

/**
 * Width and height of a picture or a video. Null for a picture that cannot be opened: every browser
 * reads these types, so the file is damaged and DeviantArt would refuse it. Empty for a video that
 * this browser cannot play, or if it takes too long: those can still be uploaded.
 */
export function sizeOf(
  source: string,
  type: string,
  timeoutMs = 10_000
): Promise<MediaSize | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({}), timeoutMs);
    const done = (size: MediaSize | null) => {
      clearTimeout(timer);
      resolve(size);
    };
    if (type.startsWith('video/')) {
      const video = document.createElement('video');
      video.preload = 'metadata';
      video.onloadedmetadata = () => {
        const { videoWidth: width, videoHeight: height, duration } = video;
        done({ width, height, ...(Number.isFinite(duration) ? { duration } : {}) });
      };
      video.onerror = () => done({});
      video.src = source;
    } else {
      const image = new Image();
      image.onload = () => done({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => done(null);
      image.src = source;
    }
  });
}
