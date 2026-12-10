import { useEffect, useRef, useState } from 'react';
import { Bot, ChevronDown, ChevronRight, MessageCircle } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { getCurrentAccountId } from '../../../services/currentAccount';
import { usePrivateChats } from '../../../hooks/usePrivateChats';

interface PrivateChatsSidebarSectionProps {
    /** Telegram user id of the currently open private chat, if any. */
    activeChatId: number | null;
    onSelectChat: (id: number) => void;
}

/**
 * Private (1:1) Telegram chats as read-only file sources.
 *
 * Lazy-loaded out of the desktop route chunk (same pattern as the
 * Topics section): the section sits below the folder list, so it can load
 * a beat after the rest of the sidebar. Selecting a chat opens its files
 * through the same `cmd_get_files` path as a channel folder; uploads,
 * renames, deletes and moves into a private chat are refused by the
 * backend, so this section has no create/rename/delete actions and no
 * folder-style context menu.
 *
 * The "Private Chats" header is an allowlisted UI literal
 * (`src/i18n/literal-allowlist.json`): no locale key exists for it and the
 * locale data budget is exactly at its ceiling, so a translated key needs
 * a performance review first. Rows show the person's name (data, not a
 * literal); bots get a Bot icon instead of a text badge.
 */
export default function PrivateChatsSidebarSection({ activeChatId, onSelectChat }: PrivateChatsSidebarSectionProps) {
    const accountQuery = useQuery({
        queryKey: ['workspace-account'],
        queryFn: getCurrentAccountId,
        staleTime: 60_000,
        refetchOnWindowFocus: false,
    });
    const { privateChats, privateChatsLoading } = usePrivateChats(accountQuery.data ?? null);
    // Collapsible dropdown, collapsed by default. Tapping the header toggles
    // it; it also opens on its own when a private chat becomes active (so the
    // active chat stays visible) and closes again when the user leaves the
    // private chats for a folder.
    const [expanded, setExpanded] = useState(false);
    const prevActiveChatId = useRef<number | null>(null);
    useEffect(() => {
        if (activeChatId !== null) {
            setExpanded(true);
        } else if (prevActiveChatId.current !== null) {
            setExpanded(false);
        }
        prevActiveChatId.current = activeChatId;
    }, [activeChatId]);

    // Nothing to show while loading, on error, or when the account has no
    // 1:1 conversations: the sidebar stays exactly as before.
    if (privateChatsLoading || privateChats.length === 0) return null;

    return (
        <>
            <div className="my-2 h-px bg-app-border-subtle" />
            <button
                type="button"
                onClick={() => setExpanded(value => !value)}
                aria-expanded={expanded}
                className="quiet-control flex w-full items-center justify-between px-2.5 pb-1 pt-1"
            >
                <span className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-app-text-tertiary">
                    <MessageCircle className="h-3.5 w-3.5" />
                    Private Chats
                </span>
                {expanded ? <ChevronDown className="h-3.5 w-3.5 text-app-text-tertiary" /> : <ChevronRight className="h-3.5 w-3.5 text-app-text-tertiary" />}
            </button>
            {expanded && privateChats.map(chat => {
                const isActive = activeChatId === chat.id;
                return (
                    <div
                        key={chat.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => onSelectChat(chat.id)}
                        onKeyDown={e => { if (e.key === 'Enter') onSelectChat(chat.id); }}
                        title={chat.username ? `@${chat.username}` : chat.name}
                        aria-current={isActive ? 'page' : undefined}
                        className={`quiet-control group flex h-8 w-full cursor-pointer select-none items-center gap-2.5 px-2.5 text-ui ${isActive ? 'bg-app-selected font-medium text-app-text' : 'text-app-text-secondary hover:text-app-text'}`}
                    >
                        <MessageCircle className={`h-4 w-4 flex-shrink-0 ${isActive ? 'text-app-accent' : ''}`} />
                        <span className="flex-1 truncate text-start">{chat.name}</span>
                        {chat.is_bot && <Bot className="h-3.5 w-3.5 flex-shrink-0 text-app-text-tertiary" aria-hidden="true" />}
                    </div>
                );
            })}
        </>
    );
}
