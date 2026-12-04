import { useCallback, useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { DOMParser as ProseMirrorDOMParser } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import Underline from '@tiptap/extension-underline';
import TextStyle from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import FontFamily from '@tiptap/extension-font-family';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Eye,
  Folder,
  FolderCheck,
  FolderSync,
  Settings,
  Sparkles,
  X,
} from 'lucide-react';
import { ParentSettingsModal } from './components/ParentSettingsModal';
import { SpellingDetectivePopover } from './components/SpellingDetectivePopover';
import { StoriesDrawer } from './components/StoriesDrawer';
import { StorySparkModal } from './components/StorySparkModal';
import { StoryTitleEditor } from './components/StoryTitleEditor';
import { Toolbar } from './components/Toolbar';
import { WhatsAppShareModal } from './components/WhatsAppShareModal';
import { FONTS, STORY_EMOJIS, type PageTheme } from './constants/editorConfig';
import {
  clearAllStories,
  createBlankStory,
  deleteStory,
  getAllStories,
  initActiveStory,
  saveStory,
  setActiveStoryId,
  type StoryRecord,
} from './db/storiesDb';
import { FontSize } from './extensions/FontSize';
import {
  SpellCheck,
  buildSpellDecorations,
  extractSpellBlocks,
  spellcheckPluginKey,
  type ClickedSpellError,
} from './extensions/SpellCheck';
import {
  loadWhatsAppContacts,
  saveWhatsAppContacts,
  type KidWordBackup,
  type WhatsAppContact,
} from './utils/parentSettings';
import { addPersonalWord, loadPersonalWords } from './utils/spellSettings';
import {
  clearSavedDirectoryHandle,
  deleteStoryFromDirectory,
  getSavedDirectoryHandle,
  isFileSystemAccessSupported,
  pickSyncDirectory,
  queryDirectoryPermission,
  readBackupFromDirectory,
  requestDirectoryPermission,
  requestPersistentStorage,
  syncAllToDirectory,
  syncSettingsToDirectory,
  syncStoryToDirectory,
} from './utils/folderSync';
import type {
  SpellTargetSurface,
  SpellWorkerRequest,
  SpellWorkerResponse,
} from './workers/spellcheck.worker';

type SaveStatus = 'idle' | 'saving' | 'saved';
export type FolderSyncStatus = 'unsupported' | 'unconfigured' | 'connected' | 'needs-permission';

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/**
 * Replaces the editor document with a fresh EditorState so Undo/Redo history
 * from a previous story never leaks into a newly opened or newly created story.
 */
function resetEditorContent(ed: Editor, htmlContent: string): void {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = htmlContent || '<p></p>';
  const doc = ProseMirrorDOMParser.fromSchema(ed.state.schema).parse(wrapper);
  const nextState = EditorState.create({
    doc,
    plugins: ed.state.plugins,
  });
  ed.view.updateState(nextState);
}

function computeWordDomRect(view: EditorView, from: number, to: number): DOMRect | null {
  try {
    const docSize = view.state.doc.content.size;
    const safeFrom = Math.max(0, Math.min(from, docSize));
    const safeTo = Math.max(safeFrom, Math.min(to, docSize));
    const start = view.coordsAtPos(safeFrom);
    const end = view.coordsAtPos(safeTo);
    const left = Math.min(start.left, end.left);
    const right = Math.max(start.right, end.right);
    const top = Math.min(start.top, end.top);
    const bottom = Math.max(start.bottom, end.bottom);
    return new DOMRect(left, top, Math.max(1, right - left), Math.max(1, bottom - top));
  } catch {
    return null;
  }
}

