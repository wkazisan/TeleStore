import { useState, useCallback } from 'react';
import type { UpdateInstallPhase } from '../services/updateReliability';

interface UpdateState {
    checking: boolean;
    available: boolean;
    downloading: boolean;
    progress: number;
    error: string | null;
    version: string | null;
    phase: UpdateInstallPhase | null;
    managedByPackageManager: boolean;
}

interface UpdateCheckResult {
    version: string | null;
    error: string | null;
}

interface UpdateInstallResult {
    error: string | null;
}

/**
 * TeleStore fork: the upstream auto-updater was removed, so this build never
 * contacts an update server. New versions arrive as a fresh installer
 * download. The hook keeps the same shape so the update banner and settings
 * stay inert instead of breaking.
 */
export function useUpdateCheck() {
    const [state, setState] = useState<UpdateState>({
        checking: false,
        available: false,
        downloading: false,
        progress: 0,
        error: null,
        version: null,
        phase: null,
        managedByPackageManager: false,
    });

    const checkForUpdates = useCallback((): Promise<UpdateCheckResult> => {
        return Promise.resolve({ version: null, error: null });
    }, []);

    const downloadAndInstall = useCallback((): Promise<UpdateInstallResult> => {
        return Promise.resolve({ error: null });
    }, []);

    const dismissUpdate = useCallback(() => {
        setState(s => ({ ...s, checking: false, available: false, version: null }));
    }, []);

    return {
        ...state,
        checkForUpdates,
        downloadAndInstall,
        dismissUpdate,
    };
}
