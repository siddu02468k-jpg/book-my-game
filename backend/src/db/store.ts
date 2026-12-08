import { IBookMyGameStore } from './types';
import { PostgresStore } from './postgresStore';
import { JsonStore } from './jsonStore';

let activeStore: IBookMyGameStore | null = null;
let initPromise: Promise<IBookMyGameStore> | null = null;

function createStoreInstance(): IBookMyGameStore {
  const databaseUrl = (process.env.DATABASE_URL || '').trim();
  if (databaseUrl) {
    console.log('🐘 [DB] Selecting PostgreSQL runtime store (DATABASE_URL configured).');
    return new PostgresStore(databaseUrl);
  }
  console.warn('📁 [DB] DATABASE_URL not set; using atomic local JSON store.');
  return new JsonStore();
}

export async function initializeStore(): Promise<IBookMyGameStore> {
  if (activeStore) return activeStore;
  if (!initPromise) {
    initPromise = (async () => {
      const candidate = createStoreInstance();
      await candidate.init();
      activeStore = candidate;
      return candidate;
    })();
  }
  return initPromise;
}

function getActiveStore(): IBookMyGameStore {
  if (!activeStore) {
    activeStore = createStoreInstance();
  }
  return activeStore;
}

export const store: IBookMyGameStore = new Proxy({} as IBookMyGameStore, {
  get(_target, prop: keyof IBookMyGameStore) {
    const impl = getActiveStore();
    const val = (impl as any)[prop];
    return typeof val === 'function' ? val.bind(impl) : val;
  },
});
