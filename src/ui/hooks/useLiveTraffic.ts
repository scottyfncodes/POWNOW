import { useEffect, useState } from 'react';
import { resolveEnvironment } from '@/config/env';
import { liveTrafficAvailable } from '@/providers/live/liveTrafficCheck';

/** Whether to offer a live traffic check at all. False until the server says one could be answered. */
export function useLiveTraffic(): boolean {
  const { dataMode, proxyConfigured, trafficApiBaseUrl } = resolveEnvironment();
  const checkable = dataMode === 'live' && proxyConfigured;
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    if (!checkable) return;
    let current = true;
    void liveTrafficAvailable(trafficApiBaseUrl).then((answer) => {
      if (current) setAvailable(answer);
    });
    return () => {
      current = false;
    };
  }, [checkable, trafficApiBaseUrl]);
  return checkable && available;
}
