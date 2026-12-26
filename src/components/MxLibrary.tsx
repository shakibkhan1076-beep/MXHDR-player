import {
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronRight,
  Clock,
  Download,
  Film,
  Folder,
  FolderOpen,
  Grid,
  Heart,
  Link2,
  List,
  ListPlus,
  ListVideo,
  Lock,
  Moon,
  MoreVertical,
  Pause,
  Play,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  Shuffle,
  Star,
  Sun,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { useMemo, useRef, useState, type DragEvent } from 'react';
import type {
  AppSettings,
  CustomPlaylist,
  FrameSmoothMode,
  MediaItem,
  PerformanceMode,
  ResolvedPerformanceTier,
  WatchHistoryEntry,
} from '../types/player';
import { detectDeviceProfile, probeVideoCodecs } from '../utils/codecSupport';
import { getNativeCapabilities, isNativeAndroidApp, playInNativeEngine } from '../utils/nativeBridge';
import { formatBytes, formatTime } from '../utils/subtitleParser';

export type NavTab = 'local' | 'playlists' | 'recent' | 'vault' | 'settings';
type LocalSubTab = 'folders' | 'all' | 'favorites';
type SortMode = 'date' | 'name' | 'size' | 'duration';
type FilterMode = 'all' | 'hd' | 'uhd' | 'in_progress' | 'unwatched';

export interface ConnectedFolderInfo {
  id: string;
  name: string;
  needsPermission: boolean;
}

interface MxLibraryProps {
  items: MediaItem[];
  playlists: CustomPlaylist[];
  history: WatchHistoryEntry[];
  settings: AppSettings;
  performanceTier: ResolvedPerformanceTier;
  vaultUnlocked: boolean;
  nowPlaying: MediaItem | null;
  isPlaying: boolean;
  isScanning: boolean;
  connectedFolders: ConnectedFolderInfo[];
  permissionNotice: string | null;
  onGrantFolderAccess: () => void;
  onReconnectFolder: (id: string) => void;
  onDisconnectFolder: (id: string) => void;
  onRescanFolders: () => void;
  onFallbackFolderFiles: (files: FileList) => void;
  onToggleMiniPlay: () => void;
  onResumePlayer: () => void;
  onPlayItem: (item: MediaItem, queueOverride?: MediaItem[]) => void;
  onOpenStreamModal: () => void;
  onToggleFavorite: (id: string) => void;
  onTogglePrivate: (id: string) => void;
  onDeleteItem: (id: string) => void;
  onCreatePlaylist: (name: string) => void;
  onDeletePlaylist: (id: string) => void;
  onAddToPlaylist: (playlistId: string, itemId: string) => void;
  onRemoveFromPlaylist: (playlistId: string, itemId: string) => void;
  onRequestUnlockVault: () => void;
  onLockVault: () => void;
  onRequestSetupPin: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onClearHistory: () => void;
  onClearLibrary: () => void;
}

const FILTER_OPTIONS: ReadonlyArray<{ id: FilterMode; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'hd', label: 'HD 720p+' },
  { id: 'uhd', label: '4K' },
  { id: 'in_progress', label: 'In Progress' },
  { id: 'unwatched', label: 'Unwatched' },
];

