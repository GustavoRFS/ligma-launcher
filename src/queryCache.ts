import { createMMKV } from 'react-native-mmkv';
import { QueryClient } from '@tanstack/react-query';
import { createSyncStoragePersister } from '@tanstack/query-sync-storage-persister';

const cacheStorage = createMMKV({ id: 'ligma-launcher-query-cache' });

export const queryCacheMaxAge = 7 * 24 * 60 * 60 * 1000;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      gcTime: queryCacheMaxAge,
      retry: 1,
    },
  },
});

export const queryPersister = createSyncStoragePersister({
  storage: {
    getItem: key => cacheStorage.getString(key) ?? null,
    setItem: (key, value) => cacheStorage.set(key, value),
    removeItem: key => cacheStorage.remove(key),
  },
});
