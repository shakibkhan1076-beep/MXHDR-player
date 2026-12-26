export interface ExtractedVideoInfo {
  thumbnail?: string;
  duration?: number;
  width?: number;
  height?: number;
}

type QueueTask = {
  url: string;
  thumbWidth: number;
  resolve: (info: ExtractedVideoInfo) => void;
};

const pendingQueue: QueueTask[] = [];
let activeCount = 0;
let maxConcurrency = 2;

export function setThumbnailConcurrency(limit: number) {
  maxConcurrency = Math.max(1, Math.min(4, Math.round(limit)));
  pumpQueue();
}

function pumpQueue() {
  while (activeCount < maxConcurrency && pendingQueue.length > 0) {
    const task = pendingQueue.shift();
    if (!task) break;
    activeCount += 1;
    void runSingleExtraction(task.url, task.thumbWidth).then((info) => {
      activeCount -= 1;
      task.resolve(info);
      pumpQueue();
    });
  }
}

/**
 * Concurrency-limited video metadata & frame extractor.
 * Prevents low-end phones from spawning dozens of hardware decoders at once when
 * scanning large folders.
 */
export function extractVideoMetadata(
  url: string,
  thumbWidth = 320
): Promise<ExtractedVideoInfo> {
  return new Promise((resolve) => {
    pendingQueue.push({ url, thumbWidth, resolve });
    pumpQueue();
  });
}

function runSingleExtraction(url: string, thumbWidth: number): Promise<ExtractedVideoInfo> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;

    const finish = (info: ExtractedVideoInfo) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.pause();
      video.removeAttribute('src');
      video.load();
      resolve(info);
    };

    const timer = window.setTimeout(() => finish({}), 5500);

    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';

    video.onloadedmetadata = () => {
      const duration =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
      const targetTime = duration ? Math.min(Math.max(1, duration * 0.14), 15) : 0.5;
      try {
        video.currentTime = targetTime;
      } catch {
        finish({
          duration,
          width: video.videoWidth || undefined,
          height: video.videoHeight || undefined,
        });
      }
    };

    video.onseeked = () => {
      try {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (w > 0 && h > 0) {
          const canvas = document.createElement('canvas');
          const safeW = Math.max(160, Math.min(400, thumbWidth));
          const thumbH = Math.max(1, Math.round((h / w) * safeW));
          canvas.width = safeW;
          canvas.height = thumbH;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, safeW, thumbH);
            const thumbnail = canvas.toDataURL('image/jpeg', 0.68);
            finish({
              thumbnail,
              duration: Number.isFinite(video.duration) ? video.duration : undefined,
              width: w,
              height: h,
            });
            return;
          }
        }
      } catch {
        // Canvas tainted by CORS or unsupported codec
      }
      finish({
        duration: Number.isFinite(video.duration) ? video.duration : undefined,
        width: video.videoWidth || undefined,
        height: video.videoHeight || undefined,
      });
    };

    video.onerror = () => finish({});
    video.src = url;
  });
}
