import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { StoryRecord } from '../db/storiesDb';
import {
  loadWhatsAppContacts,
  parseBackupJson,
  type KidWordBackup,
} from './parentSettings';
import { loadPersonalWords } from './spellSettings';

interface FsHandleDB extends DBSchema {
  handles: {
    key: string;
    value: FileSystemFileHandle;
  };
}

const HANDLE_DB_NAME = 'kidword-fs-handles';
const HANDLE_STORE = 'handles';
const SYNC_FILE_KEY = 'sync-file';

let handleDbPromise: Promise<IDBPDatabase<FsHandleDB>> | null = null;

function getHandleDb(): Promise<IDBPDatabase<FsHandleDB>> {
  if (!handleDbPromise) {
    handleDbPromise = openDB<FsHandleDB>(HANDLE_DB_NAME, 1, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(HANDLE_STORE)) {
          db.createObjectStore(HANDLE_STORE);
        }
      },
    });
  }
  return handleDbPromise;
}

export function isFileSystemAccessSupported(): boolean {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

/**
 * Asks the browser for persistent storage so IndexedDB is not evicted under disk pressure.
 */
export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      return await navigator.storage.persist();
    }
  } catch {
    // Ignore storage API errors
  }
  return false;
}

export async function getSavedFileHandle(): Promise<FileSystemFileHandle | null> {
  try {
    const db = await getHandleDb();
    const raw = await db.get(HANDLE_STORE, SYNC_FILE_KEY);
    // Ignore any legacy directory handle that may have been stored before switching to single-file sync
    if (raw && raw.kind === 'file') {
      return raw;
    }
    return null;
  } catch {
    return null;
  }
}

export async function saveFileHandle(handle: FileSystemFileHandle): Promise<void> {
  const db = await getHandleDb();
  await db.put(HANDLE_STORE, handle, SYNC_FILE_KEY);
}

export async function clearSavedFileHandle(): Promise<void> {
  try {
    const db = await getHandleDb();
    await db.delete(HANDLE_STORE, SYNC_FILE_KEY);
  } catch {
    // Ignore errors
  }
}

export async function queryFilePermission(
  handle: FileSystemFileHandle
): Promise<PermissionState> {
  try {
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'denied';
  }
}

export async function requestFilePermission(
  handle: FileSystemFileHandle
): Promise<PermissionState> {
  try {
    return await handle.requestPermission({ mode: 'readwrite' });
  } catch {
    return 'denied';
  }
}

export async function pickSyncFile(): Promise<FileSystemFileHandle> {
  if (!window.showSaveFilePicker) {
    throw new Error('Auto-Save File is not supported in this browser.');
  }
  const handle = await window.showSaveFilePicker({
    id: 'kidword-library',
    suggestedName: 'kidword-stories.json',
    startIn: 'documents',
    types: [
      {
        description: 'Story Writer Library (.json)',
        accept: { 'application/json': ['.json'] },
      },
    ],
  });
  await saveFileHandle(handle);
  return handle;
}

export async function pickExistingSyncFile(): Promise<FileSystemFileHandle> {
  if (!window.showOpenFilePicker) {
    throw new Error('Opening an existing file is not supported in this browser.');
  }
  const [handle] = await window.showOpenFilePicker({
    id: 'kidword-library',
    multiple: false,
    startIn: 'documents',
    types: [
      {
        description: 'Story Writer Library (.json)',
        accept: { 'application/json': ['.json'] },
      },
    ],
  });
  if (!handle) {
    throw new Error('No file selected.');
  }
  const perm = await queryFilePermission(handle);
  if (perm !== 'granted') {
    const req = await requestFilePermission(handle);
    if (req !== 'granted') {
      throw new Error('Write permission is required to auto-save to this file.');
    }
  }
  await saveFileHandle(handle);
  return handle;
}

export function getCurrentSettingsSnapshot(): KidWordBackup['settings'] {
  return {
    whatsappContacts: loadWhatsAppContacts(),
    personalWords: loadPersonalWords(),
  };
}

export async function syncLibraryToFile(
  fileHandle: FileSystemFileHandle,
  stories: StoryRecord[],
  settings: KidWordBackup['settings'] = getCurrentSettingsSnapshot()
): Promise<void> {
  const backup: KidWordBackup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    stories,
    settings,
  };
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify(backup, null, 2));
  await writable.close();
}

export async function readLibraryFromFile(
  fileHandle: FileSystemFileHandle
): Promise<KidWordBackup> {
  const file = await fileHandle.getFile();
  const text = await file.text();
  return parseBackupJson(text);
}
