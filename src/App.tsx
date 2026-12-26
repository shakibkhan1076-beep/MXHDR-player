import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MxLibrary, type ConnectedFolderInfo } from './components/MxLibrary';
import { OpenStreamModal } from './components/OpenStreamModal';
import { PinVaultModal } from './components/PinVaultModal';
import { VideoTheater } from './components/VideoTheater';
import type {
  AppSettings,
  CustomPlaylist,
  MediaItem,
  SubtitleStyle,
  WatchHistoryEntry,
} from './types/player';
import {
  checkOrRequestPermission,
  clearAllFolderHandles,
  deleteStoredFolderHandle,
  getStoredFolderHandles,
  isSupportedVideoFile,
  pickVideoFolder,
  saveFolderHandle,
  scanDirectoryRecursively,
  supportsDirectoryPicker,
  type StoredFolderRecord,
} from './utils/storageScanner';
import { resolvePerformanceTier } from './utils/codecSupport';
import { isNativeAndroidApp, scanNativeDeviceVideos } from './utils/nativeBridge';
import { extractVideoMetadata, setThumbnailConcurrency } from './utils/thumbnailer';

const STORAGE_HISTORY = 'clearframe_history_v2';
const STORAGE_PLAYLISTS = 'clearframe_playlists_v2';
const STORAGE_SETTINGS = 'clearframe_settings_v2';
const STORAGE_SUB_STYLE = 'clearframe_sub_style_v2';

const DEFAULT_SETTINGS: AppSettings = {
  defaultSpeed: 1,
  autoPlayNext: true,
  autoResume: true,
  defaultFrameSmooth: 'off',
  performanceMode: 'auto',
  vaultPin: null,
  showRemainingTime: false,
  theme: 'dark',
};

const DEFAULT_SUB_STYLE: SubtitleStyle = {
  size: 'md',
  color: 'white',
  bg: 'translucent',
  raised: false,
};

function makeHistoryKey(item: MediaItem): string {
  return `${item.kind}:${item.title}:${item.fileSizeBytes ?? 0}`;
}

function makeDedupKey(title: string, size: number | undefined, folder: string): string {
  return `${folder.toLowerCase()}::${title.toLowerCase()}::${size ?? 0}`;
}

