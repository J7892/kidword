import type { StoryRecord } from '../db/storiesDb';
import {
  loadPersonalWords,
  setPersonalWords,
} from './spellSettings';

export interface WhatsAppContact {
  id: string;
  name: string;
  phone: string; // International format without '+'
}

export interface KidWordBackup {
  version: number;
  exportedAt: string;
  stories: StoryRecord[];
  settings: {
    whatsappContacts: WhatsAppContact[];
    personalWords: string[];
  };
}

const CONTACTS_KEY = 'kidword-whatsapp-contacts';

export function normalizePhone(raw: string): string {
  return raw.replace(/\D/g, '');
}

export function loadWhatsAppContacts(): WhatsAppContact[] {
  try {
    const raw = localStorage.getItem(CONTACTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (c): c is WhatsAppContact =>
          typeof c === 'object' &&
          c !== null &&
          typeof c.id === 'string' &&
          typeof c.name === 'string' &&
          typeof c.phone === 'string'
      );
    }
  } catch {
    // Ignore storage errors
  }
  return [];
}

export function saveWhatsAppContacts(contacts: WhatsAppContact[]): void {
  try {
    localStorage.setItem(CONTACTS_KEY, JSON.stringify(contacts));
  } catch {
    // Ignore storage errors
  }
}

export function exportFullBackupJson(stories: StoryRecord[]): void {
  const backup: KidWordBackup = {
    version: 1,
    exportedAt: new Date().toISOString(),
    stories,
    settings: {
      whatsappContacts: loadWhatsAppContacts(),
      personalWords: loadPersonalWords(),
    },
  };

  const blob = new Blob([JSON.stringify(backup, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const dateStr = new Date().toISOString().slice(0, 10);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `kidword-backup-${dateStr}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function parseBackupJson(rawText: string): KidWordBackup {
  const parsed = JSON.parse(rawText) as Partial<KidWordBackup>;
  if (!parsed || !Array.isArray(parsed.stories)) {
    throw new Error('Invalid backup file: missing stories list.');
  }

  const validStories: StoryRecord[] = parsed.stories.filter(
    (s): s is StoryRecord =>
      typeof s === 'object' &&
      s !== null &&
      typeof s.id === 'string' &&
      typeof s.htmlContent === 'string'
  );

  const settings = parsed.settings ?? {
    whatsappContacts: [],
    personalWords: [],
  };

  return {
    version: typeof parsed.version === 'number' ? parsed.version : 1,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    stories: validStories,
    settings: {
      whatsappContacts: Array.isArray(settings.whatsappContacts)
        ? settings.whatsappContacts.filter(
            (c): c is WhatsAppContact =>
              typeof c === 'object' &&
              c !== null &&
              typeof c.id === 'string' &&
              typeof c.name === 'string' &&
              typeof c.phone === 'string'
          )
        : [],
      personalWords: Array.isArray(settings.personalWords)
        ? settings.personalWords.filter((w): w is string => typeof w === 'string')
        : [],
    },
  };
}

export function applyBackupSettings(settings: KidWordBackup['settings']): void {
  saveWhatsAppContacts(settings.whatsappContacts);
  setPersonalWords(settings.personalWords);
}