export function MxLibrary(props: MxLibraryProps) {
  const folderInputRef = useRef<HTMLInputElement>(null);

  const [navTab, setNavTab] = useState<NavTab>('local');
  const [subTab, setSubTab] = useState<LocalSubTab>('folders');
  const [activeFolder, setActiveFolder] = useState<string | null>(null);
  const [activePlaylistId, setActivePlaylistId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');
  const [sortMode, setSortMode] = useState<SortMode>('date');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [dragOver, setDragOver] = useState(false);
  const [menuItemId, setMenuItemId] = useState<string | null>(null);
  const [menuPlaylistId, setMenuPlaylistId] = useState<string | undefined>(undefined);
  const [playlistPickerId, setPlaylistPickerId] = useState<string | null>(null);
  const [newPlaylistName, setNewPlaylistName] = useState('');
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const isDark = props.settings.theme === 'dark';

  const toggleTheme = () => {
    props.onUpdateSettings({ theme: isDark ? 'light' : 'dark' });
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedIds(new Set());
  };

  const toggleSelectItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const historyMap = useMemo(() => {
    const map = new Map<string, WatchHistoryEntry>();
    props.history.forEach((h) => map.set(h.key, h));
    return map;
  }, [props.history]);

  const getHistoryFor = (item: MediaItem) =>
    historyMap.get(`${item.kind}:${item.title}:${item.fileSizeBytes ?? 0}`);

  const visibleItems = useMemo(() => props.items.filter((i) => !i.isPrivate), [props.items]);
  const vaultItems = useMemo(() => props.items.filter((i) => i.isPrivate), [props.items]);

  const totalIndexedBytes = useMemo(
    () => props.items.reduce((sum, item) => sum + (item.fileSizeBytes ?? 0), 0),
    [props.items]
  );

  const continueWatchingItems = useMemo(() => {
    return props.history
      .map((entry) => {
        const match = visibleItems.find(
          (i) => `${i.kind}:${i.title}:${i.fileSizeBytes ?? 0}` === entry.key
        );
        if (!match || entry.duration <= 0) return null;
        const pct = Math.min(100, (entry.currentTime / entry.duration) * 100);
        if (pct < 2 || pct > 96) return null;
        return { item: match, entry, pct };
      })
      .filter((x): x is { item: MediaItem; entry: WatchHistoryEntry; pct: number } => Boolean(x))
      .slice(0, 10);
  }, [props.history, visibleItems]);

  const applyFilterAndSort = (list: MediaItem[], applyQuickFilter = true) => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = list.filter((item) => {
      if (q && !item.title.toLowerCase().includes(q) && !item.folder.toLowerCase().includes(q)) {
        return false;
      }
      if (!applyQuickFilter || filterMode === 'all') return true;
      const prog = getHistoryFor(item);
      const pct = prog && prog.duration > 0 ? (prog.currentTime / prog.duration) * 100 : 0;
      if (filterMode === 'hd') return (item.height ?? 0) >= 720 || (item.width ?? 0) >= 1280;
      if (filterMode === 'uhd') return (item.height ?? 0) >= 2160 || (item.width ?? 0) >= 3840;
      if (filterMode === 'in_progress') return pct >= 2 && pct < 95;
      if (filterMode === 'unwatched') return pct < 2;
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortMode === 'name') return a.title.localeCompare(b.title);
      if (sortMode === 'size') return (b.fileSizeBytes ?? 0) - (a.fileSizeBytes ?? 0);
      if (sortMode === 'duration') return (b.duration ?? 0) - (a.duration ?? 0);
      return b.addedAt - a.addedAt;
    });
  };

  const folders = useMemo(() => {
    const map = new Map<
      string,
      { name: string; count: number; totalBytes: number; items: MediaItem[] }
    >();
    for (const item of visibleItems) {
      const existing = map.get(item.folder);
      if (existing) {
        existing.count += 1;
        existing.totalBytes += item.fileSizeBytes ?? 0;
        existing.items.push(item);
      } else {
        map.set(item.folder, {
          name: item.folder,
          count: 1,
          totalBytes: item.fileSizeBytes ?? 0,
          items: [item],
        });
      }
    }
    const q = searchQuery.trim().toLowerCase();
    return Array.from(map.values())
      .filter((f) => !q || f.name.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [visibleItems, searchQuery]);

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      props.onFallbackFolderFiles(e.dataTransfer.files);
    }
  };

  const triggerPermissionScan = () => props.onGrantFolderAccess();
  const triggerFallbackFolder = () => folderInputRef.current?.click();

  const playShuffle = (list: MediaItem[]) => {
    if (list.length === 0) return;
    const shuffled = [...list];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    props.onPlayItem(shuffled[0], shuffled);
  };

  const canMultiSelectHere =
    (navTab === 'local' && (Boolean(activeFolder) || subTab === 'all' || subTab === 'favorites')) ||
    (navTab === 'playlists' && Boolean(activePlaylistId)) ||
    (navTab === 'vault' && props.vaultUnlocked);

  const selectedFolderItems = activeFolder
    ? applyFilterAndSort(visibleItems.filter((i) => i.folder === activeFolder))
    : [];

  const allSortedItems = useMemo(
    () => applyFilterAndSort(visibleItems),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleItems, searchQuery, sortMode, filterMode, historyMap]
  );

  const favoriteSortedItems = useMemo(
    () => applyFilterAndSort(visibleItems.filter((i) => i.favorite), false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleItems, searchQuery, sortMode]
  );

  const activePlaylist = activePlaylistId
    ? props.playlists.find((p) => p.id === activePlaylistId) ?? null
    : null;

  const activePlaylistItems = activePlaylist
    ? activePlaylist.itemIds
        .map((id) => visibleItems.find((i) => i.id === id))
        .filter((i): i is MediaItem => Boolean(i))
    : [];

  const activeListForBatch =
    navTab === 'local' && activeFolder
      ? selectedFolderItems
      : navTab === 'local' && subTab === 'all'
        ? allSortedItems
        : navTab === 'local' && subTab === 'favorites'
          ? favoriteSortedItems
          : navTab === 'playlists' && activePlaylist
            ? activePlaylistItems
            : navTab === 'vault' && props.vaultUnlocked
              ? vaultItems
              : [];

  const handleBatchFavorite = () => {
    selectedIds.forEach((id) => props.onToggleFavorite(id));
    exitSelectMode();
  };

  const handleBatchPrivate = () => {
    if (!props.settings.vaultPin) {
      props.onRequestSetupPin();
      return;
    }
    selectedIds.forEach((id) => props.onTogglePrivate(id));
    exitSelectMode();
  };

  const handleBatchDelete = () => {
    selectedIds.forEach((id) => props.onDeleteItem(id));
    exitSelectMode();
  };

  const renderFilterBar = () => (
    <div className="mb-3 flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
      {FILTER_OPTIONS.map((opt) => {
        const active = filterMode === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => setFilterMode(opt.id)}
            className={`mx-press px-3 py-1 rounded-full text-[12px] font-medium whitespace-nowrap border transition-colors cursor-pointer ${
              active
                ? 'bg-[#2196F3] border-[#2196F3] text-white'
                : 'bg-white dark:bg-[#121721] border-slate-200 dark:border-white/10 text-slate-600 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );

  const renderVideoCard = (
    item: MediaItem,
    queueContext: MediaItem[],
    index: number,
    inPlaylistId?: string
  ) => {
    const prog = getHistoryFor(item);
    const pct =
      prog && prog.duration > 0 ? Math.min(100, (prog.currentTime / prog.duration) * 100) : 0;
    const isCurrent = props.nowPlaying?.id === item.id;
    const isSelected = selectedIds.has(item.id);
    const ext = item.title.includes('.')
      ? item.title.split('.').pop()?.toUpperCase()
      : item.isHls
        ? 'HLS'
        : 'VIDEO';
    const menuOpen = menuItemId === item.id;
    const delayMs = Math.min(index * 28, 220);

    const onRowClick = () => {
      if (selectMode) toggleSelectItem(item.id);
      else props.onPlayItem(item, queueContext);
    };

    if (viewMode === 'grid') {
      return (
        <div
          key={item.id}
          style={{ animationDelay: `${delayMs}ms` }}
          className={`mx-stagger-in mx-card-hover relative bg-white dark:bg-[#121721] rounded-lg overflow-hidden border transition-colors ${
            isSelected
              ? 'border-[#2196F3] ring-1 ring-[#2196F3]/40'
              : isCurrent
                ? 'border-[#2196F3]'
                : 'border-slate-200 dark:border-white/8 hover:border-slate-300 dark:hover:border-white/20'
          }`}
        >
          <button
            type="button"
            onClick={onRowClick}
            className="w-full text-left cursor-pointer block"
          >
            <div className="relative aspect-[16/9] bg-slate-200 dark:bg-[#1A2130] flex items-center justify-center overflow-hidden">
              {item.thumbnail ? (
                <img src={item.thumbnail} alt="" className="w-full h-full object-cover" />
              ) : (
                <Film className="w-7 h-7 text-slate-400 dark:text-[#8E9BAE]/60" aria-hidden="true" />
              )}
              {selectMode && (
                <span
                  className={`absolute top-2 left-2 w-5 h-5 rounded-sm border flex items-center justify-center transition-colors ${
                    isSelected
                      ? 'bg-[#2196F3] border-[#2196F3] text-white'
                      : 'bg-black/50 border-white/70 text-transparent'
                  }`}
                >
                  <Check className="w-3.5 h-3.5" />
                </span>
              )}
              {item.duration && (
                <span className="absolute bottom-2 right-2 px-1.5 py-0.5 bg-black/80 text-[11px] font-mono tabular-nums text-white rounded-xs">
                  {formatTime(item.duration)}
                </span>
              )}
              {pct > 0 && (
                <div className="absolute bottom-0 inset-x-0 h-[3px] bg-black/25 dark:bg-white/15">
                  <div className="h-full bg-[#2196F3]" style={{ width: `${pct}%` }} />
                </div>
              )}
            </div>
            <div className="p-3 pr-9">
              <div className="flex items-center gap-1">
                <p
                  className={`text-[13px] font-medium truncate ${
                    isCurrent ? 'text-[#2196F3]' : 'text-slate-900 dark:text-[#F4F6FA]'
                  }`}
                >
                  {item.title}
                </p>
                {item.favorite && (
                  <Star className="w-3 h-3 text-amber-500 fill-amber-500 shrink-0" aria-hidden="true" />
                )}
              </div>
              <p className="text-[11px] text-slate-500 dark:text-[#8E9BAE] mt-0.5 tabular-nums truncate">
                {item.width && item.height ? `${item.height}p · ` : ''}
                {ext}
                {item.fileSizeBytes ? ` · ${formatBytes(item.fileSizeBytes)}` : ''}
              </p>
            </div>
          </button>

          {!selectMode && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (menuOpen) {
                  setMenuItemId(null);
                  setMenuPlaylistId(undefined);
                } else {
                  setMenuItemId(item.id);
                  setMenuPlaylistId(inPlaylistId);
                }
              }}
              aria-label={`Options for ${item.title}`}
              className="absolute bottom-2.5 right-1.5 w-7 h-7 flex items-center justify-center text-slate-500 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white rounded-sm cursor-pointer"
            >
              <MoreVertical className="w-4 h-4" />
            </button>
          )}
        </div>
      );
    }

    return (
      <div
        key={item.id}
        style={{ animationDelay: `${delayMs}ms` }}
        className={`mx-stagger-in mx-card-hover relative flex items-center gap-3 px-2.5 sm:px-3 py-2.5 rounded-lg border transition-colors ${
          isSelected
            ? 'bg-[#2196F3]/10 border-[#2196F3]/60'
            : isCurrent
              ? 'bg-[#2196F3]/10 border-[#2196F3]/40'
              : 'border-transparent hover:bg-slate-200/60 dark:hover:bg-white/[0.04]'
        }`}
      >
        {selectMode && (
          <button
            type="button"
            onClick={() => toggleSelectItem(item.id)}
            aria-label={`Select ${item.title}`}
            className={`w-5 h-5 rounded-sm border flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
              isSelected
                ? 'bg-[#2196F3] border-[#2196F3] text-white'
                : 'border-slate-400 dark:border-white/30 text-transparent'
            }`}
          >
            <Check className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={onRowClick}
          className="flex-1 flex items-center gap-3.5 text-left min-w-0 cursor-pointer"
        >
          <div className="relative w-[112px] sm:w-[136px] aspect-[16/9] bg-slate-200 dark:bg-[#1A2130] rounded-md overflow-hidden shrink-0 flex items-center justify-center">
            {item.thumbnail ? (
              <img src={item.thumbnail} alt="" className="w-full h-full object-cover" />
            ) : (
              <Film className="w-5 h-5 text-slate-400 dark:text-[#8E9BAE]/60" aria-hidden="true" />
            )}
            {item.duration && (
              <span className="absolute bottom-1 right-1 px-1.5 py-[1px] bg-black/82 text-[10px] font-mono tabular-nums text-white rounded-xs">
                {formatTime(item.duration)}
              </span>
            )}
            {pct > 0 && (
              <div className="absolute bottom-0 inset-x-0 h-[2.5px] bg-black/25 dark:bg-white/15">
                <div className="h-full bg-[#2196F3]" style={{ width: `${pct}%` }} />
              </div>
            )}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <p
                className={`text-[14px] font-medium truncate ${
                  isCurrent ? 'text-[#2196F3]' : 'text-slate-900 dark:text-[#F4F6FA]'
                }`}
              >
                {item.title}
              </p>
              {item.favorite && (
                <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500 shrink-0" aria-hidden="true" />
              )}
            </div>
            <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE] mt-1 tabular-nums flex flex-wrap items-center gap-x-1.5">
              <span>{item.width && item.height ? `${item.width}×${item.height}` : ext}</span>
              <span aria-hidden="true">·</span>
              <span>{formatBytes(item.fileSizeBytes)}</span>
              {item.isHls && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#2196F3]">HLS</span>
                </>
              )}
              {prog && pct > 1 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#2196F3] font-mono">{formatTime(prog.currentTime)}</span>
                </>
              )}
            </p>
          </div>
        </button>

        {!selectMode && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              if (menuOpen) {
                setMenuItemId(null);
                setMenuPlaylistId(undefined);
              } else {
                setMenuItemId(item.id);
                setMenuPlaylistId(inPlaylistId);
              }
            }}
            aria-label={`More options for ${item.title}`}
            className="w-8 h-8 flex items-center justify-center text-slate-500 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/80 dark:hover:bg-white/10 rounded-sm shrink-0 cursor-pointer"
          >
            <MoreVertical className="w-4 h-4" />
          </button>
        )}
      </div>
    );
  };

  const pendingFolders = props.connectedFolders.filter((f) => f.needsPermission);

  const renderPermissionState = (heading: string, sub: string) => (
    <div className="mx-rise-in py-14 px-4 text-center max-w-md mx-auto">
      <div className="w-14 h-14 mx-auto mb-4 rounded-xl bg-[#2196F3]/12 dark:bg-[#2196F3]/15 flex items-center justify-center text-[#2196F3]">
        <ShieldCheck className="w-7 h-7" aria-hidden="true" />
      </div>
      <h2 className="font-display text-[19px] font-semibold text-slate-900 dark:text-[#F4F6FA]">
        {heading}
      </h2>
      <p className="text-[13px] text-slate-600 dark:text-[#8E9BAE] mt-2 leading-relaxed">{sub}</p>

      {props.permissionNotice && (
        <p className="mt-3 text-[12px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-500/10 border border-amber-300 dark:border-amber-500/25 rounded-md px-3 py-2">
          {props.permissionNotice}
        </p>
      )}

      <div className="mt-6 flex flex-col sm:flex-row items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={triggerPermissionScan}
          className="mx-press w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[13px] font-medium rounded-md cursor-pointer"
        >
          <FolderOpen className="w-4 h-4" aria-hidden="true" />
          Allow Video Folder Access
        </button>
        <button
          type="button"
          onClick={triggerFallbackFolder}
          className="mx-press w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-white dark:bg-[#1A2130] hover:bg-slate-50 dark:hover:bg-[#232B3E] text-slate-800 dark:text-white text-[13px] font-medium rounded-md border border-slate-300 dark:border-white/10 cursor-pointer"
        >
          Scan Device Folder
        </button>
      </div>

      <p className="text-[11px] text-slate-500 dark:text-[#8E9BAE]/80 mt-5 leading-relaxed">
        Grant permission once to your Movies, Downloads, or Videos folder — MXHDR Player automatically scans all subfolders and remembers access locally on your device.
      </p>
    </div>
  );

  return (
    <div
      className={`min-h-screen bg-[#F3F5F9] dark:bg-[#0A0D12] text-slate-900 dark:text-[#F4F6FA] flex flex-col ${
        selectMode ? 'pb-36' : props.nowPlaying ? 'pb-32' : 'pb-20'
      } ${props.performanceTier === 'lite' ? 'mx-lite' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={handleDrop}
      onClick={() => {
        if (menuItemId) {
          setMenuItemId(null);
          setMenuPlaylistId(undefined);
        }
      }}
    >
      {/* Hidden Folder Permission Fallback Input */}
      <input
        ref={folderInputRef}
        type="file"
        multiple
        {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) props.onFallbackFolderFiles(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Sticky Header */}
      <header className="safe-pt sticky top-0 z-30 bg-white/95 dark:bg-[#121721]/95 backdrop-blur-sm border-b border-slate-200 dark:border-white/8 transition-colors">
        <div className="max-w-[1200px] mx-auto px-3 sm:px-4 h-14 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            {((navTab === 'local' && activeFolder) || (navTab === 'playlists' && activePlaylist)) && (
              <button
                type="button"
                onClick={() => {
                  setActiveFolder(null);
                  setActivePlaylistId(null);
                  exitSelectMode();
                }}
                aria-label="Go back"
                className="mx-press w-9 h-9 flex items-center justify-center text-slate-700 dark:text-white hover:bg-slate-100 dark:hover:bg-white/10 rounded-md cursor-pointer"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}
            <span className="font-display text-[19px] font-bold tracking-tight text-slate-900 dark:text-white truncate">
              {navTab === 'local' && activeFolder
                ? activeFolder
                : navTab === 'playlists' && activePlaylist
                  ? activePlaylist.name
                  : navTab === 'vault'
                    ? 'Private Vault'
                    : navTab === 'recent'
                      ? 'Recent'
                      : navTab === 'settings'
                        ? 'Settings'
                        : navTab === 'playlists'
                          ? 'Playlists'
                          : 'MXHDR Player'}
            </span>
          </div>

          <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
            {navTab !== 'settings' && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setSearchOpen((o) => !o);
                    if (searchOpen) setSearchQuery('');
                  }}
                  aria-label="Search videos"
                  className={`mx-press w-9 h-9 flex items-center justify-center rounded-md cursor-pointer ${
                    searchOpen
                      ? 'bg-[#2196F3]/12 text-[#2196F3]'
                      : 'text-slate-600 dark:text-[#D0D7E2] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10'
                  }`}
                >
                  {searchOpen ? <X className="w-4 h-4" /> : <Search className="w-4 h-4" />}
                </button>
                {canMultiSelectHere && activeListForBatch.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (selectMode) exitSelectMode();
                      else setSelectMode(true);
                    }}
                    title="Select multiple videos"
                    aria-label="Select multiple videos"
                    className={`mx-press w-9 h-9 flex items-center justify-center rounded-md cursor-pointer ${
                      selectMode
                        ? 'bg-[#2196F3]/12 text-[#2196F3]'
                        : 'text-slate-600 dark:text-[#D0D7E2] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10'
                    }`}
                  >
                    <CheckSquare className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewMode((v) => (v === 'list' ? 'grid' : 'list'))}
                  aria-label={viewMode === 'list' ? 'Switch to grid view' : 'Switch to list view'}
                  className="mx-press w-9 h-9 flex items-center justify-center text-slate-600 dark:text-[#D0D7E2] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 rounded-md cursor-pointer"
                >
                  {viewMode === 'list' ? <Grid className="w-4 h-4" /> : <List className="w-4 h-4" />}
                </button>
              </>
            )}
            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="mx-press w-9 h-9 flex items-center justify-center text-slate-600 dark:text-[#D0D7E2] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 rounded-md cursor-pointer"
            >
              <span key={props.settings.theme} className="mx-icon-spin-in flex items-center justify-center">
                {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </span>
            </button>
            <button
              type="button"
              onClick={props.onOpenStreamModal}
              title="Open Network Stream"
              aria-label="Open network stream"
              className="mx-press w-9 h-9 flex items-center justify-center text-slate-600 dark:text-[#D0D7E2] hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-white/10 rounded-md cursor-pointer"
            >
              <Link2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                if (props.connectedFolders.length === 0) triggerPermissionScan();
                else props.onRescanFolders();
              }}
              title="Rescan device videos"
              aria-label="Rescan device videos"
              className="mx-press w-9 h-9 flex items-center justify-center text-[#2196F3] hover:bg-slate-100 dark:hover:bg-white/10 rounded-md cursor-pointer"
            >
              <RefreshCw className={`w-4 h-4 ${props.isScanning ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Slide-down Search Bar */}
        {searchOpen && (
          <div className="mx-search-drop max-w-[1200px] mx-auto px-4 pb-3">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search videos or folders…"
              autoFocus
              className="w-full px-3.5 py-2 bg-slate-100 dark:bg-[#0A0D12] border border-slate-200 dark:border-white/15 focus:border-[#2196F3] focus:outline-none rounded-md text-[14px] text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-[#8E9BAE]"
            />
          </div>
        )}

        {/* Horizontal Sub-tabs */}
        {navTab === 'local' && !activeFolder && (
          <div className="max-w-[1200px] mx-auto px-3 sm:px-4 flex items-center justify-between gap-3 border-t border-slate-200/80 dark:border-white/5">
            <div className="flex items-center gap-0.5 sm:gap-1 overflow-x-auto no-scrollbar">
              {(
                [
                  { id: 'folders', label: 'Folders' },
                  { id: 'all', label: 'All Videos' },
                  { id: 'favorites', label: 'Favorites' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setSubTab(t.id);
                    exitSelectMode();
                  }}
                  className={`px-3.5 py-2.5 text-[13px] font-medium border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                    subTab === t.id
                      ? 'border-[#2196F3] text-[#2196F3]'
                      : 'border-transparent text-slate-500 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <select
              aria-label="Sort videos"
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as SortMode)}
              className="bg-transparent text-[12px] font-medium text-slate-600 dark:text-[#8E9BAE] focus:outline-none cursor-pointer py-1 shrink-0"
            >
              <option value="date" className="bg-white dark:bg-[#121721] text-slate-900 dark:text-white">
                Sort: Recent
              </option>
              <option value="name" className="bg-white dark:bg-[#121721] text-slate-900 dark:text-white">
                Sort: Name
              </option>
              <option value="size" className="bg-white dark:bg-[#121721] text-slate-900 dark:text-white">
                Sort: Size
              </option>
              <option value="duration" className="bg-white dark:bg-[#121721] text-slate-900 dark:text-white">
                Sort: Duration
              </option>
            </select>
          </div>
        )}

        {/* Shimmer Scanning Bar */}
        {props.isScanning && (
          <div className="mx-scan-bar h-[2px] w-full bg-[#2196F3]/20" aria-label="Scanning folders" />
        )}
      </header>

      {/* Drag Overlay */}
      {dragOver && (
        <div className="pointer-events-none fixed inset-0 z-50 bg-[#2196F3]/20 border-4 border-dashed border-[#2196F3] flex flex-col items-center justify-center gap-2">
          <FolderOpen className="w-10 h-10 text-white" aria-hidden="true" />
          <p className="font-display text-[22px] font-bold text-white">Drop video folder to scan</p>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 max-w-[1200px] w-full mx-auto px-3 sm:px-4 py-4">
        {/* One-tap Reconnect Banner */}
        {navTab === 'local' && pendingFolders.length > 0 && (
          <div className="mx-rise-in mb-4 px-4 py-3 bg-white dark:bg-[#121721] border border-[#2196F3]/40 rounded-lg flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-slate-900 dark:text-white">
                Allow access to auto-scan {pendingFolders.map((f) => f.name).join(', ')}
              </p>
              <p className="text-[11px] text-slate-500 dark:text-[#8E9BAE]">
                Browsers pause folder access between sessions for privacy.
              </p>
            </div>
            <button
              type="button"
              onClick={() => props.onReconnectFolder(pendingFolders[0].id)}
              className="mx-press px-3.5 py-1.5 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[12px] font-medium rounded-md cursor-pointer shrink-0"
            >
              Allow Access
            </button>
          </div>
        )}

        {/* Continue Watching Rail */}
        {navTab === 'local' &&
          !activeFolder &&
          subTab === 'folders' &&
          !searchQuery.trim() &&
          continueWatchingItems.length > 0 && (
            <section className="mx-fade-in mb-5">
              <div className="flex items-center justify-between mb-2.5 px-1">
                <h2 className="text-[12px] font-semibold tracking-wider uppercase text-slate-500 dark:text-[#8E9BAE]">
                  Continue Watching
                </h2>
                <button
                  type="button"
                  onClick={() => setNavTab('recent')}
                  className="text-[12px] font-medium text-[#2196F3] hover:underline cursor-pointer"
                >
                  See all
                </button>
              </div>
              <div className="flex gap-3 overflow-x-auto no-scrollbar pb-1">
                {continueWatchingItems.map(({ item, entry, pct }, i) => {
                  const remSec = Math.max(0, Math.floor(entry.duration - entry.currentTime));
                  return (
                    <button
                      key={item.id}
                      type="button"
                      style={{ animationDelay: `${i * 35}ms` }}
                      onClick={() => props.onPlayItem(item)}
                      className="mx-stagger-in mx-folder-press group w-[204px] sm:w-[228px] shrink-0 text-left bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 rounded-lg overflow-hidden cursor-pointer"
                    >
                      <div className="relative aspect-[16/9] bg-slate-200 dark:bg-[#1A2130] flex items-center justify-center overflow-hidden">
                        {item.thumbnail ? (
                          <img
                            src={item.thumbnail}
                            alt=""
                            className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                          />
                        ) : (
                          <Film className="w-6 h-6 text-slate-400 dark:text-[#8E9BAE]/60" aria-hidden="true" />
                        )}
                        <div className="absolute inset-0 bg-black/20 flex items-center justify-center">
                          <span className="w-9 h-9 rounded-full bg-black/55 border border-white/25 text-white flex items-center justify-center">
                            <Play className="w-4 h-4 fill-current ml-0.5" aria-hidden="true" />
                          </span>
                        </div>
                        <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 bg-black/80 text-[10px] font-mono tabular-nums text-white rounded-xs">
                          {remSec >= 60 ? `${Math.ceil(remSec / 60)}m left` : `${remSec}s left`}
                        </span>
                        <div className="absolute bottom-0 inset-x-0 h-[3px] bg-black/25 dark:bg-white/20">
                          <div className="h-full bg-[#2196F3]" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                      <div className="px-2.5 py-2">
                        <p className="text-[12.5px] font-medium text-slate-900 dark:text-white truncate">
                          {item.title}
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-[#8E9BAE] truncate mt-0.5">
                          {item.folder} · {formatTime(entry.currentTime)}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

        {/* Folders Tab */}
        {navTab === 'local' &&
          !activeFolder &&
          subTab === 'folders' &&
          (folders.length === 0 ? (
            renderPermissionState(
              props.isScanning ? 'Scanning your videos…' : 'Grant folder access to load all videos',
              'Instead of adding videos one by one, allow MXHDR Player to read your Movies, Downloads, or Videos folder once — it automatically fetches every video inside.'
            )
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between px-1">
                <p className="text-[12px] font-medium text-slate-500 dark:text-[#8E9BAE] tabular-nums">
                  {folders.length} {folders.length === 1 ? 'folder' : 'folders'} · {visibleItems.length} {visibleItems.length === 1 ? 'video' : 'videos'}
                </p>
              </div>
              <div
                className={
                  viewMode === 'grid'
                    ? 'grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3'
                    : 'space-y-1.5'
                }
              >
                {folders.map((folder, index) => {
                  const hasNew = folder.items.some((it) => !getHistoryFor(it));
                  return (
                    <div
                      key={folder.name}
                      style={{ animationDelay: `${Math.min(index * 28, 220)}ms` }}
                      className={`mx-stagger-in mx-folder-press relative transition-colors ${
                        viewMode === 'grid'
                          ? 'p-3.5 bg-white dark:bg-[#121721] hover:bg-slate-50 dark:hover:bg-[#1A2130] border border-slate-200 dark:border-white/8 rounded-xl flex flex-col items-start gap-3'
                          : 'px-2.5 py-2.5 bg-white dark:bg-[#121721] hover:bg-slate-50 dark:hover:bg-[#1A2130] border border-slate-200/80 dark:border-white/6 rounded-xl flex items-center gap-3'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setActiveFolder(folder.name);
                          setFilterMode('all');
                          exitSelectMode();
                        }}
                        className={`flex-1 min-w-0 text-left cursor-pointer ${
                          viewMode === 'grid' ? 'w-full flex flex-col items-start gap-2.5' : 'flex items-center gap-3.5'
                        }`}
                      >
                        <div className="relative w-12 h-11 rounded-lg bg-[#2196F3]/12 dark:bg-[#2196F3]/15 flex items-center justify-center text-[#2196F3] shrink-0">
                          <span
                            className="absolute -top-1 left-2 right-2 h-1.5 rounded-t-sm bg-[#2196F3]/25 dark:bg-[#2196F3]/30"
                            aria-hidden="true"
                          />
                          <Folder className="w-7 h-7 fill-[#2196F3]/30 dark:fill-[#2196F3]/35" aria-hidden="true" />
                        </div>
                        <div className="min-w-0 flex-1 w-full">
                          <div className="flex items-center gap-2">
                            <p className="text-[15px] font-semibold text-slate-900 dark:text-white truncate">
                              {folder.name}
                            </p>
                            {hasNew && (
                              <span className="text-[10px] font-bold tracking-wider text-[#2196F3] shrink-0">
                                NEW
                              </span>
                            )}
                          </div>
                          <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE] mt-0.5 tabular-nums">
                            {folder.count} {folder.count === 1 ? 'video' : 'videos'} · {formatBytes(folder.totalBytes)}
                          </p>
                        </div>
                      </button>

                      {viewMode === 'list' && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => props.onPlayItem(folder.items[0], folder.items)}
                            aria-label={`Play ${folder.name}`}
                            title="Play folder"
                            className="mx-press w-8 h-8 rounded-full bg-[#2196F3]/12 hover:bg-[#2196F3] text-[#2196F3] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                          >
                            <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                          </button>
                          <ChevronRight
                            className="w-4 h-4 text-slate-400 dark:text-[#8E9BAE]/60"
                            aria-hidden="true"
                          />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}

        {/* Inside Active Folder */}
        {navTab === 'local' && activeFolder && (
          <div>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={selectedFolderItems.length === 0}
                  onClick={() => props.onPlayItem(selectedFolderItems[0], selectedFolderItems)}
                  className="mx-press inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-[#2196F3] hover:bg-[#1976D2] disabled:opacity-45 text-white text-[12.5px] font-medium rounded-md cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  Play All
                </button>
                <button
                  type="button"
                  disabled={selectedFolderItems.length === 0}
                  onClick={() => playShuffle(selectedFolderItems)}
                  className="mx-press inline-flex items-center gap-1.5 px-3 py-1.5 bg-white dark:bg-[#121721] hover:bg-slate-50 dark:hover:bg-[#1A2130] disabled:opacity-45 text-slate-700 dark:text-white text-[12.5px] font-medium rounded-md border border-slate-200 dark:border-white/10 cursor-pointer"
                >
                  <Shuffle className="w-3.5 h-3.5" />
                  Shuffle
                </button>
              </div>
              <span className="text-[12px] text-slate-500 dark:text-[#8E9BAE] tabular-nums">
                {selectedFolderItems.length} {selectedFolderItems.length === 1 ? 'item' : 'items'}
              </span>
            </div>

            {renderFilterBar()}

            {selectedFolderItems.length === 0 ? (
              <div className="py-12 text-center text-slate-500 dark:text-[#8E9BAE] text-[14px]">
                No videos match this filter.
              </div>
            ) : (
              <div
                className={
                  viewMode === 'grid'
                    ? 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3'
                    : 'space-y-1'
                }
              >
                {selectedFolderItems.map((item, i) => renderVideoCard(item, selectedFolderItems, i))}
              </div>
            )}
          </div>
        )}

        {/* All Videos Tab */}
        {navTab === 'local' &&
          !activeFolder &&
          subTab === 'all' &&
          (visibleItems.length === 0 ? (
            renderPermissionState(
              props.isScanning ? 'Scanning your videos…' : 'No videos scanned yet',
              'Grant read permission to your video folder so MXHDR Player can list and play everything automatically.'
            )
          ) : (
            <div>
              {renderFilterBar()}
              {allSortedItems.length === 0 ? (
                <div className="py-12 text-center text-slate-500 dark:text-[#8E9BAE] text-[14px]">
                  No videos match the active filter.
                </div>
              ) : (
                <div
                  className={
                    viewMode === 'grid'
                      ? 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3'
                      : 'space-y-1'
                  }
                >
                  {allSortedItems.map((item, i) => renderVideoCard(item, allSortedItems, i))}
                </div>
              )}
            </div>
          ))}

        {/* Favorites Tab */}
        {navTab === 'local' &&
          !activeFolder &&
          subTab === 'favorites' &&
          (favoriteSortedItems.length === 0 ? (
            <div className="py-16 text-center text-slate-500 dark:text-[#8E9BAE] text-[14px]">
              <Heart className="w-8 h-8 mx-auto mb-3 opacity-50" aria-hidden="true" />
              No favorite videos yet. Tap the menu icon on any video to mark it as a favorite.
            </div>
          ) : (
            <div
              className={
                viewMode === 'grid'
                  ? 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3'
                  : 'space-y-1'
              }
            >
              {favoriteSortedItems.map((item, i) =>
                renderVideoCard(item, favoriteSortedItems, i)
              )}
            </div>
          ))}

        {/* Playlists Tab */}
        {navTab === 'playlists' && !activePlaylist && (
          <div className="space-y-5">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const clean = newPlaylistName.trim();
                if (!clean) return;
                props.onCreatePlaylist(clean);
                setNewPlaylistName('');
              }}
              className="flex gap-2 max-w-md"
            >
              <input
                type="text"
                value={newPlaylistName}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                placeholder="New playlist name…"
                className="flex-1 px-3.5 py-2 bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/12 focus:border-[#2196F3] focus:outline-none rounded-md text-[14px] text-slate-900 dark:text-white"
              />
              <button
                type="submit"
                className="mx-press px-4 py-2 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[13px] font-medium rounded-md cursor-pointer"
              >
                Create
              </button>
            </form>

            {props.playlists.length === 0 ? (
              <div className="py-12 text-center text-slate-500 dark:text-[#8E9BAE] text-[14px]">
                No playlists yet. Create one above and add movies from your library.
              </div>
            ) : (
              <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {props.playlists.map((pl, index) => (
                  <div
                    key={pl.id}
                    style={{ animationDelay: `${Math.min(index * 30, 180)}ms` }}
                    className="mx-stagger-in mx-card-hover p-4 bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 hover:border-slate-300 dark:hover:border-white/20 rounded-lg flex items-center justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActivePlaylistId(pl.id);
                        exitSelectMode();
                      }}
                      className="flex-1 flex items-center gap-3 text-left min-w-0 cursor-pointer"
                    >
                      <div className="w-10 h-10 rounded-md bg-[#2196F3]/12 dark:bg-[#2196F3]/15 text-[#2196F3] flex items-center justify-center shrink-0">
                        <ListVideo className="w-5 h-5" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[14px] font-medium text-slate-900 dark:text-white truncate">
                          {pl.name}
                        </p>
                        <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE] tabular-nums">
                          {pl.itemIds.length} items
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onDeletePlaylist(pl.id)}
                      aria-label={`Delete playlist ${pl.name}`}
                      className="p-2 text-slate-400 dark:text-[#8E9BAE] hover:text-red-500 dark:hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {navTab === 'playlists' &&
          activePlaylist &&
          (activePlaylistItems.length === 0 ? (
            <div className="py-14 text-center text-slate-500 dark:text-[#8E9BAE] text-[14px]">
              This playlist is empty. Open any video’s menu and choose “Add to Playlist”.
            </div>
          ) : (
            <div
              className={
                viewMode === 'grid'
                  ? 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3'
                  : 'space-y-1'
              }
            >
              {activePlaylistItems.map((item, i) =>
                renderVideoCard(item, activePlaylistItems, i, activePlaylist.id)
              )}
            </div>
          ))}

        {/* Recent History Tab */}
        {navTab === 'recent' && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <p className="text-[13px] text-slate-500 dark:text-[#8E9BAE]">
                {props.history.length} recent sessions
              </p>
              {props.history.length > 0 && (
                <button
                  type="button"
                  onClick={props.onClearHistory}
                  className="text-[12px] font-medium text-[#2196F3] hover:underline cursor-pointer"
                >
                  Clear history
                </button>
              )}
            </div>

            {props.history.length === 0 ? (
              <div className="py-14 text-center text-slate-500 dark:text-[#8E9BAE] text-[14px]">
                <Clock className="w-8 h-8 mx-auto mb-3 opacity-50" aria-hidden="true" />
                Videos you watch appear here automatically so you can resume anytime.
              </div>
            ) : (
              <div className="bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 rounded-lg divide-y divide-slate-200 dark:divide-white/8 overflow-hidden">
                {props.history.map((h, index) => {
                  const pct = h.duration > 0 ? Math.min(100, (h.currentTime / h.duration) * 100) : 0;
                  const matchingItem = visibleItems.find(
                    (i) => `${i.kind}:${i.title}:${i.fileSizeBytes ?? 0}` === h.key
                  );
                  return (
                    <div
                      key={h.key}
                      style={{ animationDelay: `${Math.min(index * 25, 180)}ms` }}
                      className="mx-stagger-in py-3 px-4 flex items-center justify-between gap-4"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] font-medium text-slate-900 dark:text-white truncate">
                          {h.title}
                        </p>
                        <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE] font-mono tabular-nums mt-0.5">
                          {formatTime(h.currentTime)} / {formatTime(h.duration)} · {h.folder}
                        </p>
                        <div className="mt-1.5 h-[2.5px] max-w-xs bg-slate-200 dark:bg-white/10 rounded-full overflow-hidden">
                          <div className="h-full bg-[#2196F3]" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                      {matchingItem ? (
                        <button
                          type="button"
                          onClick={() => props.onPlayItem(matchingItem)}
                          className="mx-press px-3 py-1.5 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[12px] font-medium rounded-md cursor-pointer shrink-0"
                        >
                          Resume
                        </button>
                      ) : (
                        <span className="text-[11px] text-slate-400 dark:text-[#8E9BAE] shrink-0">
                          Re-scan folder
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Private Vault Tab */}
        {navTab === 'vault' &&
          (!props.settings.vaultPin ? (
            <div className="mx-rise-in py-16 text-center max-w-sm mx-auto">
              <div className="w-14 h-14 mx-auto mb-4 rounded-xl bg-white dark:bg-[#1A2130] border border-slate-200 dark:border-white/8 flex items-center justify-center text-[#2196F3]">
                <Lock className="w-7 h-7" aria-hidden="true" />
              </div>
              <h2 className="font-display text-[19px] font-semibold text-slate-900 dark:text-white">
                Private Folder Vault
              </h2>
              <p className="text-[13px] text-slate-500 dark:text-[#8E9BAE] mt-2 leading-relaxed">
                Lock personal videos behind a 4-digit PIN so they stay hidden from the main library view.
              </p>
              <button
                type="button"
                onClick={props.onRequestSetupPin}
                className="mx-press mt-5 px-5 py-2.5 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[13px] font-medium rounded-md cursor-pointer"
              >
                Set 4-Digit PIN
              </button>
            </div>
          ) : !props.vaultUnlocked ? (
            <div className="mx-rise-in py-16 text-center max-w-sm mx-auto">
              <div className="w-14 h-14 mx-auto mb-4 rounded-xl bg-white dark:bg-[#1A2130] border border-slate-200 dark:border-white/8 flex items-center justify-center text-[#2196F3]">
                <Lock className="w-7 h-7" aria-hidden="true" />
              </div>
              <h2 className="font-display text-[19px] font-semibold text-slate-900 dark:text-white">
                Vault is Locked
              </h2>
              <p className="text-[13px] text-slate-500 dark:text-[#8E9BAE] mt-2 tabular-nums">
                {vaultItems.length} hidden {vaultItems.length === 1 ? 'video' : 'videos'} protected by your PIN.
              </p>
              <button
                type="button"
                onClick={props.onRequestUnlockVault}
                className="mx-press mt-5 inline-flex items-center gap-2 px-5 py-2.5 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[13px] font-medium rounded-md cursor-pointer"
              >
                <Unlock className="w-4 h-4" aria-hidden="true" />
                Enter PIN to Unlock
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-center justify-between pb-3 border-b border-slate-200 dark:border-white/10">
                <p className="text-[13px] text-slate-500 dark:text-[#8E9BAE] tabular-nums">
                  {vaultItems.length} private videos
                </p>
                <button
                  type="button"
                  onClick={props.onLockVault}
                  className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#2196F3] hover:underline cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                  Lock Vault
                </button>
              </div>
              {vaultItems.length === 0 ? (
                <p className="py-12 text-center text-slate-500 dark:text-[#8E9BAE] text-[14px]">
                  Vault is empty. Open any video’s menu and choose “Move to Private Vault”.
                </p>
              ) : (
                <div
                  className={
                    viewMode === 'grid'
                      ? 'grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3'
                      : 'space-y-1'
                  }
                >
                  {vaultItems.map((item, i) => renderVideoCard(item, vaultItems, i))}
                </div>
              )}
            </div>
          ))}

        {/* Settings Tab */}
        {navTab === 'settings' && (
          <div className="mx-rise-in max-w-2xl space-y-5">
            {/* Library Overview Stats */}
            <section className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {[
                { label: 'Videos', value: String(props.items.length) },
                { label: 'Folders', value: String(folders.length) },
                { label: 'History', value: String(props.history.length) },
                { label: 'Indexed', value: formatBytes(totalIndexedBytes) },
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 rounded-lg px-3.5 py-3"
                >
                  <p className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-[#8E9BAE]">
                    {stat.label}
                  </p>
                  <p className="font-display text-[19px] font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                    {stat.value}
                  </p>
                </div>
              ))}
            </section>

            {/* Appearance Toggle */}
            <section className="bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 rounded-lg p-4 flex items-center justify-between gap-4">
              <div>
                <p className="text-[14px] font-medium text-slate-900 dark:text-white">Appearance</p>
                <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                  Switch between dark cinema and bright light mode
                </p>
              </div>
              <div className="inline-flex p-0.5 bg-slate-100 dark:bg-[#0A0D12] border border-slate-200 dark:border-white/10 rounded-md shrink-0">
                <button
                  type="button"
                  onClick={() => props.onUpdateSettings({ theme: 'light' })}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm text-[12px] font-medium transition-colors cursor-pointer ${
                    !isDark
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-500 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Sun className="w-3.5 h-3.5" />
                  Light
                </button>
                <button
                  type="button"
                  onClick={() => props.onUpdateSettings({ theme: 'dark' })}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-sm text-[12px] font-medium transition-colors cursor-pointer ${
                    isDark
                      ? 'bg-[#2196F3] text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Moon className="w-3.5 h-3.5" />
                  Dark
                </button>
              </div>
            </section>

            {/* Connected Folders */}
            <section className="bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 rounded-lg divide-y divide-slate-200 dark:divide-white/8">
              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Connected Video Folders
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                    Auto-scanned locally whenever you open MXHDR Player
                  </p>
                </div>
                <button
                  type="button"
                  onClick={triggerPermissionScan}
                  className="mx-press px-3 py-1.5 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[12px] font-medium rounded-md cursor-pointer shrink-0"
                >
                  Allow Folder
                </button>
              </div>
              {props.connectedFolders.length === 0 ? (
                <div className="px-4 py-3 text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                  No persistent folders granted yet.
                </div>
              ) : (
                props.connectedFolders.map((cf) => (
                  <div key={cf.id} className="px-4 py-3 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Folder className="w-4 h-4 text-[#2196F3] shrink-0" aria-hidden="true" />
                      <span className="text-[13px] text-slate-900 dark:text-white truncate">
                        {cf.name}
                      </span>
                      {cf.needsPermission && (
                        <button
                          type="button"
                          onClick={() => props.onReconnectFolder(cf.id)}
                          className="text-[11px] font-medium text-[#2196F3] hover:underline cursor-pointer shrink-0"
                        >
                          Allow
                        </button>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => props.onDisconnectFolder(cf.id)}
                      className="text-[12px] text-slate-500 dark:text-[#8E9BAE] hover:text-red-500 dark:hover:text-red-400 cursor-pointer"
                    >
                      Disconnect
                    </button>
                  </div>
                ))
              )}
            </section>

            {/* Playback Settings */}
            <section className="bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 rounded-lg divide-y divide-slate-200 dark:divide-white/8">
              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Default Playback Speed
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                    Applied when opening a new video
                  </p>
                </div>
                <select
                  value={props.settings.defaultSpeed}
                  onChange={(e) => props.onUpdateSettings({ defaultSpeed: Number(e.target.value) })}
                  className="bg-slate-100 dark:bg-[#0A0D12] border border-slate-200 dark:border-white/15 rounded-md px-3 py-1.5 text-[13px] text-slate-900 dark:text-white cursor-pointer"
                >
                  {[0.5, 0.75, 1, 1.25, 1.5, 2].map((s) => (
                    <option key={s} value={s}>
                      {s}x
                    </option>
                  ))}
                </select>
              </div>

              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Default Smooth FPS (Frame Gen)
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                    Real-time temporal frame blending on local videos
                  </p>
                </div>
                <select
                  value={props.settings.defaultFrameSmooth}
                  onChange={(e) =>
                    props.onUpdateSettings({ defaultFrameSmooth: e.target.value as FrameSmoothMode })
                  }
                  className="bg-slate-100 dark:bg-[#0A0D12] border border-slate-200 dark:border-white/15 rounded-md px-3 py-1.5 text-[13px] text-slate-900 dark:text-white cursor-pointer"
                >
                  <option value="off">Off (Native)</option>
                  <option value="smooth30to60">30 → 60 FPS Smooth</option>
                  <option value="smooth60">60 FPS Smooth</option>
                  <option value="ultra120">120 FPS Ultra</option>
                  <option value="dejudder">De-Judder Sharp</option>
                </select>
              </div>

              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Performance &amp; Device Mode
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                    Auto detected: {detectDeviceProfile().summaryLabel}
                  </p>
                </div>
                <select
                  value={props.settings.performanceMode}
                  onChange={(e) =>
                    props.onUpdateSettings({ performanceMode: e.target.value as PerformanceMode })
                  }
                  className="bg-slate-100 dark:bg-[#0A0D12] border border-slate-200 dark:border-white/15 rounded-md px-3 py-1.5 text-[13px] text-slate-900 dark:text-white cursor-pointer"
                >
                  <option value="auto">Auto (Recommended)</option>
                  <option value="lite">Lite (Low-end devices)</option>
                  <option value="balanced">Balanced</option>
                  <option value="ultra">Ultra Quality</option>
                </select>
              </div>

              <label className="p-4 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Auto-play next video in folder
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                    Continuous binge playback across your queue
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={props.settings.autoPlayNext}
                  onChange={(e) => props.onUpdateSettings({ autoPlayNext: e.target.checked })}
                  className="w-4 h-4 accent-[#2196F3] cursor-pointer"
                />
              </label>

              <label className="p-4 flex items-center justify-between gap-4 cursor-pointer">
                <div>
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Auto-resume from saved timestamp
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                    Prompt or restore your exact stop position
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={props.settings.autoResume}
                  onChange={(e) => props.onUpdateSettings({ autoResume: e.target.checked })}
                  className="w-4 h-4 accent-[#2196F3] cursor-pointer"
                />
              </label>
            </section>

            {/* Vault / History / Reset */}
            <section className="bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 rounded-lg divide-y divide-slate-200 dark:divide-white/8">
              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Private Vault PIN
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                    {props.settings.vaultPin ? '4-digit PIN is active' : 'Not configured'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={props.onRequestSetupPin}
                  className="mx-press px-3.5 py-1.5 bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 text-slate-900 dark:text-white text-[12px] font-medium rounded-md cursor-pointer"
                >
                  {props.settings.vaultPin ? 'Change PIN' : 'Set PIN'}
                </button>
              </div>
              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Clear watch history
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                    Removes all saved resume timestamps
                  </p>
                </div>
                <button
                  type="button"
                  onClick={props.onClearHistory}
                  className="mx-press px-3.5 py-1.5 bg-slate-100 dark:bg-white/10 hover:bg-slate-200 dark:hover:bg-white/15 text-slate-900 dark:text-white text-[12px] font-medium rounded-md cursor-pointer"
                >
                  Clear
                </button>
              </div>
              <div className="p-4 flex items-center justify-between gap-4">
                <div>
                  <p className="text-[14px] font-medium text-red-600 dark:text-red-400">
                    Clear entire library
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                    Unloads imported files from this session (does not delete files on disk)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={props.onClearLibrary}
                  className="mx-press px-3.5 py-1.5 bg-red-50 dark:bg-red-500/15 hover:bg-red-100 dark:hover:bg-red-500/25 text-red-600 dark:text-red-300 text-[12px] font-medium rounded-md cursor-pointer"
                >
                  Reset
                </button>
              </div>
            </section>

            {/* Codec Compatibility */}
            <section className="bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 rounded-lg p-4 space-y-3">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Device Codec Compatibility
                  </p>
                  <span className="text-[11px] font-mono text-[#2196F3]">
                    {isNativeAndroidApp() ? `${getNativeCapabilities().engineName} (APK)` : 'Web Engine (APK Ready)'}
                  </span>
                </div>
                <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE] mt-0.5">
                  Live hardware &amp; browser decoder checks. MXHDR Player supports MP4, WebM, HLS (.m3u8), TS/M2TS, FLV, and automatic container fallback for MKV/MOV/M4V/3GP.
                </p>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-white/8 border-t border-slate-200 dark:border-white/8 text-[12px]">
                {probeVideoCodecs().map((c) => (
                  <div key={c.label} className="py-2.5 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-slate-900 dark:text-white font-medium">{c.label}</p>
                      <p className="text-[11px] leading-snug text-slate-500 dark:text-[#8E9BAE] mt-0.5">
                        {c.category} · {c.detail}
                      </p>
                    </div>
                    <span
                      className={`font-mono text-[11px] font-medium shrink-0 pt-0.5 ${
                        c.level === 'Full'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : c.level === 'Partial'
                            ? 'text-amber-600 dark:text-amber-300'
                            : 'text-amber-700/80 dark:text-amber-300/80'
                      }`}
                    >
                      {c.level === 'No' ? 'Browser limit' : c.level}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            {/* Standalone HTML & APK Export */}
            {!isNativeAndroidApp() && (
              <section className="bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/8 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] font-medium text-slate-900 dark:text-white">
                    Standalone APK HTML Bundle
                  </p>
                  <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE] mt-0.5 leading-snug">
                    Full single-file MXHDR Player bundle (~1.6 MB) with all scripts and styles embedded inline for HTML-to-APK tools. For Dolby AC-3 / DTS playback, build the full Capacitor + LibVLC APK (~50–90 MB).
                  </p>
                </div>
                <a
                  href="/mxhdr-player.html"
                  download="mxhdr-player.html"
                  className="mx-press inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#2196F3] hover:bg-[#1976D2] text-white text-[12px] font-semibold rounded-md shrink-0 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  Download HTML
                </a>
              </section>
            )}
          </div>
        )}
      </main>

      {/* Batch Multi-Select Action Bar */}
      {selectMode && (
        <div className="mx-mini-in fixed bottom-[58px] inset-x-0 z-25 bg-white dark:bg-[#1A2130] border-t border-slate-200 dark:border-white/10 px-4 py-2.5 shadow-lg">
          <div className="max-w-[1200px] mx-auto flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <span className="text-[13px] font-semibold text-slate-900 dark:text-white tabular-nums">
                {selectedIds.size} selected
              </span>
              <button
                type="button"
                onClick={() => {
                  if (selectedIds.size === activeListForBatch.length) setSelectedIds(new Set());
                  else setSelectedIds(new Set(activeListForBatch.map((i) => i.id)));
                }}
                className="text-[12px] font-medium text-[#2196F3] hover:underline cursor-pointer"
              >
                {selectedIds.size === activeListForBatch.length && activeListForBatch.length > 0
                  ? 'Clear'
                  : 'Select All'}
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={handleBatchFavorite}
                className="mx-press px-2.5 py-1.5 bg-slate-100 dark:bg-white/10 disabled:opacity-40 text-slate-800 dark:text-white text-[12px] font-medium rounded-md cursor-pointer"
              >
                Favorite
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={handleBatchPrivate}
                className="mx-press px-2.5 py-1.5 bg-slate-100 dark:bg-white/10 disabled:opacity-40 text-slate-800 dark:text-white text-[12px] font-medium rounded-md cursor-pointer"
              >
                Vault
              </button>
              <button
                type="button"
                disabled={selectedIds.size === 0}
                onClick={handleBatchDelete}
                className="mx-press px-2.5 py-1.5 bg-red-50 dark:bg-red-500/15 disabled:opacity-40 text-red-600 dark:text-red-300 text-[12px] font-medium rounded-md cursor-pointer"
              >
                Remove
              </button>
              <button
                type="button"
                onClick={exitSelectMode}
                className="mx-press px-2.5 py-1.5 text-slate-500 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white text-[12px] font-medium cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Persistent Mini-Player Bar */}
      {!selectMode && props.nowPlaying && (() => {
        const npHist = getHistoryFor(props.nowPlaying);
        const npPct =
          npHist && npHist.duration > 0
            ? Math.min(100, (npHist.currentTime / npHist.duration) * 100)
            : 0;
        return (
          <div className="mx-mini-in fixed bottom-[58px] inset-x-0 z-20 bg-white/95 dark:bg-[#1A2130]/98 border-t border-slate-200 dark:border-white/10 px-4 py-2 backdrop-blur-sm shadow-sm">
            {npPct > 0 && (
              <div className="absolute top-0 inset-x-0 h-[2px] bg-slate-200/70 dark:bg-white/10 pointer-events-none">
                <div className="h-full bg-[#2196F3]" style={{ width: `${npPct}%` }} />
              </div>
            )}
            <div className="max-w-[1200px] mx-auto flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={props.onResumePlayer}
                className="flex-1 flex items-center gap-3 text-left min-w-0 cursor-pointer"
              >
                <div className="w-12 h-7 bg-slate-200 dark:bg-[#0A0D12] rounded-xs overflow-hidden shrink-0 flex items-center justify-center">
                  {props.nowPlaying.thumbnail ? (
                    <img src={props.nowPlaying.thumbnail} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <Film className="w-4 h-4 text-[#2196F3]" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] font-medium text-slate-900 dark:text-white truncate">
                    {props.nowPlaying.title}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-[#8E9BAE]">
                    {npHist ? `Resume at ${formatTime(npHist.currentTime)}` : 'Tap to return to player'}
                  </p>
                </div>
                {props.isPlaying && (
                  <div className="hidden sm:flex items-end gap-[3px] h-4 mr-1" aria-hidden="true">
                    {[0, 140, 260].map((d, i) => (
                      <span
                        key={i}
                        className="w-[3px] rounded-full bg-[#2196F3] mx-eq-bar"
                        style={{ height: '100%', animationDelay: `${d}ms` }}
                      />
                    ))}
                  </div>
                )}
              </button>
              <button
                type="button"
                onClick={props.onToggleMiniPlay}
                aria-label={props.isPlaying ? 'Pause' : 'Play'}
                className="mx-press w-9 h-9 rounded-full bg-[#2196F3] hover:bg-[#1976D2] text-white flex items-center justify-center shrink-0 cursor-pointer"
              >
                {props.isPlaying ? (
                  <Pause className="w-4 h-4 fill-current" />
                ) : (
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                )}
              </button>
            </div>
          </div>
        );
      })()}

      {/* Bottom Navigation Bar */}
      <nav
        aria-label="Primary tabs"
        className="safe-pb fixed bottom-0 inset-x-0 z-30 min-h-[58px] bg-white dark:bg-[#121721] border-t border-slate-200 dark:border-white/10 transition-colors"
      >
        <div className="max-w-[1200px] mx-auto h-full grid grid-cols-5">
          {(
            [
              { id: 'local', label: 'Local', icon: Folder },
              { id: 'playlists', label: 'Playlists', icon: ListVideo },
              { id: 'recent', label: 'Recent', icon: Clock },
              { id: 'vault', label: 'Vault', icon: Lock },
              { id: 'settings', label: 'Settings', icon: Settings },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = navTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setNavTab(tab.id);
                  setActiveFolder(null);
                  setActivePlaylistId(null);
                  exitSelectMode();
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                  active
                    ? 'text-[#2196F3]'
                    : 'text-slate-500 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {active && (
                  <span
                    className="mx-fade-in absolute top-0 w-8 h-[2px] rounded-b-full bg-[#2196F3]"
                    aria-hidden="true"
                  />
                )}
                <Icon className={`w-4 h-4 ${active ? 'mx-tab-pop' : ''}`} aria-hidden="true" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Playlist Picker Modal */}
      {playlistPickerId && (
        <div
          className="mx-fade-in fixed inset-0 z-50 bg-black/60 dark:bg-black/75 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          onClick={() => setPlaylistPickerId(null)}
        >
          <div
            className="mx-modal-in w-full max-w-xs bg-white dark:bg-[#121721] border border-slate-200 dark:border-white/12 rounded-lg p-5 space-y-3 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-[16px] font-semibold text-slate-900 dark:text-white">
                Add to Playlist
              </h3>
              <button
                type="button"
                onClick={() => setPlaylistPickerId(null)}
                className="p-1 text-slate-400 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {props.playlists.length === 0 ? (
              <p className="text-[12px] text-slate-500 dark:text-[#8E9BAE]">
                No playlists yet. Create one in the Playlists tab first.
              </p>
            ) : (
              <div className="space-y-1">
                {props.playlists.map((pl) => (
                  <button
                    key={pl.id}
                    type="button"
                    onClick={() => {
                      props.onAddToPlaylist(pl.id, playlistPickerId);
                      setPlaylistPickerId(null);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2 text-[13px] text-slate-900 dark:text-white hover:bg-slate-100 dark:hover:bg-white/10 rounded-md cursor-pointer"
                  >
                    <ListPlus className="w-4 h-4 text-[#2196F3]" aria-hidden="true" />
                    <span className="truncate">{pl.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Video Action Bottom Sheet (rendered at root so fixed positioning escapes animated cards) */}
      {(() => {
        const menuItem = menuItemId ? props.items.find((i) => i.id === menuItemId) ?? null : null;
        if (!menuItem) return null;
        return (
          <VideoContextMenu
            item={menuItem}
            inPlaylistId={menuPlaylistId}
            onClose={() => {
              setMenuItemId(null);
              setMenuPlaylistId(undefined);
            }}
            onFavorite={() => props.onToggleFavorite(menuItem.id)}
            onPrivate={() => {
              if (!props.settings.vaultPin) props.onRequestSetupPin();
              else props.onTogglePrivate(menuItem.id);
            }}
            onAddToPlaylist={() => {
              setMenuItemId(null);
              setMenuPlaylistId(undefined);
              setPlaylistPickerId(menuItem.id);
            }}
            onRemoveFromPlaylist={() =>
              menuPlaylistId && props.onRemoveFromPlaylist(menuPlaylistId, menuItem.id)
            }
            onDelete={() => props.onDeleteItem(menuItem.id)}
          />
        );
      })()}
    </div>
  );
}

interface VideoContextMenuProps {
  item: MediaItem;
  inPlaylistId?: string;
  onClose: () => void;
  onFavorite: () => void;
  onPrivate: () => void;
  onAddToPlaylist: () => void;
  onRemoveFromPlaylist: () => void;
  onDelete: () => void;
}

function VideoContextMenu(props: VideoContextMenuProps) {
  const ext = props.item.title.includes('.')
    ? props.item.title.split('.').pop()?.toUpperCase()
    : 'VIDEO';
  return (
    <div
      className="mx-fade-in fixed inset-0 z-50 bg-black/50 dark:bg-black/70 flex items-end sm:items-center justify-center sm:p-4"
      onClick={(e) => {
        e.stopPropagation();
        props.onClose();
      }}
    >
      <div
        className="mx-sheet-in safe-pb w-full sm:max-w-sm bg-white dark:bg-[#161C28] border-t sm:border border-slate-200 dark:border-white/12 rounded-t-2xl sm:rounded-xl shadow-2xl overflow-hidden text-[14px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <span className="w-10 h-1 rounded-full bg-slate-300 dark:bg-white/20" aria-hidden="true" />
        </div>
        <div className="px-4 py-3 flex items-center gap-3 border-b border-slate-200 dark:border-white/10">
          <div className="w-14 h-9 rounded-md bg-slate-200 dark:bg-[#0A0D12] overflow-hidden shrink-0 flex items-center justify-center">
            {props.item.thumbnail ? (
              <img src={props.item.thumbnail} alt="" className="w-full h-full object-cover" />
            ) : (
              <Film className="w-4 h-4 text-[#2196F3]" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-[13.5px] font-semibold text-slate-900 dark:text-white truncate">
              {props.item.title}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-[#8E9BAE] tabular-nums truncate">
              {props.item.width && props.item.height ? `${props.item.height}p · ` : ''}
              {ext}
              {props.item.fileSizeBytes ? ` · ${formatBytes(props.item.fileSizeBytes)}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={props.onClose}
            aria-label="Close menu"
            className="p-1.5 text-slate-400 dark:text-[#8E9BAE] hover:text-slate-900 dark:hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="py-1.5">
          {isNativeAndroidApp() && (
            <button
              type="button"
              onClick={() => {
                playInNativeEngine({
                  uri: props.item.nativeUri || props.item.url,
                  title: props.item.title,
                });
                props.onClose();
              }}
              className="w-full flex items-center gap-3 px-4 py-3 text-emerald-600 dark:text-emerald-400 font-medium hover:bg-emerald-50 dark:hover:bg-emerald-500/10 cursor-pointer"
            >
              <Play className="w-4 h-4 fill-current" />
              Play in Native LibVLC (Dolby / DTS)
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              props.onFavorite();
              props.onClose();
            }}
            className="w-full flex items-center gap-3 px-4 py-3 text-slate-800 dark:text-white hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
          >
            <Star
              className={`w-4 h-4 ${
                props.item.favorite ? 'text-amber-500 fill-amber-500' : 'text-slate-400 dark:text-[#8E9BAE]'
              }`}
            />
            {props.item.favorite ? 'Unfavorite' : 'Add to Favorites'}
          </button>
          <button
            type="button"
            onClick={props.onAddToPlaylist}
            className="w-full flex items-center gap-3 px-4 py-3 text-slate-800 dark:text-white hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
          >
            <ListPlus className="w-4 h-4 text-slate-400 dark:text-[#8E9BAE]" />
            Add to Playlist
          </button>
          {props.inPlaylistId && (
            <button
              type="button"
              onClick={() => {
                props.onRemoveFromPlaylist();
                props.onClose();
              }}
              className="w-full flex items-center gap-3 px-4 py-3 text-slate-800 dark:text-white hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4 text-slate-400 dark:text-[#8E9BAE]" />
              Remove from Playlist
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              props.onPrivate();
              props.onClose();
            }}
            className="w-full flex items-center gap-3 px-4 py-3 text-slate-800 dark:text-white hover:bg-slate-100 dark:hover:bg-white/10 cursor-pointer"
          >
            {props.item.isPrivate ? (
              <>
                <Unlock className="w-4 h-4 text-[#2196F3]" />
                Move out of Vault
              </>
            ) : (
              <>
                <Lock className="w-4 h-4 text-[#2196F3]" />
                Move to Private Vault
              </>
            )}
          </button>
          <div className="my-1 border-t border-slate-200 dark:border-white/10" />
          <button
            type="button"
            onClick={() => {
              props.onDelete();
              props.onClose();
            }}
            className="w-full flex items-center gap-3 px-4 py-3 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            Remove from Library
          </button>
        </div>
      </div>
    </div>
  );
}
