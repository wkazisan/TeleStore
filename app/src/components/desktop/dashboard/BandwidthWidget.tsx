import { BandwidthStats } from '../../../types';
import { formatBytes } from '../../../utils';

interface BandwidthWidgetProps {
    bandwidth: BandwidthStats | null;
}

/**
 * Weekly usage accounting only. This fork has no transfer quota, so there
 * is no limit bar or limit total — just how much went up and down this week.
 */
export function BandwidthWidget({ bandwidth }: BandwidthWidgetProps) {
    if (!bandwidth) return null;

    const totalBytes = bandwidth.up_bytes + bandwidth.down_bytes;

    return (
        <div className="mt-1.5 space-y-1 text-metadata text-app-text-secondary">
            <div className="flex justify-between">
                <span>Used this week:</span>
                <span>{formatBytes(totalBytes)}</span>
            </div>
        </div>
    );
}