export default function App() {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [activeItem, setActiveItem] = useState<MediaItem | null>(null);
  const [activeQueue, setActiveQueue] = useState<MediaItem[] | null>(null);
  const [inTheater, setInTheater] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [streamModalOpen, setStreamModalOpen] = useState(false);
  const [vaultUnlocked, setVaultUnlocked] = useState(false);
  const [pinModal, setPinModal] = useState<{ open: boolean; mode: 'setup' | 'unlock' }>({
    open: false,
    mode: 'unlock',
  });

  // Folder permission auto-scan state
  const [folderRecords, setFolderRecords] = useState<StoredFolderRecord[]>([]);
  const [connectedFolders, setConnectedFolders] = useState<ConnectedFolderInfo[]>([]);
  const [isScanning, setIsScanning] = useState(false);
  const [permissionNotice, setPermissionNotice] = useState<string | null>(null);

  const miniVideoElRef = useRef<HTMLVideoElement | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const itemsRef = useRef<MediaItem[]>([]);

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const [history, setHistory] = useState<WatchHistoryEntry[]>(() => {
    try {
      const s = localStorage.getItem(STORAGE_HISTORY);
      return s ? (JSON.parse(s) as WatchHistoryEntry[]) : [];
    } catch {
      return [];
    }
  });

  const [playlists, setPlaylists] = useState<CustomPlaylist[]>(() => {
    try {
      const s = localStorage.getItem(STORAGE_PLAYLISTS);
      return s ? (JSON.parse(s) as CustomPlaylist[]) : [];
    } catch {
      return [];
    }
  });

  const [settings, setSettings] = useState<AppSettings>(() => {
    try {
      const s = localStorage.getItem(STORAGE_SETTINGS);
      return s ? { ...DEFAULT_SETTINGS, ...(JSON.parse(s) as Partial<AppSettings>) } : DEFAULT_SETTINGS;
    } catch {
      return DEFAULT_SETTINGS;
    }
  });

  const [subtitleStyle, setSubtitleStyle] = useState<SubtitleStyle>(() => {
    try {
      const s = localStorage.getItem(STORAGE_SUB_STYLE);
      return s ? { ...DEFAULT_SUB_STYLE, ...(JSON.parse(s) as Partial<SubtitleStyle>) } : DEFAULT_SUB_STYLE;
    } catch {
      return DEFAULT_SUB_STYLE;
    }
  });

  useEffect(() => {
    return () => {
      objectUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_HISTORY, JSON.stringify(history));
    } catch {
      // ignore
    }
  }, [history]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PLAYLISTS, JSON.stringify(playlists));
    } catch {
      // ignore
    }
  }, [playlists]);

  const performanceTier = useMemo(
    () => resolvePerformanceTier(settings.performanceMode),
    [settings.performanceMode]
  );

  useEffect(() => {
    setThumbnailConcurrency(performanceTier === 'lite' ? 1 : performanceTier === 'ultra' ? 3 : 2);
  }, [performanceTier]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SETTINGS, JSON.stringify(settings));
    } catch {
      // ignore
    }
    document.documentElement.classList.toggle('dark', settings.theme === 'dark');
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', settings.theme === 'dark' ? '#0A0D12' : '#FFFFFF');
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_SUB_STYLE, JSON.stringify(subtitleStyle));
    } catch {
      // ignore
    }
  }, [subtitleStyle]);

  const ingestScannedFiles = useCallback(
    (scanned: Array<{ file: File; folder: string }>) => {
      if (scanned.length === 0) return 0;

      const existingKeys = new Set(
        itemsRef.current
          .filter((it) => it.kind === 'local')
          .map((it) => makeDedupKey(it.title, it.fileSizeBytes, it.folder))
      );

      const added: MediaItem[] = [];
      scanned.forEach(({ file, folder }, idx) => {
        const key = makeDedupKey(file.name, file.size, folder);
        if (existingKeys.has(key)) return;
        existingKeys.add(key);

        const url = URL.createObjectURL(file);
        objectUrlsRef.current.push(url);

        added.push({
          id: `local-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
          title: file.name,
          folder: folder || 'Videos',
          url,
          kind: 'local',
          fileSizeBytes: file.size,
          mimeType: file.type || 'video',
          addedAt: file.lastModified || Date.now() + idx,
        });
      });

      if (added.length === 0) return 0;

      setItems((prev) => [...added, ...prev]);

      // Extract real frame thumbnails and durations asynchronously through the concurrency-limited queue
      const thumbW = performanceTier === 'lite' ? 220 : 320;
      added.forEach((entry) => {
        void extractVideoMetadata(entry.url, thumbW).then((meta) => {
          if (!meta.thumbnail && !meta.duration && !meta.width) return;
          setItems((prev) =>
            prev.map((it) =>
              it.id === entry.id
                ? {
                    ...it,
                    thumbnail: meta.thumbnail ?? it.thumbnail,
                    duration: meta.duration ?? it.duration,
                    width: meta.width ?? it.width,
                    height: meta.height ?? it.height,
                  }
                : it
            )
          );
        });
      });

      return added.length;
    },
    [performanceTier]
  );

  const ingestNativeVideos = useCallback(async () => {
    setIsScanning(true);
    try {
      const records = await scanNativeDeviceVideos();
      if (records.length === 0) return 0;

      const existingKeys = new Set(
        itemsRef.current
          .filter((it) => it.kind === 'local')
          .map((it) => makeDedupKey(it.title, it.fileSizeBytes, it.folder))
      );

      const added: MediaItem[] = [];
      records.forEach((rec) => {
        const key = makeDedupKey(rec.title, rec.sizeBytes, rec.folder);
        if (existingKeys.has(key)) return;
        existingKeys.add(key);
        added.push({
          id: rec.id,
          title: rec.title,
          folder: rec.folder || 'Videos',
          url: rec.uri,
          nativeUri: rec.uri,
          kind: 'local',
          fileSizeBytes: rec.sizeBytes,
          mimeType: rec.mimeType || 'video/*',
          duration: rec.durationSec,
          width: rec.width,
          height: rec.height,
          addedAt: rec.dateModifiedMs || Date.now(),
        });
      });

      if (added.length > 0) {
        setItems((prev) => [...added, ...prev]);
      }
      return added.length;
    } finally {
      setIsScanning(false);
    }
  }, []);

  // Restore saved folder permissions on startup (or auto-scan via MediaStore in Android APK)
  useEffect(() => {
    let cancelled = false;
    async function restoreFolders() {
      if (isNativeAndroidApp()) {
        await ingestNativeVideos();
        return;
      }

      const saved = await getStoredFolderHandles();
      if (cancelled || saved.length === 0) return;

      setFolderRecords(saved);
      const infoList: ConnectedFolderInfo[] = [];
      const collected: Array<{ file: File; folder: string }> = [];
      setIsScanning(true);

      for (const rec of saved) {
        const granted = await checkOrRequestPermission(rec.handle, false);
        infoList.push({ id: rec.id, name: rec.name, needsPermission: !granted });
        if (granted) {
          const found = await scanDirectoryRecursively(rec.handle, rec.name);
          found.forEach((f) => collected.push({ file: f.file, folder: f.folder }));
        }
      }

      if (cancelled) return;
      setConnectedFolders(infoList);
      if (collected.length > 0) {
        ingestScannedFiles(collected);
      }
      setIsScanning(false);
    }

    void restoreFolders();
    return () => {
      cancelled = true;
    };
  }, [ingestScannedFiles, ingestNativeVideos]);

  const handleGrantFolderAccess = useCallback(async () => {
    setPermissionNotice(null);
    if (isNativeAndroidApp()) {
      const foundCount = await ingestNativeVideos();
      if (foundCount === 0) {
        setPermissionNotice('No new device videos found.');
      }
      return;
    }
    if (!supportsDirectoryPicker()) {
      setPermissionNotice(
        'This browser window does not support saved folder access. Tap "Scan Device Folder" to load your videos directly.'
      );
      return;
    }

    const handle = await pickVideoFolder();
    if (!handle) {
      setPermissionNotice(
        'Folder access was cancelled or blocked in this preview frame. Tap "Scan Device Folder" below or open the app in a full browser tab.'
      );
      return;
    }

    setIsScanning(true);
    try {
      const rec = await saveFolderHandle(handle);
      setFolderRecords((prev) => [rec, ...prev]);
      setConnectedFolders((prev) => [{ id: rec.id, name: rec.name, needsPermission: false }, ...prev]);

      const found = await scanDirectoryRecursively(handle, handle.name);
      const addedCount = ingestScannedFiles(found.map((f) => ({ file: f.file, folder: f.folder })));
      if (found.length === 0) {
        setPermissionNotice(`No supported video files were found inside "${handle.name}".`);
      } else if (addedCount === 0) {
        setPermissionNotice(`"${handle.name}" is already up to date.`);
      }
    } finally {
      setIsScanning(false);
    }
  }, [ingestScannedFiles]);

  const handleReconnectFolder = useCallback(
    async (id: string) => {
      const rec = folderRecords.find((r) => r.id === id);
      if (!rec) return;

      setPermissionNotice(null);
      setIsScanning(true);
      try {
        const granted = await checkOrRequestPermission(rec.handle, true);
        if (!granted) {
          setPermissionNotice(`Permission for "${rec.name}" was not granted.`);
          return;
        }
        setConnectedFolders((prev) =>
          prev.map((f) => (f.id === id ? { ...f, needsPermission: false } : f))
        );
        const found = await scanDirectoryRecursively(rec.handle, rec.name);
        ingestScannedFiles(found.map((f) => ({ file: f.file, folder: f.folder })));
      } finally {
        setIsScanning(false);
      }
    },
    [folderRecords, ingestScannedFiles]
  );

  const handleDisconnectFolder = useCallback(async (id: string) => {
    await deleteStoredFolderHandle(id);
    setFolderRecords((prev) => prev.filter((r) => r.id !== id));
    setConnectedFolders((prev) => prev.filter((f) => f.id !== id));
  }, []);

  const handleRescanFolders = useCallback(async () => {
    setPermissionNotice(null);
    if (folderRecords.length === 0) {
      await handleGrantFolderAccess();
      return;
    }

    setIsScanning(true);
    try {
      const updatedInfo: ConnectedFolderInfo[] = [];
      const collected: Array<{ file: File; folder: string }> = [];
      let pendingCount = 0;

      for (const rec of folderRecords) {
        const granted = await checkOrRequestPermission(rec.handle, false);
        if (!granted) {
          pendingCount += 1;
          updatedInfo.push({ id: rec.id, name: rec.name, needsPermission: true });
          continue;
        }
        updatedInfo.push({ id: rec.id, name: rec.name, needsPermission: false });
        const found = await scanDirectoryRecursively(rec.handle, rec.name);
        found.forEach((f) => collected.push({ file: f.file, folder: f.folder }));
      }

      setConnectedFolders(updatedInfo);
      const addedCount = ingestScannedFiles(collected);
      if (pendingCount > 0 && addedCount === 0) {
        setPermissionNotice('Tap "Allow Access" on paused folders below to refresh their videos.');
      } else if (addedCount > 0) {
        setPermissionNotice(`Found ${addedCount} new video${addedCount === 1 ? '' : 's'}.`);
      }
    } finally {
      setIsScanning(false);
    }
  }, [folderRecords, handleGrantFolderAccess, ingestScannedFiles]);

  const handleFallbackFolderFiles = useCallback(
    (files: FileList) => {
      setPermissionNotice(null);
      const valid = Array.from(files)
        .filter((f) => isSupportedVideoFile(f))
        .map((file) => {
          const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
          const parts = relPath.split('/').filter(Boolean);
          const folder = parts.length >= 2 ? parts[parts.length - 2] : 'Local Videos';
          return { file, folder };
        });

      if (valid.length === 0) {
        setPermissionNotice('No supported video files were found in the selected folder.');
        return;
      }

      setIsScanning(true);
      ingestScannedFiles(valid);
      setIsScanning(false);
    },
    [ingestScannedFiles]
  );

  // Quiet drag-and-drop handler kept for VideoTheater
  const handleDropFiles = useCallback(
    (files: FileList) => {
      const valid = Array.from(files)
        .filter((f) => isSupportedVideoFile(f))
        .map((file) => {
          const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
          const parts = relPath.split('/').filter(Boolean);
          const folder = parts.length >= 2 ? parts[parts.length - 2] : 'Local Videos';
          return { file, folder };
        });
      if (valid.length === 0) return;
      ingestScannedFiles(valid);
    },
    [ingestScannedFiles]
  );

  const handleOpenStream = useCallback((url: string, title: string) => {
    const streamItem: MediaItem = {
      id: `stream-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      title,
      folder: 'Network Streams',
      url,
      kind: 'stream',
      isHls: /\.m3u8(\?|$)/i.test(url),
      mimeType: /\.m3u8(\?|$)/i.test(url) ? 'application/vnd.apple.mpegurl' : 'video/stream',
      addedAt: Date.now(),
    };
    setItems((prev) => [streamItem, ...prev]);
    setActiveItem(streamItem);
    setActiveQueue(null);
    setInTheater(true);
  }, []);

  const handlePlayItem = useCallback((item: MediaItem, queueOverride?: MediaItem[]) => {
    setActiveItem(item);
    setActiveQueue(queueOverride ?? null);
    setInTheater(true);
  }, []);

  const handleDeleteItem = useCallback((id: string) => {
    setItems((prev) => {
      const target = prev.find((i) => i.id === id);
      if (target?.kind === 'local') URL.revokeObjectURL(target.url);
      return prev.filter((i) => i.id !== id);
    });
    setPlaylists((prev) =>
      prev.map((pl) => ({ ...pl, itemIds: pl.itemIds.filter((x) => x !== id) }))
    );
    setActiveItem((prev) => {
      if (prev?.id === id) {
        setInTheater(false);
        return null;
      }
      return prev;
    });
  }, []);

  const handleToggleFavorite = useCallback((id: string) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, favorite: !it.favorite } : it)));
  }, []);

  const handleTogglePrivate = useCallback((id: string) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, isPrivate: !it.isPrivate } : it)));
  }, []);

  const handleSaveProgress = useCallback((entry: WatchHistoryEntry) => {
    setHistory((prev) => {
      const filtered = prev.filter((h) => h.key !== entry.key);
      return [entry, ...filtered].slice(0, 30);
    });
  }, []);

  const currentPlaylist = useMemo(() => {
    if (activeQueue && activeQueue.length > 0) return activeQueue;
    return items.filter((i) => !i.isPrivate);
  }, [activeQueue, items]);

  const activeResume = useMemo(() => {
    if (!activeItem || !settings.autoResume) return undefined;
    const key = makeHistoryKey(activeItem);
    return history.find((h) => h.key === key);
  }, [activeItem, history, settings.autoResume]);

  const liveActiveItem = useMemo(() => {
    if (!activeItem) return null;
    return items.find((i) => i.id === activeItem.id) ?? activeItem;
  }, [activeItem, items]);

  return (
    <>
      {inTheater && liveActiveItem ? (
        <VideoTheater
          item={liveActiveItem}
          playlist={currentPlaylist.length > 0 ? currentPlaylist : [liveActiveItem]}
          resumeEntry={activeResume}
          defaultSpeed={settings.defaultSpeed}
          defaultFrameSmooth={settings.defaultFrameSmooth}
          performanceTier={performanceTier}
          subtitleStyle={subtitleStyle}
          onChangeSubtitleStyle={(p) => setSubtitleStyle((prev) => ({ ...prev, ...p }))}
          onBackToLibrary={() => {
            setInTheater(false);
            setIsPlaying(false);
          }}
          onSelectItem={(it) => setActiveItem(it)}
          onAddLocalFiles={handleDropFiles}
          onSaveProgress={handleSaveProgress}
          onPlayingStateChange={setIsPlaying}
          externalVideoRef={(el) => {
            miniVideoElRef.current = el;
          }}
        />
      ) : (
        <MxLibrary
          items={items}
          playlists={playlists}
          history={history}
          settings={settings}
          performanceTier={performanceTier}
          vaultUnlocked={vaultUnlocked}
          nowPlaying={liveActiveItem}
          isPlaying={isPlaying}
          isScanning={isScanning}
          connectedFolders={connectedFolders}
          permissionNotice={permissionNotice}
          onGrantFolderAccess={() => {
            void handleGrantFolderAccess();
          }}
          onReconnectFolder={(id) => {
            void handleReconnectFolder(id);
          }}
          onDisconnectFolder={(id) => {
            void handleDisconnectFolder(id);
          }}
          onRescanFolders={() => {
            void handleRescanFolders();
          }}
          onFallbackFolderFiles={handleFallbackFolderFiles}
          onToggleMiniPlay={() => {
            setInTheater(true);
          }}
          onResumePlayer={() => setInTheater(true)}
          onPlayItem={handlePlayItem}
          onOpenStreamModal={() => setStreamModalOpen(true)}
          onToggleFavorite={handleToggleFavorite}
          onTogglePrivate={handleTogglePrivate}
          onDeleteItem={handleDeleteItem}
          onCreatePlaylist={(name) =>
            setPlaylists((prev) => [
              { id: `pl-${Date.now()}`, name, itemIds: [], createdAt: Date.now() },
              ...prev,
            ])
          }
          onDeletePlaylist={(id) => setPlaylists((prev) => prev.filter((p) => p.id !== id))}
          onAddToPlaylist={(playlistId, itemId) =>
            setPlaylists((prev) =>
              prev.map((p) =>
                p.id === playlistId && !p.itemIds.includes(itemId)
                  ? { ...p, itemIds: [...p.itemIds, itemId] }
                  : p
              )
            )
          }
          onRemoveFromPlaylist={(playlistId, itemId) =>
            setPlaylists((prev) =>
              prev.map((p) =>
                p.id === playlistId
                  ? { ...p, itemIds: p.itemIds.filter((x) => x !== itemId) }
                  : p
              )
            )
          }
          onRequestUnlockVault={() => setPinModal({ open: true, mode: 'unlock' })}
          onLockVault={() => setVaultUnlocked(false)}
          onRequestSetupPin={() => setPinModal({ open: true, mode: 'setup' })}
          onUpdateSettings={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
          onClearHistory={() => setHistory([])}
          onClearLibrary={() => {
            items.forEach((it) => {
              if (it.kind === 'local') URL.revokeObjectURL(it.url);
            });
            setItems([]);
            setActiveItem(null);
            setInTheater(false);
            setFolderRecords([]);
            setConnectedFolders([]);
            setPermissionNotice(null);
            void clearAllFolderHandles();
          }}
        />
      )}

      <OpenStreamModal
        open={streamModalOpen}
        onClose={() => setStreamModalOpen(false)}
        onOpenStream={handleOpenStream}
      />

      <PinVaultModal
        open={pinModal.open}
        mode={pinModal.mode}
        expectedPin={settings.vaultPin}
        onClose={() => setPinModal((p) => ({ ...p, open: false }))}
        onSuccess={(pin) => {
          if (pinModal.mode === 'setup') {
            setSettings((prev) => ({ ...prev, vaultPin: pin }));
            setVaultUnlocked(true);
          } else {
            setVaultUnlocked(true);
          }
        }}
      />
    </>
  );
}