export function App() {
  const [stories, setStories] = useState<StoryRecord[]>([]);
  const [activeStory, setActiveStory] = useState<StoryRecord | null>(null);
  const [title, setTitle] = useState('');
  const [defaultFont, setDefaultFont] = useState(FONTS[0].value);
  const [theme, setTheme] = useState<PageTheme>('warm-paper');
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [isFocusMode, setIsFocusMode] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [clickedSpellError, setClickedSpellError] = useState<ClickedSpellError | null>(null);
  const [contacts, setContacts] = useState<WhatsAppContact[]>(() => loadWhatsAppContacts());
  const [isParentSettingsOpen, setIsParentSettingsOpen] = useState(false);
  const [isShareOpen, setIsShareOpen] = useState(false);
  const [isSparkOpen, setIsSparkOpen] = useState(false);
  const [pinnedIdea, setPinnedIdea] = useState<string | null>(null);
  const [ideaCollapsed, setIdeaCollapsed] = useState(false);
  const [wordCount, setWordCount] = useState(0);
  const [isBodyEmpty, setIsBodyEmpty] = useState(true);
  const [isPageEmojiOpen, setIsPageEmojiOpen] = useState(false);
  const [folderSyncStatus, setFolderSyncStatus] = useState<FolderSyncStatus>(() =>
    isFileSystemAccessSupported() ? 'unconfigured' : 'unsupported'
  );
  const [folderName, setFolderName] = useState<string | null>(null);
  const [isReconnectDismissed, setIsReconnectDismissed] = useState(false);

  const pageEmojiRef = useRef<HTMLDivElement | null>(null);
  const folderHandleRef = useRef<FileSystemDirectoryHandle | null>(null);
  const folderConnectedRef = useRef(false);
  const titleEditorRef = useRef<Editor | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const spellTimerRef = useRef<number | null>(null);
  const spellWorkerRef = useRef<Worker | null>(null);
  const spellWorkerReadyRef = useRef(false);
  const spellRequestSeqRef = useRef(0);
  const bodySpellReqIdRef = useRef(0);
  const titleSpellReqIdRef = useRef(0);
  const phoneticResolversRef = useRef(new Map<number, (candidates: string[]) => void>());
  const activeStoryRef = useRef<StoryRecord | null>(null);
  const skipNextSaveRef = useRef(true);
  const clickedSpellErrorRef = useRef<ClickedSpellError | null>(null);

  useEffect(() => {
    clickedSpellErrorRef.current = clickedSpellError;
  }, [clickedSpellError]);

  useEffect(() => {
    activeStoryRef.current = activeStory;
  }, [activeStory]);

  const latestRef = useRef({ title, theme, defaultFont });
  useEffect(() => {
    latestRef.current = { title, theme, defaultFont };
  }, [title, theme, defaultFont]);

  useEffect(() => {
    folderConnectedRef.current = folderSyncStatus === 'connected';
  }, [folderSyncStatus]);

  const syncStoryIfConnected = useCallback((story: StoryRecord) => {
    const handle = folderHandleRef.current;
    if (!handle || !folderConnectedRef.current) return;
    void syncStoryToDirectory(handle, story).catch(() => {
      folderConnectedRef.current = false;
      setFolderSyncStatus('needs-permission');
    });
  }, []);

  const syncSettingsIfConnected = useCallback(() => {
    const handle = folderHandleRef.current;
    if (!handle || !folderConnectedRef.current) return;
    void syncSettingsToDirectory(handle).catch(() => {
      folderConnectedRef.current = false;
      setFolderSyncStatus('needs-permission');
    });
  }, []);

  const performSave = useCallback(
    async (
      storyToSave: StoryRecord,
      nextTitle: string,
      nextHtml: string,
      nextPlain: string,
      nextTheme: PageTheme,
      nextFont: string
    ) => {
      const updated: StoryRecord = {
        ...storyToSave,
        title: nextTitle,
        htmlContent: nextHtml,
        plainText: nextPlain,
        theme: nextTheme,
        fontFamily: nextFont,
        updatedAt: Date.now(),
      };
      await saveStory(updated);
      syncStoryIfConnected(updated);
      if (activeStoryRef.current?.id === updated.id) {
        activeStoryRef.current = updated;
        setActiveStory(updated);
      }
      setStories((prev) => {
        const others = prev.filter((s) => s.id !== updated.id);
        return [updated, ...others];
      });
      setSaveStatus('saved');
    },
    [syncStoryIfConnected]
  );

  const scheduleSaveRef = useRef<() => void>(() => {});
  const scheduleSpellCheckRef = useRef<() => void>(() => {});

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        codeBlock: false,
        code: false,
        horizontalRule: false,
      }),
      Underline,
      TextStyle,
      Color,
      FontFamily,
      FontSize,
      SpellCheck.configure({
        surface: 'body',
        onWordClick: (err) => {
          setClickedSpellError(err);
        },
      }),
    ],
    content: '<p></p>',
    editorProps: {
      attributes: {
        spellcheck: 'false',
        'aria-label': 'Story writing area',
      },
    },
    onUpdate: ({ editor: currentEditor }) => {
      setWordCount(countWords(currentEditor.getText()));
      setIsBodyEmpty(currentEditor.isEmpty);
      scheduleSaveRef.current();
      scheduleSpellCheckRef.current();
    },
    onSelectionUpdate: () => {
      scheduleSpellCheckRef.current();
    },
    onBlur: () => {
      scheduleSpellCheckRef.current();
    },
  });

  const flushPendingSave = useCallback(async () => {
    const hasPendingTimer = saveTimerRef.current !== null;
    if (hasPendingTimer) {
      window.clearTimeout(saveTimerRef.current!);
      saveTimerRef.current = null;
    }
    const current = activeStoryRef.current;
    if (!current || !editor || editor.isDestroyed) return;

    const { title: t, theme: th, defaultFont: df } = latestRef.current;
    const currentHtml = editor.getHTML();
    const isDirty =
      hasPendingTimer ||
      current.title !== t ||
      current.htmlContent !== currentHtml ||
      current.fontFamily !== df;

    if (!isDirty) return;
    await performSave(current, t, currentHtml, editor.getText(), th, df);
  }, [editor, performSave]);

  const scheduleSave = useCallback(() => {
    if (skipNextSaveRef.current) return;
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
    }
    setSaveStatus('saving');
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      const current = activeStoryRef.current;
      if (!current || !editor) return;
      const { title: t, theme: th, defaultFont: df } = latestRef.current;
      void performSave(current, t, editor.getHTML(), editor.getText(), th, df);
    }, 500);
  }, [editor, performSave]);

  useEffect(() => {
    scheduleSaveRef.current = scheduleSave;
  }, [scheduleSave]);

  // Immediately flush save to IndexedDB when the tab hides or Chromebook lid closes
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        void flushPendingSave();
      }
    };
    const handlePageHide = () => {
      void flushPendingSave();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
    };
  }, [flushPendingSave]);

  // Keep Spelling Detective popover anchored to the word when scrolling or resizing
  useEffect(() => {
    if (!clickedSpellError) return;
    const activeId = clickedSpellError.id;
    const activeSurface = clickedSpellError.surface;

    const updateAnchor = () => {
      const curr = clickedSpellErrorRef.current;
      const targetEd = activeSurface === 'title' ? titleEditorRef.current : editor;
      if (!curr || curr.id !== activeId || !targetEd || targetEd.isDestroyed) return;
      const nextRect = computeWordDomRect(targetEd.view, curr.from, curr.to);
      if (nextRect) {
        setClickedSpellError((prev) =>
          prev && prev.id === activeId ? { ...prev, rect: nextRect } : prev
        );
      }
    };

    window.addEventListener('scroll', updateAnchor, true);
    window.addEventListener('resize', updateAnchor);
    return () => {
      window.removeEventListener('scroll', updateAnchor, true);
      window.removeEventListener('resize', updateAnchor);
    };
  }, [clickedSpellError?.id, clickedSpellError?.surface, editor]);

  const runSpellCheckForSurface = useCallback(
    (surface: SpellTargetSurface, targetEd: Editor | null) => {
      const worker = spellWorkerRef.current;
      if (!worker || !spellWorkerReadyRef.current || !targetEd || targetEd.isDestroyed) return;

      const cursorPos =
        targetEd.isFocused && targetEd.state.selection.empty
          ? targetEd.state.selection.from
          : undefined;
      const { blocks, cursorBlockPos, cursorOffsetInBlock } = extractSpellBlocks(
        targetEd.state.doc,
        cursorPos
      );
      const requestId = ++spellRequestSeqRef.current;
      if (surface === 'title') {
        titleSpellReqIdRef.current = requestId;
      } else {
        bodySpellReqIdRef.current = requestId;
      }

      const msg: SpellWorkerRequest = {
        type: 'check',
        requestId,
        surface,
        blocks,
        cursorBlockPos,
        cursorOffsetInBlock,
      };
      worker.postMessage(msg);
    },
    []
  );

  const runSpellCheckNow = useCallback(() => {
    runSpellCheckForSurface('body', editor);
    runSpellCheckForSurface('title', titleEditorRef.current);
  }, [editor, runSpellCheckForSurface]);

  const scheduleSpellCheck = useCallback(() => {
    if (spellTimerRef.current !== null) {
      window.clearTimeout(spellTimerRef.current);
    }
    spellTimerRef.current = window.setTimeout(() => {
      runSpellCheckNow();
    }, 180);
  }, [runSpellCheckNow]);

  useEffect(() => {
    scheduleSpellCheckRef.current = scheduleSpellCheck;
  }, [scheduleSpellCheck]);

  // Initialize Canadian English nspell Web Worker
  useEffect(() => {
    if (!editor) return;

    const worker = new Worker(new URL('./workers/spellcheck.worker.ts', import.meta.url), {
      type: 'module',
    });
    spellWorkerRef.current = worker;

    worker.onmessage = (event: MessageEvent<SpellWorkerResponse>) => {
      const data = event.data;
      if (data.type === 'ready') {
        spellWorkerReadyRef.current = true;
        runSpellCheckNow();
        return;
      }
      if (data.type === 'result') {
        if (data.surface === 'title') {
          if (data.requestId !== titleSpellReqIdRef.current) return;
          const tEd = titleEditorRef.current;
          if (!tEd || tEd.isDestroyed) return;
          const decorations = buildSpellDecorations(tEd.state.doc, data.errors);
          tEd.view.dispatch(tEd.state.tr.setMeta(spellcheckPluginKey, { decorations }));
          return;
        }

        if (data.requestId !== bodySpellReqIdRef.current) return;
        if (editor.isDestroyed) return;
        const decorations = buildSpellDecorations(editor.state.doc, data.errors);
        editor.view.dispatch(editor.state.tr.setMeta(spellcheckPluginKey, { decorations }));
        return;
      }
      if (data.type === 'phonetic-result') {
        const resolver = phoneticResolversRef.current.get(data.requestId);
        if (resolver) {
          phoneticResolversRef.current.delete(data.requestId);
          resolver(data.candidates);
        }
      }
    };

    const baseUrl = new URL('./', window.location.href).href;
    const initMsg: SpellWorkerRequest = {
      type: 'init',
      baseUrl,
      personalWords: loadPersonalWords(),
    };
    worker.postMessage(initMsg);

    return () => {
      spellWorkerReadyRef.current = false;
      spellWorkerRef.current = null;
      worker.terminate();
    };
  }, [editor, runSpellCheckNow]);

  // Request persistent IndexedDB storage and check saved auto-save folder handle on startup
  useEffect(() => {
    void requestPersistentStorage();
    if (!isFileSystemAccessSupported()) return;

    let cancelled = false;
    void getSavedDirectoryHandle().then(async (handle) => {
      if (cancelled || !handle) return;
      folderHandleRef.current = handle;
      setFolderName(handle.name);
      const perm = await queryDirectoryPermission(handle);
      if (cancelled) return;
      if (perm === 'granted') {
        folderConnectedRef.current = true;
        setFolderSyncStatus('connected');
      } else {
        folderConnectedRef.current = false;
        setFolderSyncStatus('needs-permission');
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  // Initialize IndexedDB stories once editor is ready
  useEffect(() => {
    if (!editor) return;
    let cancelled = false;

    void initActiveStory().then(({ active, stories: all }) => {
      if (cancelled) return;
      skipNextSaveRef.current = true;
      setStories(all);
      setActiveStory(active);
      setTitle(active.title);
      setTheme('warm-paper');
      setDefaultFont(active.fontFamily || FONTS[0].value);
      resetEditorContent(editor, active.htmlContent || '<p></p>');
      setWordCount(countWords(editor.getText()));
      setIsBodyEmpty(editor.isEmpty);
      setSaveStatus('saved');
      requestAnimationFrame(() => {
        skipNextSaveRef.current = false;
        runSpellCheckNow();
      });
    });

    return () => {
      cancelled = true;
    };
  }, [editor, runSpellCheckNow]);

  // Trigger 500ms debounced save when title, theme, or defaultFont change
  useEffect(() => {
    if (!activeStoryRef.current || !editor) return;
    scheduleSave();
  }, [title, theme, defaultFont, editor, scheduleSave]);

  // Cleanup timers & speech on unmount
  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
      if (spellTimerRef.current !== null) {
        window.clearTimeout(spellTimerRef.current);
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  // Apply theme to document root & PWA theme-color meta tag
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    const themeColorMeta = document.querySelector('meta[name="theme-color"]');
    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', '#FBF7EE');
    }
  }, [theme]);

  // Sync browser Fullscreen API state
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  // Close inline title emoji picker on outside click or Escape
  useEffect(() => {
    if (!isPageEmojiOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (pageEmojiRef.current && !pageEmojiRef.current.contains(e.target as Node)) {
        setIsPageEmojiOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsPageEmojiOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPageEmojiOpen]);

  const handleInsertStoryIdea = useCallback(
    (promptText: string) => {
      setPinnedIdea(promptText);
      setIdeaCollapsed(false);
      editor?.commands.focus();
    },
    [editor]
  );

  const loadStoryIntoEditor = useCallback(
    (story: StoryRecord) => {
      if (!editor) return;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      skipNextSaveRef.current = true;
      activeStoryRef.current = story;
      setActiveStory(story);
      setActiveStoryId(story.id);
      setTitle(story.title);
      setTheme('warm-paper');
      setDefaultFont(story.fontFamily || FONTS[0].value);
      resetEditorContent(editor, story.htmlContent || '<p></p>');
      setWordCount(countWords(editor.getText()));
      setIsBodyEmpty(editor.isEmpty);
      setSaveStatus('saved');
      setClickedSpellError(null);
      setIsPageEmojiOpen(false);
      requestAnimationFrame(() => {
        skipNextSaveRef.current = false;
        runSpellCheckNow();
      });
    },
    [editor, runSpellCheckNow]
  );

  const handleSelectStory = useCallback(
    async (story: StoryRecord) => {
      await flushPendingSave();
      loadStoryIntoEditor(story);
    },
    [flushPendingSave, loadStoryIntoEditor]
  );

  const handleOpenStories = useCallback(async () => {
    await flushPendingSave();
    setIsDrawerOpen(true);
  }, [flushPendingSave]);

  const handleOpenParentSettings = useCallback(async () => {
    await flushPendingSave();
    setIsParentSettingsOpen(true);
  }, [flushPendingSave]);

  const handleAddPersonalWord = useCallback(
    (word: string) => {
      addPersonalWord(word);
      syncSettingsIfConnected();
      const worker = spellWorkerRef.current;
      if (worker) {
        const msg: SpellWorkerRequest = { type: 'add-word', word };
        worker.postMessage(msg);
      }
      runSpellCheckNow();
    },
    [runSpellCheckNow, syncSettingsIfConnected]
  );

  const handleReplaceSpellWord = useCallback(
    (err: ClickedSpellError, replacement: string) => {
      const targetEd = err.surface === 'title' ? titleEditorRef.current : editor;
      if (!targetEd || targetEd.isDestroyed) {
        setClickedSpellError(null);
        return;
      }

      const { state, view } = targetEd;
      const docSize = state.doc.content.size;
      const safeFrom = Math.max(0, Math.min(err.from, docSize));
      const safeTo = Math.max(safeFrom, Math.min(err.to, docSize));
      const marks =
        safeFrom < safeTo
          ? state.doc.resolve(Math.min(safeFrom + 1, safeTo)).marks()
          : state.doc.resolve(safeFrom).marks();

      const textNode = state.schema.text(replacement, marks);
      const tr = state.tr.replaceWith(safeFrom, safeTo, textNode);
      view.dispatch(tr);

      setClickedSpellError(null);
      targetEd.commands.focus(safeFrom + replacement.length);
      runSpellCheckNow();
    },
    [editor, runSpellCheckNow]
  );

  const handleRequestPhoneticLookup = useCallback(
    (word: string, exclude?: string): Promise<string[]> => {
      const worker = spellWorkerRef.current;
      if (!worker || !spellWorkerReadyRef.current) {
        return Promise.resolve([]);
      }
      const requestId = ++spellRequestSeqRef.current;
      return new Promise((resolve) => {
        phoneticResolversRef.current.set(requestId, resolve);
        const msg: SpellWorkerRequest = {
          type: 'phonetic-lookup',
          requestId,
          word,
          exclude,
        };
        worker.postMessage(msg);
      });
    },
    []
  );

  const reloadWorkerPersonalWords = useCallback((words: string[]) => {
    const worker = spellWorkerRef.current;
    if (!worker) return;
    spellWorkerReadyRef.current = false;
    const baseUrl = new URL('./', window.location.href).href;
    const msg: SpellWorkerRequest = {
      type: 'init',
      baseUrl,
      personalWords: words,
    };
    worker.postMessage(msg);
  }, []);

  const handleContactsChange = useCallback(
    (next: WhatsAppContact[]) => {
      setContacts(next);
      saveWhatsAppContacts(next);
      syncSettingsIfConnected();
    },
    [syncSettingsIfConnected]
  );

  const handleConnectFolder = useCallback(async () => {
    const handle = await pickSyncDirectory();
    folderHandleRef.current = handle;
    folderConnectedRef.current = true;
    setFolderName(handle.name);
    setFolderSyncStatus('connected');
    setIsReconnectDismissed(false);
    const all = await getAllStories();
    await syncAllToDirectory(handle, all);
  }, []);

  const handleReconnectFolder = useCallback(async (): Promise<boolean> => {
    const handle = folderHandleRef.current ?? (await getSavedDirectoryHandle());
    if (!handle) {
      setFolderSyncStatus('unconfigured');
      return false;
    }
    const perm = await requestDirectoryPermission(handle);
    if (perm === 'granted') {
      folderHandleRef.current = handle;
      folderConnectedRef.current = true;
      setFolderName(handle.name);
      setFolderSyncStatus('connected');
      setIsReconnectDismissed(false);
      const all = await getAllStories();
      await syncAllToDirectory(handle, all);
      return true;
    }
    return false;
  }, []);

  const handleDisconnectFolder = useCallback(async () => {
    await clearSavedDirectoryHandle();
    folderHandleRef.current = null;
    folderConnectedRef.current = false;
    setFolderName(null);
    setFolderSyncStatus(isFileSystemAccessSupported() ? 'unconfigured' : 'unsupported');
  }, []);

  const handleImportFromFolder = useCallback(async (): Promise<number> => {
    const handle = folderHandleRef.current;
    if (!handle) return 0;
    const perm = await queryDirectoryPermission(handle);
    if (perm !== 'granted') {
      const req = await requestDirectoryPermission(handle);
      if (req !== 'granted') return 0;
    }
    const { stories: folderStories, settings } = await readBackupFromDirectory(handle);
    if (folderStories.length === 0 && !settings) return 0;
    if (folderStories.length > 0) {
      await clearAllStories();
      for (const story of folderStories) {
        await saveStory({ ...story, theme: 'warm-paper' });
      }
      const all = await getAllStories();
      setStories(all);
      if (all[0]) {
        loadStoryIntoEditor(all[0]);
      }
    }
    if (settings) {
      setContacts(settings.whatsappContacts);
      saveWhatsAppContacts(settings.whatsappContacts);
      reloadWorkerPersonalWords(settings.personalWords);
    }
    return folderStories.length;
  }, [loadStoryIntoEditor, reloadWorkerPersonalWords]);

  const handleRestoreBackup = useCallback(
    async (backup: KidWordBackup) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (backup.stories.length > 0) {
        await clearAllStories();
        for (const story of backup.stories) {
          await saveStory({ ...story, theme: 'warm-paper' });
        }
      }
      let all = await getAllStories();
      if (all.length === 0) {
        const fresh = createBlankStory('warm-paper', FONTS[0].value);
        await saveStory(fresh);
        all = [fresh];
      }
      setStories(all);
      setContacts(backup.settings.whatsappContacts);
      reloadWorkerPersonalWords(backup.settings.personalWords);
      loadStoryIntoEditor(all[0]);
      if (folderHandleRef.current && folderConnectedRef.current) {
        void syncAllToDirectory(folderHandleRef.current, all, backup.settings).catch(() => {
          folderConnectedRef.current = false;
          setFolderSyncStatus('needs-permission');
        });
      }
    },
    [loadStoryIntoEditor, reloadWorkerPersonalWords]
  );

  const handleCreateStory = async () => {
    await flushPendingSave();
    const fresh = createBlankStory(theme, defaultFont);
    await saveStory(fresh);
    syncStoryIfConnected(fresh);
    const updatedList = await getAllStories();
    setStories(updatedList);
    loadStoryIntoEditor(fresh);
  };

  const handleUpdateStoryIcon = async (storyId: string, icon: string) => {
    await flushPendingSave();
    const all = await getAllStories();
    const target = all.find((s) => s.id === storyId);
    if (!target) return;
    const updated: StoryRecord = { ...target, icon };
    await saveStory(updated);
    syncStoryIfConnected(updated);
    setStories(all.map((s) => (s.id === storyId ? updated : s)));
    if (activeStoryRef.current?.id === storyId) {
      activeStoryRef.current = updated;
      setActiveStory(updated);
    }
  };

  const handleDeleteStory = async (storyId: string) => {
    if (activeStoryRef.current?.id !== storyId) {
      await flushPendingSave();
    } else if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    await deleteStory(storyId);
    if (folderHandleRef.current && folderConnectedRef.current) {
      void deleteStoryFromDirectory(folderHandleRef.current, storyId).catch(() => {
        folderConnectedRef.current = false;
        setFolderSyncStatus('needs-permission');
      });
    }
    let remaining = await getAllStories();
    if (remaining.length === 0) {
      const fresh = createBlankStory(theme, defaultFont);
      await saveStory(fresh);
      syncStoryIfConnected(fresh);
      remaining = [fresh];
    }
    setStories(remaining);
    if (activeStoryRef.current?.id === storyId) {
      loadStoryIntoEditor(remaining[0]);
    }
  };

  const handleTitleEditorReady = useCallback(
    (instance: Editor | null) => {
      titleEditorRef.current = instance;
      if (instance) {
        runSpellCheckForSurface('title', instance);
      }
    },
    [runSpellCheckForSurface]
  );

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore if fullscreen is blocked by browser policy
    }
  };

  return (
    <div className="min-h-screen flex flex-col">
      {!isFocusMode ? (
        <Toolbar
          editor={editor}
          defaultFont={defaultFont}
          onDefaultFontChange={setDefaultFont}
          onOpenStories={() => void handleOpenStories()}
          onCreateStory={() => void handleCreateStory()}
          onOpenStorySpark={() => setIsSparkOpen(true)}
          onOpenShare={() => setIsShareOpen(true)}
          onEnableFocusMode={() => setIsFocusMode(true)}
          isFullscreen={isFullscreen}
          onToggleFullscreen={toggleFullscreen}
        />
      ) : (
        <button
          type="button"
          onClick={() => setIsFocusMode(false)}
          aria-label="Show writing tools"
          title="Show Tools"
          style={{
            backgroundColor: 'var(--toolbar-bg)',
            borderColor: 'var(--toolbar-border)',
            color: 'var(--ink)',
          }}
          className="no-print fixed top-4 right-4 z-40 flex h-10 cursor-pointer items-center gap-2 rounded-full border px-4 text-sm font-semibold shadow-md backdrop-blur-md transition hover:scale-105"
        >
          <Eye className="h-4 w-4" aria-hidden="true" />
          <span>Show Tools</span>
        </button>
      )}

      {/* Centered, generous writing canvas */}
      <main className="flex-1 px-3 py-6 sm:px-6 sm:py-10">
        {/* 1-Click Folder Auto-Save Reconnect Banner */}
        {folderSyncStatus === 'needs-permission' && !isReconnectDismissed && (
          <div
            style={{
              backgroundColor: 'var(--toolbar-bg)',
              borderColor: 'var(--toolbar-border)',
              color: 'var(--ink)',
            }}
            className="no-print mx-auto mb-4 flex w-full max-w-[780px] flex-wrap items-center justify-between gap-2 rounded-2xl border px-4 py-2.5 shadow-sm backdrop-blur-sm"
          >
            <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
              <FolderSync className="h-4 w-4 shrink-0 text-blue-600" aria-hidden="true" />
              <span className="truncate">
                Tap once to keep auto-saving stories to <strong>{folderName || 'your folder'}</strong>.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleReconnectFolder()}
                className="cursor-pointer rounded-xl bg-blue-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-blue-700"
              >
                Reconnect Folder
              </button>
              <button
                type="button"
                onClick={() => setIsReconnectDismissed(true)}
                aria-label="Dismiss reconnect banner"
                style={{ color: 'var(--ink-muted)' }}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition hover:bg-black/10"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {/* Collapsible Pinned Story Idea Banner */}
        {pinnedIdea && (
          <div
            style={{
              backgroundColor: 'var(--toolbar-bg)',
              borderColor: 'var(--toolbar-border)',
              color: 'var(--ink)',
            }}
            className="no-print mx-auto mb-4 w-full max-w-[780px] rounded-2xl border px-4 py-2.5 shadow-sm backdrop-blur-sm"
          >
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setIdeaCollapsed((prev) => !prev)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm font-bold"
              >
                <Sparkles className="h-4 w-4 shrink-0 text-amber-500" aria-hidden="true" />
                <span>Story Idea</span>
                {ideaCollapsed ? (
                  <ChevronDown className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
                ) : (
                  <ChevronUp className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setPinnedIdea(null)}
                aria-label="Dismiss story idea"
                style={{ color: 'var(--ink-muted)' }}
                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition hover:bg-black/10"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            {!ideaCollapsed && (
              <p className="mt-1.5 text-sm font-medium" style={{ color: 'var(--ink-muted)' }}>
                “{pinnedIdea}”
              </p>
            )}
          </div>
        )}

        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              editor?.commands.focus('end');
            }
          }}
          style={{ fontFamily: defaultFont }}
          className="paper-surface mx-auto min-h-[78vh] w-full max-w-[780px] cursor-text rounded-2xl px-6 py-8 sm:px-14 sm:py-12"
        >
          {/* Editable Story Icon + Auto-Wrapping Spellchecked Story Title (screen) */}
          <div className="no-print mb-6 flex items-start gap-3">
            <div ref={pageEmojiRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setIsPageEmojiOpen((prev) => !prev)}
                aria-label="Choose story icon"
                aria-expanded={isPageEmojiOpen}
                title="Pick a fun icon for your story"
                style={{ backgroundColor: 'var(--control-bg)' }}
                className="flex h-11 w-11 cursor-pointer items-center justify-center rounded-2xl text-2xl shadow-xs transition hover:scale-105"
              >
                {activeStory?.icon || '📝'}
              </button>

              {isPageEmojiOpen && activeStory && (
                <div
                  role="group"
                  aria-label="Choose a story icon"
                  style={{
                    backgroundColor: 'var(--page-bg)',
                    borderColor: 'var(--toolbar-border)',
                  }}
                  className="absolute top-13 left-0 z-30 grid w-64 grid-cols-6 gap-1.5 rounded-2xl border-2 p-2.5 shadow-xl"
                >
                  {STORY_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => {
                        void handleUpdateStoryIcon(activeStory.id, emoji);
                        setIsPageEmojiOpen(false);
                      }}
                      aria-label={`Use ${emoji} icon`}
                      className={`flex h-9 cursor-pointer items-center justify-center rounded-xl text-xl transition hover:scale-110 ${
                        activeStory.icon === emoji ? 'bg-blue-500/20 ring-2 ring-blue-500' : ''
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <StoryTitleEditor
              value={title}
              onChange={setTitle}
              onFocusBody={() => editor?.commands.focus('start')}
              onWordClick={setClickedSpellError}
              onScheduleSpellCheck={scheduleSpellCheck}
              onEditorReady={handleTitleEditorReady}
            />
          </div>

          {/* Multi-line wrapping Story Title when printing (Ctrl+P) */}
          {title.trim() && (
            <h1 className="print-only mb-6 text-3xl font-bold leading-tight">
              {title.trim()}
            </h1>
          )}

          {/* Tiptap Writing Surface */}
          <div className={`kidword-editor ${isBodyEmpty ? 'is-body-empty' : ''}`}>
            <EditorContent editor={editor} />
          </div>
        </div>
      </main>

      {/* Subtle Word Count & Auto-Save Status Indicator */}
      <div
        aria-live="polite"
        style={{
          backgroundColor: 'var(--toolbar-bg)',
          borderColor: 'var(--toolbar-border)',
          color: 'var(--ink-muted)',
        }}
        className="no-print fixed right-4 bottom-4 z-20 flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold shadow-sm backdrop-blur-sm"
      >
        <span>
          {wordCount >= 100 ? '🏆 ' : wordCount >= 50 ? '✨ ' : ''}
          {wordCount} {wordCount === 1 ? 'word' : 'words'}
        </span>
        {saveStatus !== 'idle' && (
          <>
            <span aria-hidden="true">•</span>
            <span className="inline-flex items-center gap-1">
              {saveStatus === 'saved' && (
                <Check className="h-3.5 w-3.5 text-emerald-500 stroke-[2.5]" aria-hidden="true" />
              )}
              <span>{saveStatus === 'saving' ? 'Saving...' : 'Saved'}</span>
            </span>
          </>
        )}
        {folderSyncStatus !== 'unsupported' && (
          <>
            <span aria-hidden="true">•</span>
            <button
              type="button"
              onClick={() => {
                if (folderSyncStatus === 'needs-permission') {
                  void handleReconnectFolder();
                } else {
                  void handleOpenParentSettings();
                }
              }}
              aria-label={
                folderSyncStatus === 'connected'
                  ? `Auto-saving to folder ${folderName || ''}`
                  : folderSyncStatus === 'needs-permission'
                    ? `Reconnect folder ${folderName || ''}`
                    : 'External folder not connected'
              }
              title={
                folderSyncStatus === 'connected'
                  ? `Auto-saving to folder: ${folderName || 'Connected'}`
                  : folderSyncStatus === 'needs-permission'
                    ? `Folder "${folderName || ''}" needs permission — click to reconnect`
                    : 'External folder not connected (open Parent Settings to set up)'
              }
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full transition hover:bg-black/10"
            >
              {folderSyncStatus === 'connected' ? (
                <FolderCheck className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
              ) : folderSyncStatus === 'needs-permission' ? (
                <FolderSync className="h-3.5 w-3.5 text-amber-600" aria-hidden="true" />
              ) : (
                <Folder className="h-3.5 w-3.5 opacity-45" aria-hidden="true" />
              )}
            </button>
          </>
        )}
        <span aria-hidden="true">•</span>
        <button
          type="button"
          onClick={() => void handleOpenParentSettings()}
          aria-label="Parent Settings"
          title="Parent Settings"
          className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full opacity-70 transition hover:bg-black/10 hover:opacity-100"
        >
          <Settings className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Slide-over My Stories Drawer */}
      <StoriesDrawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        stories={stories}
        activeStoryId={activeStory?.id ?? ''}
        onSelectStory={(story) => void handleSelectStory(story)}
        onCreateStory={() => void handleCreateStory()}
        onUpdateStoryIcon={(id, icon) => void handleUpdateStoryIcon(id, icon)}
        onDeleteStory={(id) => void handleDeleteStory(id)}
        onOpenParentSettings={() => void handleOpenParentSettings()}
      />

      {/* Parent Settings Modal (4-digit PIN) */}
      <ParentSettingsModal
        isOpen={isParentSettingsOpen}
        onClose={() => setIsParentSettingsOpen(false)}
        stories={stories}
        contacts={contacts}
        onContactsChange={handleContactsChange}
        onPersonalWordsChanged={(words) => {
          reloadWorkerPersonalWords(words);
          syncSettingsIfConnected();
        }}
        onRestoreBackup={handleRestoreBackup}
        folderSyncStatus={folderSyncStatus}
        folderName={folderName}
        onConnectFolder={handleConnectFolder}
        onReconnectFolder={handleReconnectFolder}
        onDisconnectFolder={handleDisconnectFolder}
        onImportFromFolder={handleImportFromFolder}
        onSettingsChanged={syncSettingsIfConnected}
      />

      {/* WhatsApp Share Modal */}
      <WhatsAppShareModal
        isOpen={isShareOpen}
        onClose={() => setIsShareOpen(false)}
        title={title}
        plainText={editor?.getText() ?? ''}
        contacts={contacts}
      />

      {/* Spelling Detective Word Workbench Popover */}
      <SpellingDetectivePopover
        error={clickedSpellError}
        onClose={() => setClickedSpellError(null)}
        onReplaceWord={handleReplaceSpellWord}
        onAddPersonalWord={handleAddPersonalWord}
        onRequestPhoneticLookup={handleRequestPhoneticLookup}
      />

      {/* Story Spark Dice Modal */}
      <StorySparkModal
        isOpen={isSparkOpen}
        onClose={() => setIsSparkOpen(false)}
        onInsertIdea={handleInsertStoryIdea}
      />
    </div>
  );
}

export default App;
