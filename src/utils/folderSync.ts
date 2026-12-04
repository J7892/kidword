import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { StoryRecord } from '../db/storiesDb';
import {
  getParentPin,
  loadWhatsAppContacts,
  type KidWordBackup,
  type WhatsAppContact,
} from './parentSettings';
import { loadPersonalWords } from './spellSettings';

interface FsHandleDB extends DBSchema {
  handles: {
    key: string;
    value: FileSystemDirectoryHandle;
  };
}

const HANDLE_DB_NAME = 'kidword-fs-handles';
const HANDLE_STORE = 'handles';
const SYNC_DIR_KEY = 'sync-directory';
const SETTINGS_FILENAME = 'kidword-settings.json';
const STORY_FILE_PREFIX = 'story-';
const STORY_FILE_SUFFIX = '.json';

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
  return typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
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

export async function getSavedDirectoryHandle(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const db = await getHandleDb();
    return (await db.get(HANDLE_STORE, SYNC_DIR_KEY)) ?? null;
  } catch {
    return null;
  }
}

export async function saveDirectoryHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  const db = await getHandleDb();
  await db.put(HANDLE_STORE, handle, SYNC_DIR_KEY);
}

export async function clearSavedDirectoryHandle(): Promise<void> {
  try {
    const db = await getHandleDb();
    await db.delete(HANDLE_STORE, SYNC_DIR_KEY);
  } catch {
    // Ignore errors
  }
}

export async function queryDirectoryPermission(
  handle: FileSystemDirectoryHandle
): Promise<PermissionState> {
  try {
    return await handle.queryPermission({ mode: 'readwrite' });
  } catch {
    return 'denied';
  }
}

export async function requestDirectoryPermission(
  handle: FileSystemDirectoryHandle
): Promise<PermissionState> {
  try {
    return await handle.requestPermission({ mode: 'readwrite' });
  } catch {
    return 'denied';
  }
}

export async function pickSyncDirectory(): Promise<FileSystemDirectoryHandle> {
  if (!window.showDirectoryPicker) {
    throw new Error('Folder Auto-Save is not supported in this browser.');
  }
  const handle = await window.showDirectoryPicker({
    id: 'kidword-stories',
    mode: 'readwrite',
    startIn: 'documents',
  });
  await saveDirectoryHandle(handle);
  return handle;
}

async function writeJsonFile(
  dirHandle: FileSystemDirectoryHandle,
  filename: string,
  data: unknown
): Promise<void> {
  const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify(data, null, 2));
  await writable.close();
}

export function getCurrentSettingsSnapshot(): KidWordBackup['settings'] {
  return {
    parentPin: getParentPin(),
    whatsappContacts: loadWhatsAppContacts(),
    personalWords: loadPersonalWords(),
  };
}

export async function syncStoryToDirectory(
  dirHandle: FileSystemDirectoryHandle,
  story: StoryRecord
): Promise<void> {
  await writeJsonFile(dirHandle, `${STORY_FILE_PREFIX}${story.id}${STORY_FILE_SUFFIX}`, story);
}

export async function deleteStoryFromDirectory(
  dirHandle: FileSystemDirectoryHandle,
  storyId: string
): Promise<void> {
  try {
    await dirHandle.removeEntry(`${STORY_FILE_PREFIX}${storyId}${STORY_FILE_SUFFIX}`);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotFoundError') {
      return;
    }
    throw err;
  }
}

export async function syncSettingsToDirectory(
  dirHandle: FileSystemDirectoryHandle,
  settings: KidWordBackup['settings'] = getCurrentSettingsSnapshot()
): Promise<void> {
  await writeJsonFile(dirHandle, SETTINGS_FILENAME, settings);
}

export async function syncAllToDirectory(
  dirHandle: FileSystemDirectoryHandle,
  stories: StoryRecord[],
  settings: KidWordBackup['settings'] = getCurrentSettingsSnapshot()
): Promise<void> {
  for (const story of stories) {
    await syncStoryToDirectory(dirHandle, story);
  }
  await syncSettingsToDirectory(dirHandle, settings);
}

export async function readBackupFromDirectory(dirHandle: FileSystemDirectoryHandle): Promise<{
  stories: StoryRecord[];
  settings: KidWordBackup['settings'] | null;
}> {
  const stories: StoryRecord[] = [];
  let settings: KidWordBackup['settings'] | null = null;

  for await (const entry of dirHandle.values()) {
    if (entry.kind !== 'file') continue;
    if (entry.name.startsWith(STORY_FILE_PREFIX) && entry.name.endsWith(STORY_FILE_SUFFIX)) {
      try {
        const file = await (entry as FileSystemFileHandle).getFile();
        const parsed = JSON.parse(await file.text()) as Partial<StoryRecord>;
        if (
          parsed &&
          typeof parsed.id === 'string' &&
          typeof parsed.htmlContent === 'string'
        ) {
          stories.push({
            id: parsed.id,
            title: typeof parsed.title === 'string' ? parsed.title : '',
            icon: typeof parsed.icon === 'string' ? parsed.icon : '📝',
            htmlContent: parsed.htmlContent,
            plainText: typeof parsed.plainText === 'string' ? parsed.plainText : '',
            theme: 'warm-paper',
            fontFamily: typeof parsed.fontFamily === 'string' ? parsed.fontFamily : '"Lexend", sans-serif',
            createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : Date.now(),
            updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
          });
        }
      } catch {
        // Skip unreadable or malformed story file
      }
    } else if (entry.name === SETTINGS_FILENAME) {
      try {
        const file = await (entry as FileSystemFileHandle).getFile();
        const parsed = JSON.parse(await file.text()) as Partial<KidWordBackup['settings']>;
        if (parsed && typeof parsed === 'object') {
          settings = {
            parentPin:
              typeof parsed.parentPin === 'string' && /^\d{4}$/.test(parsed.parentPin)
                ? parsed.parentPin
                : '1234',
            whatsappContacts: Array.isArray(parsed.whatsappContacts)
              ? parsed.whatsappContacts.filter(
                  (c): c is WhatsAppContact =>
                    typeof c === 'object' &&
                    c !== null &&
                    typeof c.id === 'string' &&
                    typeof c.name === 'string' &&
                    typeof c.phone === 'string'
                )
              : [],
            personalWords: Array.isArray(parsed.personalWords)
              ? parsed.personalWords.filter((w): w is string => typeof w === 'string')
              : [],
          };
        }
      } catch {
        // Ignore malformed settings file
      }
    }
  }

  stories.sort((a, b) => b.updatedAt - a.updatedAt);
  return { stories, settings };
}
