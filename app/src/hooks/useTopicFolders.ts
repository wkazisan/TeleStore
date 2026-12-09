import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { invoke } from '@tauri-apps/api/core';
import { useTranslation } from 'react-i18next';
import type { TelegramFolder, TopicFolder } from '../types';
import { userFacingError } from '../services/userFacingError';

/**
 * Forum-container topic folders: the virtual tree that lives in
 * `.td-topics.json` inside the single forum supergroup (see
 * `forum_topics.rs`). The container is created once, on user action only —
 * opening the app must never create a supergroup.
 */
export function useTopicFolders(ownerId: string | null) {
    const queryClient = useQueryClient();
    const { t } = useTranslation();

    const containerQuery = useQuery({
        queryKey: ['forum-container', ownerId],
        queryFn: () => invoke<TelegramFolder | null>('cmd_get_forum_container', { ownerId }),
        enabled: !!ownerId,
        staleTime: 60_000,
        refetchOnWindowFocus: false,
    });

    const foldersQuery = useQuery({
        queryKey: ['topic-folders', ownerId],
        queryFn: () => invoke<TopicFolder[]>('cmd_list_topic_folders', { ownerId }),
        enabled: !!ownerId,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
    });

    const invalidate = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: ['forum-container', ownerId] });
        void queryClient.invalidateQueries({ queryKey: ['topic-folders', ownerId] });
    }, [queryClient, ownerId]);

    const guard = useCallback(() => {
        if (!ownerId) throw new Error('ACCOUNT_REQUIRED');
    }, [ownerId]);

    /** Create the forum container (once). Returns it. */
    const ensureContainer = useCallback(async () => {
        guard();
        try {
            const container = await invoke<TelegramFolder>('cmd_ensure_forum_container', { ownerId });
            invalidate();
            return container;
        } catch (error) {
            throw new Error(userFacingError(error, t));
        }
    }, [guard, invalidate, ownerId, t]);

    /** Create a topic folder in the index only; its Telegram topic is created lazily, on first file. */
    const createFolder = useCallback(async (path: string) => {
        guard();
        try {
            const created = await invoke<TopicFolder>('cmd_create_topic_folder', { path, ownerId });
            invalidate();
            return created;
        } catch (error) {
            throw new Error(userFacingError(error, t));
        }
    }, [guard, invalidate, ownerId, t]);

    /** Resolve (creating if needed) the Telegram topic for a path. Called at upload time for lazy topics. */
    const resolveTopic = useCallback(async (path: string) => {
        guard();
        try {
            const topicId = await invoke<number>('cmd_resolve_topic_for_path', { path, ownerId });
            invalidate();
            return topicId;
        } catch (error) {
            throw new Error(userFacingError(error, t));
        }
    }, [guard, invalidate, ownerId, t]);

    /** Rename a topic folder (index + topic title). */
    const renameFolder = useCallback(async (path: string, newName: string) => {
        guard();
        try {
            await invoke<boolean>('cmd_rename_topic_folder', { path, newName, ownerId });
            invalidate();
        } catch (error) {
            throw new Error(userFacingError(error, t));
        }
    }, [guard, invalidate, ownerId, t]);

    /** Delete a topic folder. The caller must confirm first: this destroys every message in the topic. */
    const deleteFolder = useCallback(async (path: string) => {
        guard();
        try {
            await invoke<boolean>('cmd_delete_topic_folder', { path, confirmed: true, ownerId });
            invalidate();
        } catch (error) {
            throw new Error(userFacingError(error, t));
        }
    }, [guard, invalidate, ownerId, t]);

    /** Mark topics deleted in the Telegram UI as missing. Returns the paths marked. */
    const reconcileMissing = useCallback(async () => {
        guard();
        try {
            const marked = await invoke<string[]>('cmd_reconcile_missing_topics', { ownerId });
            invalidate();
            return marked;
        } catch (error) {
            throw new Error(userFacingError(error, t));
        }
    }, [guard, invalidate, ownerId, t]);

    return {
        container: containerQuery.data ?? null,
        containerLoading: containerQuery.isLoading,
        topicFolders: foldersQuery.data ?? [],
        topicFoldersLoading: foldersQuery.isLoading,
        ensureContainer,
        createFolder,
        resolveTopic,
        renameFolder,
        deleteFolder,
        reconcileMissing,
        refresh: invalidate,
    };
}
