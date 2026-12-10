import { useState } from 'react';
import { Check, FileWarning, Hash, MessagesSquare, Pencil, Plus, RefreshCw, Trash2, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { ActiveTopic, TelegramFolder, TopicFolder } from '../../../types';

interface TopicsSidebarSectionProps {
    topicFolders?: TopicFolder[];
    topicContainer?: TelegramFolder | null;
    activeTopic?: ActiveTopic | null;
    onSelectTopic: (topic: ActiveTopic | null) => void;
    onEnsureTopicContainer?: () => Promise<void>;
    onCreateTopicFolder?: (path: string) => Promise<void>;
    onRenameTopicFolder?: (path: string, newName: string) => Promise<void>;
    /** Caller confirms first: deleting a topic folder destroys every message in it. */
    onDeleteTopicFolder?: (path: string, name: string) => void;
}

/**
 * Forum-container topic folders: one private supergroup, nested tree.
 *
 * Lazy-loaded out of the desktop route chunk (see bundle-budget.json): the
 * section sits below the folder list, so it can load a beat after the rest
 * of the sidebar. Owns the create/rename input state.
 *
 * Labels reuse existing locale strings (`common.folders`,
 * `common.create_group`, `common.create_folder`, `files.folder_name`,
 * `operations.folder_empty`; the delete confirm reuses
 * `cleanup.status.deleted`) so this UI adds no new locale data. A topic
 * whose Telegram topic is gone keeps its warning icon; the row title is
 * its path.
 */
export default function TopicsSidebarSection({
    topicFolders, topicContainer = null, activeTopic = null, onSelectTopic,
    onEnsureTopicContainer, onCreateTopicFolder, onRenameTopicFolder, onDeleteTopicFolder,
}: TopicsSidebarSectionProps) {
    const { t } = useTranslation();
    // Topic-folder creation/rename state. `newTopicParent` is the parent path
    // ('' for top-level); null means no create input is open.
    const [newTopicParent, setNewTopicParent] = useState<string | null>(null);
    const [newTopicName, setNewTopicName] = useState('');
    // Creating the forum container scans the account's channels first, so
    // it can take a while: show a busy state so a tap never looks dead.
    const [creatingContainer, setCreatingContainer] = useState(false);

    const handleEnsureTopicContainer = async () => {
        if (creatingContainer || !onEnsureTopicContainer) return;
        setCreatingContainer(true);
        try {
            await onEnsureTopicContainer();
        } finally {
            setCreatingContainer(false);
        }
    };
    const [renamingTopic, setRenamingTopic] = useState<string | null>(null);
    const [renameTopicName, setRenameTopicName] = useState('');

    const handleCreateTopicFolder = async () => {
        const name = newTopicName.trim();
        if (!name) return;
        // Never swallow a missing handler: the create input must not look
        // alive and then do nothing.
        if (!onCreateTopicFolder) {
            toast.error(t('common.operation_failed'));
            return;
        }
        const path = newTopicParent ? `${newTopicParent}/${name}` : name;
        await onCreateTopicFolder(path);
        setNewTopicParent(null);
        setNewTopicName('');
    };

    const handleRenameTopicFolder = async () => {
        const newName = renameTopicName.trim();
        if (!renamingTopic || !newName || !onRenameTopicFolder) return;
        await onRenameTopicFolder(renamingTopic, newName);
        setRenamingTopic(null);
        setRenameTopicName('');
    };

    return (
        <>
            <div className="my-2 h-px bg-app-border-subtle" />
            <div className="flex items-center justify-between px-2.5 pb-1 pt-1">
                <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-app-text-tertiary">
                    <MessagesSquare className="h-3.5 w-3.5" />
                    {t('common.folders')}
                </p>
                {topicContainer && (
                    <button
                        type="button"
                        onClick={() => { setNewTopicParent(''); setNewTopicName(''); }}
                        className="quiet-control flex h-6 w-6 items-center justify-center text-app-text-tertiary hover:text-app-text"
                        title={t('common.create_folder')}
                        aria-label={t('common.create_folder')}
                    >
                        <Plus className="h-3.5 w-3.5" />
                    </button>
                )}
            </div>
            {!topicContainer ? (
                <button
                    type="button"
                    onClick={() => void handleEnsureTopicContainer()}
                    disabled={creatingContainer}
                    className="quiet-control flex h-9 w-full items-center gap-2 border border-dashed border-app-border px-3 text-ui font-medium text-app-text-secondary hover:border-app-border-strong hover:text-app-text disabled:opacity-60"
                >
                    {creatingContainer ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                    {t('common.create_group')}
                </button>
            ) : topicFolders && topicFolders.length === 0 ? (
                <button
                    type="button"
                    onClick={() => { setNewTopicParent(''); setNewTopicName(''); }}
                    className="quiet-control flex h-8 w-full items-center gap-2 px-2.5 text-ui text-app-text-tertiary hover:text-app-text"
                    title={t('common.create_folder')}
                    aria-label={t('common.create_folder')}
                >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    {t('operations.folder_empty')}
                </button>
            ) : (topicFolders ?? []).map(folder => {
                const depth = folder.path.split('/').length - 1;
                const isActive = activeTopic?.path === folder.path;
                if (renamingTopic === folder.path) {
                    return (
                        <div key={folder.path} className="flex h-8 w-full items-center gap-1 px-2.5" style={{ paddingLeft: 10 + depth * 14 }}>
                            <input
                                autoFocus
                                type="text"
                                className="quiet-control h-7 min-w-0 flex-1 border border-app-border bg-app-surface-sunken/50 px-2 text-ui text-app-text outline-none"
                                value={renameTopicName}
                                onChange={e => setRenameTopicName(e.target.value)}
                                onKeyDown={e => {
                                    if (e.key === 'Enter') void handleRenameTopicFolder();
                                    if (e.key === 'Escape') { setRenamingTopic(null); setRenameTopicName(''); }
                                }}
                            />
                            <button type="button" onClick={() => void handleRenameTopicFolder()} disabled={!renameTopicName.trim()} className="quiet-control flex h-7 w-7 shrink-0 items-center justify-center text-app-accent disabled:opacity-50" aria-label={t('common.save')}>
                                <Check className="h-3.5 w-3.5" />
                            </button>
                            <button type="button" onClick={() => { setRenamingTopic(null); setRenameTopicName(''); }} className="quiet-control flex h-7 w-7 shrink-0 items-center justify-center text-app-text-secondary hover:text-app-text" aria-label={t('common.cancel')}>
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    );
                }
                return (
                    <div key={folder.path}>
                        <div
                            role="button"
                            tabIndex={0}
                            onClick={() => onSelectTopic({ path: folder.path, topicId: folder.topic_id })}
                            onKeyDown={e => { if (e.key === 'Enter') onSelectTopic({ path: folder.path, topicId: folder.topic_id }); }}
                            title={folder.path}
                            className={`quiet-control group flex h-8 w-full cursor-pointer select-none items-center gap-2.5 px-2.5 text-ui ${isActive ? 'bg-app-selected font-medium text-app-text' : 'text-app-text-secondary hover:text-app-text'}`}
                            style={{ paddingLeft: 10 + depth * 14 }}
                        >
                            <Hash className={`h-4 w-4 flex-shrink-0 ${isActive ? 'text-app-accent' : ''}`} />
                            <span className="flex-1 truncate text-start">{folder.name}</span>
                            {folder.missing && <FileWarning className="h-3.5 w-3.5 flex-shrink-0 text-amber-500" />}
                            {onCreateTopicFolder && (
                                <button
                                    type="button"
                                    onClick={e => { e.stopPropagation(); setNewTopicParent(folder.path); setNewTopicName(''); }}
                                    className="quiet-control hidden h-6 w-6 shrink-0 items-center justify-center group-hover:flex hover:bg-app-hover"
                                    title={t('common.create_folder')}
                                    aria-label={t('common.create_folder')}
                                >
                                    <Plus className="h-3.5 w-3.5" />
                                </button>
                            )}
                            {onRenameTopicFolder && (
                                <button
                                    type="button"
                                    onClick={e => { e.stopPropagation(); setRenamingTopic(folder.path); setRenameTopicName(folder.name); }}
                                    className="quiet-control hidden h-6 w-6 shrink-0 items-center justify-center group-hover:flex hover:bg-app-hover"
                                    title={t('files.rename')}
                                    aria-label={t('files.rename')}
                                >
                                    <Pencil className="h-3.5 w-3.5" />
                                </button>
                            )}
                            {onDeleteTopicFolder && (
                                <button
                                    type="button"
                                    onClick={e => { e.stopPropagation(); onDeleteTopicFolder(folder.path, folder.name); }}
                                    className="quiet-control hidden h-6 w-6 shrink-0 items-center justify-center text-app-danger group-hover:flex hover:bg-app-hover"
                                    title={t('common.delete')}
                                    aria-label={t('common.delete')}
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                </button>
                            )}
                        </div>
                        {newTopicParent === folder.path && (
                            <div className="flex h-8 w-full items-center gap-1 px-2.5" style={{ paddingLeft: 10 + (depth + 1) * 14 }}>
                                <input
                                    autoFocus
                                    type="text"
                                    className="quiet-control h-7 min-w-0 flex-1 border border-app-border bg-app-surface-sunken/50 px-2 text-ui text-app-text outline-none"
                                    placeholder={t('files.folder_name')}
                                    value={newTopicName}
                                    onChange={e => setNewTopicName(e.target.value)}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') void handleCreateTopicFolder();
                                        if (e.key === 'Escape') { setNewTopicParent(null); setNewTopicName(''); }
                                    }}
                                />
                                <button type="button" onClick={() => void handleCreateTopicFolder()} disabled={!newTopicName.trim()} className="quiet-control flex h-7 w-7 shrink-0 items-center justify-center text-app-accent disabled:opacity-50" aria-label={t('common.save')}>
                                    <Check className="h-3.5 w-3.5" />
                                </button>
                                <button type="button" onClick={() => { setNewTopicParent(null); setNewTopicName(''); }} className="quiet-control flex h-7 w-7 shrink-0 items-center justify-center text-app-text-secondary hover:text-app-text" aria-label={t('common.cancel')}>
                                    <X className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        )}
                    </div>
                );
            })}
            {newTopicParent === '' && (
                <div className="flex h-8 w-full items-center gap-1 px-2.5">
                    <input
                        autoFocus
                        type="text"
                        className="quiet-control h-7 min-w-0 flex-1 border border-app-border bg-app-surface-sunken/50 px-2 text-ui text-app-text outline-none"
                        placeholder={t('files.folder_name')}
                        value={newTopicName}
                        onChange={e => setNewTopicName(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Enter') void handleCreateTopicFolder();
                            if (e.key === 'Escape') { setNewTopicParent(null); setNewTopicName(''); }
                        }}
                    />
                    <button type="button" onClick={() => void handleCreateTopicFolder()} disabled={!newTopicName.trim()} className="quiet-control flex h-7 w-7 shrink-0 items-center justify-center text-app-accent disabled:opacity-50" aria-label={t('common.save')}>
                        <Check className="h-3.5 w-3.5" />
                    </button>
                    <button type="button" onClick={() => { setNewTopicParent(null); setNewTopicName(''); }} className="quiet-control flex h-7 w-7 shrink-0 items-center justify-center text-app-text-secondary hover:text-app-text" aria-label={t('common.cancel')}>
                        <X className="h-3.5 w-3.5" />
                    </button>
                </div>
            )}
        </>
    );
}
