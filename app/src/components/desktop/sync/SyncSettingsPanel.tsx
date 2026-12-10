import { useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { AlertTriangle, Eye, FolderInput, Link2, Loader2, Pause, Play, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { useSync } from '../../../context/SyncContext';
import type { TelegramFolder, TopicFolder } from '../../../types';
import type { SyncDirection, SyncPair, SyncPairStatus, SyncPreview, SyncPreviewRequest } from '../../../types/sync';
import { previewSyncPair } from '../../../services/syncService';
import { userFacingError } from '../../../services/userFacingError';
import { SyncPlanPreview } from './SyncPlanPreview';

const DEFAULT_IGNORES = '.git/\nnode_modules/\n.DS_Store';

export function SyncSettingsPanel() {
  const { t } = useTranslation();
  const { ownerId, settings, pairs, status, setEnabled, setScanner, addPair, updatePair, setPairActive, removePair } = useSync();
  const [folders, setFolders] = useState<TelegramFolder[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [channelId, setChannelId] = useState<number | ''>('');
  // Sync destination: a plain `[TD]` channel, or a topic folder inside the
  // forum container. A topic pair carries the container id as channelId and
  // the topic id, so the sync engine's per-subfolder topic resolution runs.
  const [destinationKind, setDestinationKind] = useState<'channel' | 'topic'>('channel');
  const [topicContainer, setTopicContainer] = useState<TelegramFolder | null>(null);
  const [topicFolders, setTopicFolders] = useState<TopicFolder[]>([]);
  const [selectedTopicPath, setSelectedTopicPath] = useState('');
  const [containerBusy, setContainerBusy] = useState(false);
  const [topicLoading, setTopicLoading] = useState(false);
  const [newTopicName, setNewTopicName] = useState('');
  const [topicCreateBusy, setTopicCreateBusy] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [direction, setDirection] = useState<SyncDirection>('upload_only');
  const [ignoreText, setIgnoreText] = useState(DEFAULT_IGNORES);
  const [propagateDeletions, setPropagateDeletions] = useState(false);
  const [pauseOnConflicts, setPauseOnConflicts] = useState(true);
  const [adoptMatchingFiles, setAdoptMatchingFiles] = useState(false);
  const [activateOverride, setActivateOverride] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [preview, setPreview] = useState<SyncPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewSequence = useRef(0);
  const currentOwner = useRef(ownerId); currentOwner.current = ownerId;
  const formRef = useRef<HTMLDivElement>(null);
  const enabled = settings.data?.enabled ?? false;
  // A fresh mapping follows the global switch: when Folder Sync is on, the
  // mapping starts active so the sidebar shows it running and the first scan
  // runs; when it is off, the mapping is saved paused. The checkbox below
  // overrides this per mapping, and editing an existing mapping shows its
  // stored choice.
  const activateAfterSave = activateOverride ?? enabled;
  const fastScan = settings.data?.scanner === 'incremental';
  const editingPair = (pairs.data ?? []).find(pair => pair.id === editingId);
  const selectedFolder = useMemo(() => folders.find(folder => folder.id === channelId), [channelId, folders]);
  const draftSignature = JSON.stringify([editingId, selectedPath, channelId, destinationKind, selectedTopicPath, direction, ignoreText, propagateDeletions, pauseOnConflicts, adoptMatchingFiles]);
  // A destination is missing when no channel is picked, or when a topic
  // destination has no container yet or no topic folder picked.
  const destinationMissing = destinationKind === 'channel' ? channelId === '' : !topicContainer || selectedTopicPath === '';

  useEffect(() => {
    let disposed = false;
    setFolders([]);
    if (!ownerId) return;
    void invoke<TelegramFolder[]>('cmd_get_enriched_folders').then(value => { if (!disposed) setFolders(value); }).catch(() => { if (!disposed) setFolders([]); });
    return () => { disposed = true; };
  }, [ownerId]);
  // Load the forum container and its topic folders when the user picks a
  // topic destination. The container is created on demand (below), so a
  // first-time user sees the create action instead of an empty list. When
  // creating a new mapping and nothing is picked yet, the first topic folder
  // is pre-selected so the destination is never silently empty.
  useEffect(() => {
    if (destinationKind !== 'topic' || !ownerId) return;
    let disposed = false;
    setTopicLoading(true);
    void (async () => {
      try {
        const container = await invoke<TelegramFolder | null>('cmd_get_forum_container', { ownerId });
        if (disposed) return;
        setTopicContainer(container);
        if (container) {
          const list = await invoke<TopicFolder[]>('cmd_list_topic_folders', { ownerId });
          if (disposed) return;
          setTopicFolders(list);
          setSelectedTopicPath(current => (current === '' && list.length > 0 ? list[0].path : current));
        } else {
          setTopicFolders([]);
        }
      } catch (error) {
        console.error('Failed to load forum topics for sync', error);
        if (!disposed) {
          setTopicContainer(null);
          setTopicFolders([]);
        }
      } finally {
        if (!disposed) setTopicLoading(false);
      }
    })();
    return () => { disposed = true; };
  }, [destinationKind, ownerId]);
  // Create the private forum supergroup that holds the topic folders, then
  // reload the topic list. This is an explicit user action: the button only
  // appears when the user chose a topic destination and no container exists.
  const createForumGroup = async () => {
    if (!ownerId || containerBusy) return;
    setContainerBusy(true);
    try {
      const container = await invoke<TelegramFolder>('cmd_ensure_forum_container', { ownerId });
      setTopicContainer(container);
      const list = await invoke<TopicFolder[]>('cmd_list_topic_folders', { ownerId });
      setTopicFolders(list);
      setSelectedTopicPath(current => (current === '' && list.length > 0 ? list[0].path : current));
    } catch (error) {
      toast.error(userFacingError(error, t));
    } finally {
      setContainerBusy(false);
    }
  };
  // Create a topic folder right here (the container is auto-created by the
  // backend on first use), then select it as the sync destination.
  const createTopicFolder = async () => {
    const name = newTopicName.trim();
    if (!ownerId || !name || topicCreateBusy) return;
    setTopicCreateBusy(true);
    try {
      const created = await invoke<TopicFolder>('cmd_create_topic_folder', { path: name, ownerId });
      const list = await invoke<TopicFolder[]>('cmd_list_topic_folders', { ownerId });
      setTopicFolders(list);
      setSelectedTopicPath(created.path);
      setNewTopicName('');
    } catch (error) {
      toast.error(userFacingError(error, t));
    } finally {
      setTopicCreateBusy(false);
    }
  };
  useEffect(() => {
    previewSequence.current += 1;
    setPreview(null); setPreviewError(null); setPreviewBusy(false);
  }, [draftSignature, ownerId]);
  useEffect(() => () => { previewSequence.current += 1; }, []);

  const resetDraft = () => {
    previewSequence.current += 1;
    setEditingId(null); setSelectedPath(null); setChannelId('');
    setDestinationKind('channel'); setSelectedTopicPath('');
    setDirection('upload_only'); setIgnoreText(DEFAULT_IGNORES);
    setPropagateDeletions(false); setPauseOnConflicts(true); setAdoptMatchingFiles(false); setActivateOverride(null);
    setPreview(null); setPreviewError(null); setPreviewBusy(false);
  };
  useEffect(() => { resetDraft(); setBusy(false); }, [ownerId]);
  const editPair = (pair: SyncPair) => {
    setEditingId(pair.id); setSelectedPath(pair.localPath); setChannelId(pair.channelId);
    // A topic pair stores the container id as channelId and the topic-folder
    // path as its label; restore the topic destination for it.
    if (pair.topicId != null) {
      setDestinationKind('topic');
      setSelectedTopicPath(pair.label ?? '');
    } else {
      setDestinationKind('channel');
      setSelectedTopicPath('');
    }
    setDirection(pair.syncDirection); setIgnoreText(pair.preferences?.ignorePatterns.join('\n') ?? DEFAULT_IGNORES);
    setPropagateDeletions(pair.preferences?.propagateDeletions ?? false);
    setPauseOnConflicts(pair.preferences?.pauseOnConflicts ?? true);
    setAdoptMatchingFiles(pair.preferences?.adoptMatchingFiles ?? false);
    setActivateOverride(Boolean(pair.accountOwner && pair.isActive));
    formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  };
  const chooseFolder = async () => {
    const requestOwner = ownerId;
    const selected = await open({ directory: true, multiple: false, title: t('settings.sync.select_folder') });
    if (requestOwner === currentOwner.current && typeof selected === 'string') setSelectedPath(selected);
  };
  const runPreview = async () => {
    if (!ownerId || !selectedPath) return;
    // A topic destination syncs into the forum container's topic. Resolve
    // the topic id first; this creates the Telegram topic if it is new.
    let topicId: number | null = null;
    let channel: number;
    if (destinationKind === 'topic') {
      if (!selectedTopicPath || !topicContainer) return;
      channel = topicContainer.id;
      try {
        topicId = await invoke<number>('cmd_resolve_topic_for_path', { path: selectedTopicPath, ownerId });
      } catch (error) {
        setPreviewError(userFacingError(error, t));
        return;
      }
    } else {
      if (channelId === '') return;
      channel = channelId;
    }
    const request: SyncPreviewRequest = {
      pairId: editingId, localPath: selectedPath, channelId: channel, topicId, syncDirection: direction,
      preferences: { ignorePatterns: ignoreText.split(/\r?\n/).map(pattern => pattern.trim()).filter(Boolean), propagateDeletions, pauseOnConflicts, adoptMatchingFiles },
    };
    const sequence = ++previewSequence.current;
    setPreviewBusy(true); setPreview(null); setPreviewError(null);
    try {
      const result = await previewSyncPair(request, ownerId);
      if (sequence === previewSequence.current) setPreview(result);
    } catch (error) {
      if (sequence === previewSequence.current) setPreviewError(userFacingError(error, t));
    } finally {
      if (sequence === previewSequence.current) setPreviewBusy(false);
    }
  };
  const savePair = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      if (preview.request.pairId !== null) {
        await updatePair(preview.request, preview.reviewToken, activateAfterSave);
      } else {
        // A topic pair is labelled with its topic-folder path so it is
        // recognisable in the mapping list; its topic id rides along so the
        // sync engine resolves files into the topic.
        const label = preview.request.topicId != null ? selectedTopicPath : selectedFolder?.name;
        await addPair(preview.request.localPath, preview.request.channelId, label, {
          syncDirection: preview.request.syncDirection, preferences: preview.request.preferences,
          previewToken: preview.reviewToken, isActive: activateAfterSave,
          topicId: preview.request.topicId ?? null,
        });
      }
      if (ownerId !== currentOwner.current) return;
      resetDraft(); toast.success(t('syncPreview.saved'));
    } catch (error) {
      if (ownerId === currentOwner.current) { setPreview(null); toast.error(userFacingError(error, t)); }
    } finally { if (ownerId === currentOwner.current) setBusy(false); }
  };
  const runAction = async (operation: () => Promise<void>) => {
    setBusy(true);
    try { await operation(); }
    catch (error) { if (ownerId === currentOwner.current) toast.error(userFacingError(error, t)); }
    finally { if (ownerId === currentOwner.current) setBusy(false); }
  };
  const directionLabel = (value: SyncDirection) => value === 'upload_only' ? t('syncPreview.backup_mode') : value === 'download_only' ? t('syncPreview.download_mode') : t('syncPreview.two_way_mode');
  const phaseLabel = (pair: SyncPair, current?: SyncPairStatus) => {
    if (!pair.accountOwner) return t('syncPreview.review_required');
    if (!enabled || !pair.isActive || current?.phase === 'paused') return t('syncPreview.paused');
    if (current?.phase === 'scanning') return t('syncPreview.scanning');
    if (current?.phase === 'syncing') return t('syncPreview.syncing');
    if (current?.phase === 'waiting' && current.waitReason === 'telegram') return t('syncPreview.waiting_telegram');
    return current?.phase === 'ready' ? t('syncPreview.ready') : t('syncPreview.waiting');
  };

  return <section className="space-y-5" aria-labelledby="folder-sync-title">
    <div className="quiet-surface flex items-start justify-between gap-5 p-4">
      <div className="flex gap-3">
        <FolderInput className="mt-0.5 h-5 w-5 shrink-0 text-app-accent" />
        <div><h3 id="folder-sync-title" className="text-sm font-semibold text-app-text">{t('settings.sync.title')}</h3><p className="mt-1 max-w-lg text-xs leading-5 text-app-text-secondary">{t('syncPreview.setup_description')}</p></div>
      </div>
      <button type="button" role="switch" aria-checked={enabled} disabled={busy || settings.isLoading} onClick={() => void runAction(() => setEnabled(!enabled))} className={`relative h-6 w-11 shrink-0 rounded-full transition ${enabled ? 'bg-app-accent' : 'bg-app-border-strong'} disabled:opacity-50`} aria-label={t('settings.sync.toggle')}>
        <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${enabled ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-0.5 rtl:-translate-x-0.5'}`} />
      </button>
    </div>
    {!enabled && <p className="rounded-lg border border-app-accent/25 bg-app-accent/5 p-3 text-xs leading-5 text-app-text-secondary">{t('syncPreview.global_paused')}</p>}
    <div className="quiet-surface p-4">
      <label className="flex items-start gap-2 text-xs leading-5 text-app-text"><input type="checkbox" disabled={busy || settings.isLoading} checked={fastScan} onChange={event => void runAction(() => setScanner(event.target.checked ? 'incremental' : 'full'))} aria-describedby="sync-fast-scan-help" className="mt-1 accent-app-accent" />{t('syncPreview.fast_scan')}</label>
      <p id="sync-fast-scan-help" className="mt-1 text-xs leading-5 text-app-text-tertiary">{t('syncPreview.fast_scan_help')}</p>
    </div>
    <div className="space-y-3">{(pairs.data ?? []).map(pair => {
      const current = status.data?.pairs?.find(value => value.pairId === pair.id);
      return <div key={pair.id} className="quiet-surface space-y-2 p-3">
        <div className="flex items-start gap-3">
          <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-app-accent" />
          <div className="min-w-0 flex-1"><p className="truncate text-sm font-medium text-app-text">{pair.label ?? pair.channelId}</p><p className="break-all text-xs text-app-text-tertiary">{pair.localPath}</p></div>
          <button type="button" disabled={busy} onClick={() => void runAction(async () => { await removePair(pair.id); if (editingId === pair.id) resetDraft(); })} className="quiet-control p-2 text-app-danger disabled:opacity-40" title={t('settings.sync.remove')} aria-label={t('settings.sync.remove')}><Trash2 className="h-4 w-4" /></button>
        </div>
        <p className="text-xs text-app-text-secondary">{directionLabel(pair.syncDirection)} · {pair.preferences?.propagateDeletions ? t('syncPreview.deletions_on') : t('syncPreview.deletions_off')}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={`text-xs ${!pair.accountOwner || current?.lastError ? 'text-app-warning' : 'text-app-text-secondary'}`}>{phaseLabel(pair, current)}{current && current.pendingOps > 0 ? ` · ${t('syncPreview.pending', { count: current.pendingOps })}` : ''}</p>
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => editPair(pair)} className="quiet-control flex items-center gap-1.5 px-2 py-1 text-xs text-app-accent disabled:opacity-40"><Eye className="h-3.5 w-3.5" />{t('syncPreview.edit')}</button>
            {pair.accountOwner && <button type="button" disabled={busy} onClick={() => void runAction(() => setPairActive(pair.id, !pair.isActive))} className="quiet-control flex items-center gap-1.5 px-2 py-1 text-xs text-app-text-secondary disabled:opacity-40">{pair.isActive ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}{pair.isActive ? t('syncPreview.pause') : t('syncPreview.resume')}</button>}
          </div>
        </div>
        {current?.lastError && enabled && pair.isActive && <p className="text-xs leading-5 text-app-warning">{current.lastError}</p>}
        {current?.lastCheckedAt && <p className="text-xs text-app-text-tertiary">{t('syncPreview.checked_at', { time: new Date(current.lastCheckedAt * 1000).toLocaleString() })}</p>}
      </div>;
    })}</div>

    <div ref={formRef} className="space-y-4 rounded-lg border border-app-border p-4">
      <div className="flex items-center justify-between gap-3">
        <h4 className="text-sm font-semibold text-app-text">{editingPair ? `${t('syncPreview.edit')}: ${editingPair.label ?? editingPair.channelId}` : t('syncPreview.setup_title')}</h4>
        {editingId !== null && <button type="button" disabled={busy} onClick={resetDraft} className="quiet-control px-2 py-1 text-xs text-app-text-secondary">{t('syncPreview.cancel_edit')}</button>}
      </div>
      <div className="flex gap-2" role="group">
        <button type="button" disabled={busy || editingId !== null} onClick={() => setDestinationKind('channel')} aria-pressed={destinationKind === 'channel'} className={`quiet-control flex-1 border px-3 py-2 text-xs font-medium disabled:opacity-60 ${destinationKind === 'channel' ? 'border-app-accent text-app-accent' : 'border-app-border text-app-text-secondary'}`}>Channel folder</button>
        <button type="button" disabled={busy || editingId !== null} onClick={() => setDestinationKind('topic')} aria-pressed={destinationKind === 'topic'} className={`quiet-control flex-1 border px-3 py-2 text-xs font-medium disabled:opacity-60 ${destinationKind === 'topic' ? 'border-app-accent text-app-accent' : 'border-app-border text-app-text-secondary'}`}>Topic folder</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <button type="button" disabled={busy || editingId !== null} onClick={() => void chooseFolder().catch(error => toast.error(userFacingError(error, t)))} className="quiet-control min-w-0 border border-app-border px-3 py-2 text-start text-xs text-app-text disabled:opacity-60" aria-label={t('settings.sync.select_folder')} title={selectedPath ?? undefined}><span className="block truncate">{selectedPath ?? t('settings.sync.add_folder')}</span></button>
        {destinationKind === 'channel' ? (
          <select value={channelId} disabled={busy || editingId !== null} onChange={event => setChannelId(event.target.value ? Number(event.target.value) : '')} aria-label={t('settings.sync.select_channel')} className="app-select quiet-control border border-app-border bg-app-surface px-3 py-2 text-xs text-app-text disabled:opacity-60">
            <option value="">{t('settings.sync.select_channel')}</option>{folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            {editingPair && !folders.some(folder => folder.id === editingPair.channelId) && <option value={editingPair.channelId}>{editingPair.label ?? editingPair.channelId}</option>}
          </select>
        ) : topicContainer ? (
          <select value={selectedTopicPath} disabled={busy || editingId !== null || topicLoading} onChange={event => setSelectedTopicPath(event.target.value)} aria-label={t('common.folders')} className="app-select quiet-control border border-app-border bg-app-surface px-3 py-2 text-xs text-app-text disabled:opacity-60">
            {topicFolders.map(folder => <option key={folder.path} value={folder.path}>{folder.path}</option>)}
            {editingPair && editingPair.topicId != null && selectedTopicPath !== '' && !topicFolders.some(folder => folder.path === selectedTopicPath) && <option value={selectedTopicPath}>{selectedTopicPath}</option>}
          </select>
        ) : (
          <button type="button" disabled={busy || containerBusy || editingId !== null} onClick={() => void createForumGroup()} className="quiet-control flex items-center justify-center gap-2 border border-app-accent px-3 py-2 text-xs font-medium text-app-accent disabled:opacity-40">{containerBusy && <Loader2 className="h-4 w-4 animate-spin" />}{t('common.create_group')}</button>
        )}
      </div>
      {destinationKind === 'topic' && topicContainer && topicFolders.length === 0 && !topicLoading && editingId === null && (
        <div className="flex gap-2">
          <input value={newTopicName} onChange={event => setNewTopicName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void createTopicFolder(); } }} disabled={busy || topicCreateBusy} placeholder={t('common.folder_name_placeholder')} aria-label={t('common.folder_name_placeholder')} className="quiet-control min-w-0 flex-1 border border-app-border bg-app-surface px-3 py-2 text-xs text-app-text disabled:opacity-60" />
          <button type="button" disabled={busy || topicCreateBusy || newTopicName.trim() === ''} onClick={() => void createTopicFolder()} className="quiet-control flex items-center justify-center gap-2 border border-app-accent px-3 py-2 text-xs font-medium text-app-accent disabled:opacity-40">{topicCreateBusy && <Loader2 className="h-4 w-4 animate-spin" />}{t('common.create_folder')}</button>
        </div>
      )}
      {destinationKind === 'channel' && folders.length === 0 && editingId === null && <p className="flex items-center gap-1.5 text-xs text-app-warning"><AlertTriangle className="h-3.5 w-3.5" />{t('settings.sync.no_channels')}</p>}
      {editingId === null && (!selectedPath || destinationMissing) && <p className="flex items-center gap-1.5 text-xs text-app-warning"><AlertTriangle className="h-3.5 w-3.5" />{[
        ...(!selectedPath ? [t('settings.sync.select_folder')] : []),
        ...(destinationMissing ? [destinationKind === 'channel' ? t('settings.sync.select_channel') : t('common.folders')] : []),
      ].join(' • ')}</p>}
      <div>
        <label htmlFor="sync-direction" className="mb-1 block text-xs font-medium text-app-text">{t('syncPreview.mode')}</label>
        <select id="sync-direction" value={direction} disabled={busy} onChange={event => { setDirection(event.target.value as SyncDirection); setPropagateDeletions(false); }} className="app-select quiet-control w-full border border-app-border bg-app-surface px-3 py-2 text-xs text-app-text"><option value="upload_only">{t('syncPreview.backup_mode')}</option><option value="download_only">{t('syncPreview.download_mode')}</option><option value="bidirectional">{t('syncPreview.two_way_mode')}</option></select>
        <p className="mt-2 text-xs leading-5 text-app-text-secondary">{direction === 'upload_only' ? t('syncPreview.backup_description') : direction === 'download_only' ? t('syncPreview.download_description') : t('syncPreview.two_way_description')}</p>
      </div>
      <div className="space-y-2">
        <label className="flex items-start gap-2 text-xs leading-5 text-app-text"><input type="checkbox" disabled={busy} checked={propagateDeletions} onChange={event => setPropagateDeletions(event.target.checked)} className="mt-1 accent-app-accent" />{direction === 'upload_only' ? t('syncPreview.delete_upload') : direction === 'download_only' ? t('syncPreview.delete_download') : t('syncPreview.delete_both')}</label>
        <p className="text-xs leading-5 text-app-text-tertiary">{t('syncPreview.deletion_guard')}</p><p className="text-xs leading-5 text-app-text-secondary">{t('syncPreview.version_notice')}</p>
      </div>
      <div>
        <label htmlFor="sync-ignore-patterns" className="mb-1 block text-xs font-medium text-app-text">{t('syncPreview.ignore_patterns')}</label>
        <textarea id="sync-ignore-patterns" value={ignoreText} disabled={busy} onChange={event => setIgnoreText(event.target.value)} rows={3} className="quiet-control w-full resize-y border border-app-border bg-app-surface px-3 py-2 font-mono text-xs text-app-text" aria-describedby="sync-ignore-help" />
        <p id="sync-ignore-help" className="mt-1 text-xs leading-5 text-app-text-tertiary">{t('syncPreview.ignore_help')}</p>
      </div>
      <div>
        <label className="flex items-start gap-2 text-xs leading-5 text-app-text"><input type="checkbox" disabled={busy} checked={pauseOnConflicts} onChange={event => setPauseOnConflicts(event.target.checked)} className="mt-1 accent-app-accent" />{t('syncPreview.pause_conflicts')}</label>
        <p className="mt-1 text-xs leading-5 text-app-text-tertiary">{t('syncPreview.pause_conflicts_help')}</p><p className="mt-1 text-xs leading-5 text-app-text-tertiary">{t('syncPreview.pause_conditions')}</p>
      </div>
      <div>
        <label className="flex items-start gap-2 text-xs leading-5 text-app-text"><input type="checkbox" disabled={busy} checked={adoptMatchingFiles} onChange={event => setAdoptMatchingFiles(event.target.checked)} aria-describedby="sync-adopt-help" className="mt-1 accent-app-accent" />{t('syncPreview.adopt_matching')}</label>
        <p id="sync-adopt-help" className="mt-1 text-xs leading-5 text-app-text-tertiary">{t('syncPreview.adopt_matching_help')}</p>
      </div>
      <button type="button" disabled={!selectedPath || destinationMissing || busy || previewBusy} onClick={() => void runPreview()} className="quiet-control flex items-center justify-center gap-2 border border-app-accent px-3 py-2 text-xs font-medium text-app-accent disabled:opacity-40">{previewBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Eye className="h-4 w-4" />}{previewBusy ? t('syncPreview.preview_loading') : t('syncPreview.preview_button')}</button>
      {previewError && <p role="alert" className="rounded-md border border-app-danger/30 p-3 text-xs leading-5 text-app-danger">{previewError}</p>}
      {preview && <SyncPlanPreview preview={preview} />}
      <label className="flex items-start gap-2 text-xs leading-5 text-app-text"><input type="checkbox" checked={activateAfterSave} disabled={busy} onChange={event => setActivateOverride(event.target.checked)} className="mt-1 accent-app-accent" />{t('syncPreview.start_after_save')}</label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={!preview || busy || previewBusy} onClick={() => void savePair()} className="quiet-control flex items-center justify-center gap-2 bg-app-accent px-3 py-2 text-xs font-medium text-white disabled:opacity-40">{busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{activateAfterSave ? t('syncPreview.save_active') : t('syncPreview.save_paused')}</button>
        {!preview && <p className="text-xs text-app-text-tertiary">{t('syncPreview.preview_required')}</p>}
      </div>
    </div>
  </section>;
}
