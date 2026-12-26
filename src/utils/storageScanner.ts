export interface ScannedVideoFile {
  file: File;
  folder: string;
  relativePath: string;
}

const DB_NAME = 'clearframe_storage_v1';
const STORE_NAME = 'folder_handles';

// Broad universal video format filter (modern, legacy, mobile, broadcast & camcorder)
export const VIDEO_EXT_RE =
  /\.(mp4|m4v|webm|mkv|mov|avi|flv|f4v|wmv|asf|3gp|3g2|ts|m2ts|mts|mpg|mpeg|mpe|vob|ogv|ogg|rmvb|rm|divx|xvid|mxf|dv|hevc|h264|h265)$/i;

type DirectoryHandleWithPerm = FileSystemDirectoryHandle & {
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<PermissionState>;
  values?: () => AsyncIterable<FileSystemHandle>;
};

export function supportsDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export interface StoredFolderRecord {
  id: string;
  name: string;
  handle: FileSystemDirectoryHandle;
  addedAt: number;
}

export async function saveFolderHandle(handle: FileSystemDirectoryHandle): Promise<StoredFolderRecord> {
  const db = await openDb();
  const record: StoredFolderRecord = {
    id: `dir-${handle.name}-${Date.now()}`,
    name: handle.name,
    handle,
    addedAt: Date.now(),
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  db.close();
  return record;
}

export async function getStoredFolderHandles(): Promise<StoredFolderRecord[]> {
  try {
    const db = await openDb();
    const rows = await new Promise<StoredFolderRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).getAll();
      req.onsuccess = () => resolve((req.result as StoredFolderRecord[]) || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    return rows;
  } catch {
    return [];
  }
}

export async function deleteStoredFolderHandle(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function clearAllFolderHandles(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
  } catch {
    // ignore
  }
}

export async function pickVideoFolder(): Promise<FileSystemDirectoryHandle | null> {
  if (!supportsDirectoryPicker()) return null;
  try {
    const picker = (window as unknown as {
      showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandle>;
    }).showDirectoryPicker;
    return await picker({ mode: 'read', id: 'clearframe-media-library' });
  } catch {
    return null;
  }
}

export async function checkOrRequestPermission(
  handle: FileSystemDirectoryHandle,
  interactive: boolean
): Promise<boolean> {
  const h = handle as DirectoryHandleWithPerm;
  try {
    if (h.queryPermission) {
      const current = await h.queryPermission({ mode: 'read' });
      if (current === 'granted') return true;
    }
    if (interactive && h.requestPermission) {
      const asked = await h.requestPermission({ mode: 'read' });
      return asked === 'granted';
    }
    return false;
  } catch {
    return false;
  }
}

export function isSupportedVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || VIDEO_EXT_RE.test(file.name);
}

export async function scanDirectoryRecursively(
  dirHandle: FileSystemDirectoryHandle,
  parentFolderName = dirHandle.name,
  depth = 0,
  results: ScannedVideoFile[] = []
): Promise<ScannedVideoFile[]> {
  if (depth > 5) return results;
  const h = dirHandle as DirectoryHandleWithPerm;
  if (!h.values) return results;

  try {
    for await (const entry of h.values()) {
      if (entry.name.startsWith('.')) continue;

      if (entry.kind === 'directory') {
        await scanDirectoryRecursively(
          entry as FileSystemDirectoryHandle,
          entry.name,
          depth + 1,
          results
        );
      } else if (entry.kind === 'file' && VIDEO_EXT_RE.test(entry.name)) {
        try {
          const fileHandle = entry as FileSystemFileHandle;
          const file = await fileHandle.getFile();
          results.push({
            file,
            folder: parentFolderName || 'Videos',
            relativePath: `${parentFolderName}/${file.name}`,
          });
        } catch {
          // Skip unreadable files
        }
      }
    }
  } catch {
    // Folder permission revoked mid-scan
  }

  return results;
}
