import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import type { PrivateChat } from '../types';

/**
 * Private (1:1) Telegram chats as read-only file sources (see
 * `private_chats.rs`). Read-only list: selecting a chat opens its files
 * through the same `cmd_get_files` path as a channel folder; uploads,
 * renames, deletes and moves into a private chat are refused by the
 * backend, so there is no create/rename/delete surface here.
 */
export function usePrivateChats(ownerId: string | null) {
    const queryClient = useQueryClient();

    const chatsQuery = useQuery({
        queryKey: ['private-chats', ownerId],
        queryFn: () => invoke<PrivateChat[]>('cmd_list_private_chats', { ownerId }),
        enabled: !!ownerId,
        staleTime: 60_000,
        refetchOnWindowFocus: false,
    });

    const refresh = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ['private-chats', ownerId] });
    }, [queryClient, ownerId]);

    return {
        privateChats: chatsQuery.data ?? [],
        privateChatsLoading: chatsQuery.isLoading,
        refresh,
    };
}
