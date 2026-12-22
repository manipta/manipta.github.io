import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Dialog } from "@capacitor/dialog";
import { Preferences } from "@capacitor/preferences";
import { jsPDF } from "jspdf";
import { UndoRedoStack } from "../../interfaces/main-canvas/DrawingTool";
import { useDialogProvider } from "./DialogProvider";
import SaveDialog from "../../components/dialogs/SaveDialog";
import { useSettings } from "./SettingsProvider";
import { LocalStorageKeys } from "../../constants";
import { useColorPalette } from "../../components/color-picker/ColorPalette";
import { loadImage } from "../../components/main-canvas/DrawingCanvasService";
import {
  CanvasDocument,
  emptyStack,
  loadDocument,
  normalizeDocument,
  saveDocument,
} from "../canvasStorage";
import { savePdf } from "../pdfFile";

const MAX_UNDO_STEPS = 20;
const SAVE_DELAY_MS = 500;

type Setter<T> = React.Dispatch<React.SetStateAction<T>>;

interface CanvasDataContextValue {
  pages: string[];
  currentPage: number;
  undoRedoStack: UndoRedoStack[];
  isLoading: boolean;
  canvasRef: React.MutableRefObject<HTMLCanvasElement | null>;
  getCanvasContext: () => CanvasRenderingContext2D | null;

  strokeSize: number;
  eraserSize: number;
  isEraser: boolean;
  toggleTool: () => void;
  handleSizeChange: (e: { target: { value: number | string } }) => void;

  showPreview: boolean;
  setShowPreview: Setter<boolean>;
  showMainMenu: boolean;
  setShowMainMenu: Setter<boolean>;
  showImageMenu: boolean;
  setShowImageMenu: Setter<boolean>;

  /** False while a page is being swapped; drawing then would hit the wrong page. */
  canDraw: () => boolean;
  /** Records what is on the canvas now as one undoable step. */
  commitCanvas: () => void;
  redrawPage: () => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  clearPage: () => Promise<void>;
  addPage: () => Promise<void>;
  switchPage: (index: number) => Promise<void>;
  deletePage: (index: number) => Promise<void>;
  resetDocument: () => Promise<void>;
  exportToPDF: () => void;
}

const CanvasDataContext = createContext<CanvasDataContextValue | null>(null);

const blankDocument = (): CanvasDocument => ({
  pages: [""],
  stacks: [emptyStack()],
  currentPage: 0,
});

const replaceAt = <T,>(list: T[], index: number, value: T): T[] =>
  list.map((item, i) => (i === index ? value : item));

/** Data written by versions that kept everything in Preferences. */
const loadLegacyDocument = async (): Promise<CanvasDocument | null> => {
  const [pages, stacks, page] = await Promise.all(
    [
      LocalStorageKeys.CANVAS_DATA,
      LocalStorageKeys.UNDO_REDO_STACK,
      LocalStorageKeys.CURRENT_PAGE,
    ].map(async (key) => (await Preferences.get({ key })).value),
  );
  if (!pages) return null;
  return normalizeDocument({
    pages: JSON.parse(pages),
    stacks: stacks ? JSON.parse(stacks) : [],
    currentPage: page ? parseInt(page, 10) : 0,
  });
};

const readSetting = async <T,>(key: string): Promise<T | null> => {
  const { value } = await Preferences.get({ key });
  if (!value) return null;
  try {
    return JSON.parse(value) as T;
  } catch {
    return null; // One corrupt setting must not block the rest
  }
};

/**
 * Owns the drawing. With `persist={false}` the drawing lives only in memory, which keeps
 * multiplayer rounds from touching the pages saved in Solo mode.
 */
const CanvasDataProvider = ({
  children,
  persist = true,
}: {
  children: ReactNode;
  persist?: boolean;
}) => {
  const { openDialog } = useDialogProvider();
  const {
    defaultSavePath,
    setDefaultSavePath,
    boardConfig,
    setBoardConfig,
    chalkAnimation,
    setChalkAnimation,
    chalkEffect,
    setChalkEffect,
  } = useSettings();
  const { favouriteColorsList, setFavouriteColorsList } = useColorPalette();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [doc, setDoc] = useState<CanvasDocument>(blankDocument);
  const [strokeSize, setStrokeSize] = useState(8);
  const [eraserSize, setEraserSize] = useState(80);
  const [isEraser, setIsEraser] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [showMainMenu, setShowMainMenu] = useState(false);
  const [showImageMenu, setShowImageMenu] = useState(false);
  const [isLoading, setLoading] = useState(persist);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  // docRef is the source of truth; state mirrors it for rendering
  const docRef = useRef(doc);
  const savedRef = useRef<CanvasDocument | null>(null);
  const canSaveRef = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const queue = useRef<Promise<void>>(Promise.resolve());
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const pageOps = useRef(0);

  const getCanvasContext = useCallback(
    () => canvasRef.current?.getContext("2d") ?? null,
    [],
  );

  const saveNow = useCallback(() => {
    clearTimeout(saveTimer.current);
    saveQueue.current = saveQueue.current.then(async () => {
      const next = docRef.current;
      if (!canSaveRef.current || next === savedRef.current) return;
      try {
        await saveDocument(next, savedRef.current);
        savedRef.current = next;
      } catch (e) {
        console.error("Error saving drawing", e);
      }
    });
    return saveQueue.current;
  }, []);

  const updateDoc = useCallback(
    (next: CanvasDocument) => {
      docRef.current = next;
      setDoc(next);
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(saveNow, SAVE_DELAY_MS);
    },
    [saveNow],
  );

  /** Runs tasks strictly one after another, so none sees a half-finished change. */
  const enqueue = useCallback((task: () => Promise<void> | void) => {
    queue.current = queue.current.then(task).catch((e) => {
      console.error("Canvas operation failed", e);
    });
    return queue.current;
  }, []);

  const drawCurrentPage = useCallback(async () => {
    const { pages, currentPage } = docRef.current;
    const snapshot = pages[currentPage];
    const image = snapshot ? await loadImage(snapshot) : null;
    const canvas = canvasRef.current;
    const ctx = getCanvasContext();
    if (!canvas || !ctx) return;

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (image) {
      // Fit the page if it was drawn on another screen size or orientation
      const scale = Math.min(
        canvas.width / image.width,
        canvas.height / image.height,
      );
      const width = image.width * scale;
      const height = image.height * scale;
      ctx.drawImage(
        image,
        (canvas.width - width) / 2,
        (canvas.height - height) / 2,
        width,
        height,
      );
    }
    ctx.restore();
  }, [getCanvasContext]);

  /** Applies a change that alters what the canvas shows, blocking drawing meanwhile. */
  const changePage = useCallback(
    (change: (current: CanvasDocument) => CanvasDocument) => {
      pageOps.current++;
      return enqueue(async () => {
        try {
          const next = change(docRef.current);
          if (next !== docRef.current) updateDoc(next);
          await drawCurrentPage();
        } finally {
          pageOps.current--;
        }
      });
    },
    [drawCurrentPage, enqueue, updateDoc],
  );

  const pushSnapshot = useCallback(
    (current: CanvasDocument, snapshot: string): CanvasDocument => {
      const { pages, stacks, currentPage } = current;
      if (pages[currentPage] === snapshot) return current;
      return {
        ...current,
        pages: replaceAt(pages, currentPage, snapshot),
        stacks: replaceAt(stacks, currentPage, {
          undoStack: [
            ...stacks[currentPage].undoStack,
            pages[currentPage],
          ].slice(-MAX_UNDO_STEPS),
          redoStack: [],
        }),
      };
    },
    [],
  );

  const actions = useMemo(() => {
    const step = (from: "undoStack" | "redoStack") =>
      changePage((current) => {
        const { pages, stacks, currentPage } = current;
        const to = from === "undoStack" ? "redoStack" : "undoStack";
        const source = stacks[currentPage][from];
        if (source.length === 0) return current;
        return {
          ...current,
          pages: replaceAt(pages, currentPage, source[source.length - 1]),
          stacks: replaceAt(stacks, currentPage, {
            ...stacks[currentPage],
            [from]: source.slice(0, -1),
            [to]: [...stacks[currentPage][to], pages[currentPage]],
          }),
        };
      });

    return {
      canDraw: () => pageOps.current === 0,
      commitCanvas: () => {
        if (!canvasRef.current) return;
        // toBlob would avoid blocking, but browsers can delay it by a second
        const snapshot = canvasRef.current.toDataURL();
        enqueue(() => updateDoc(pushSnapshot(docRef.current, snapshot)));
      },
      redrawPage: () => changePage((current) => current),
      undo: () => step("undoStack"),
      redo: () => step("redoStack"),
      clearPage: () => changePage((current) => pushSnapshot(current, "")),
      addPage: () =>
        changePage(({ pages, stacks }) => ({
          pages: [...pages, ""],
          stacks: [...stacks, emptyStack()],
          currentPage: pages.length,
        })),
      switchPage: (index: number) =>
        changePage((current) =>
          index === current.currentPage || !(index in current.pages)
            ? current
            : { ...current, currentPage: index },
        ),
      deletePage: (index: number) =>
        changePage((current) => {
          if (current.pages.length === 1) return current;
          return normalizeDocument({
            pages: current.pages.filter((_, i) => i !== index),
            stacks: current.stacks.filter((_, i) => i !== index),
            currentPage:
              index < current.currentPage
                ? current.currentPage - 1
                : current.currentPage,
          });
        }),
      resetDocument: () => changePage(blankDocument),
    };
  }, [changePage, enqueue, pushSnapshot, updateDoc]);

  // Load the saved drawing and settings
  useEffect(() => {
    if (!persist) return;
    let cancelled = false;

    const loadDrawing = async () => {
      let loaded = await loadDocument();
      if (loaded) {
        savedRef.current = loaded;
      } else {
        loaded = await loadLegacyDocument();
        if (loaded) {
          await saveDocument(loaded, null);
          savedRef.current = loaded;
          await Preferences.remove({ key: LocalStorageKeys.CANVAS_DATA });
          await Preferences.remove({ key: LocalStorageKeys.UNDO_REDO_STACK });
        }
      }
      if (cancelled) return;
      if (loaded) {
        docRef.current = loaded;
        setDoc(loaded);
      }
      canSaveRef.current = true;
      await drawCurrentPage();
    };

    const loadSettings = async () => {
      const [path, stroke, eraser, palette, board, chalk] = await Promise.all([
        readSetting<string>(LocalStorageKeys.DEFAULT_SAVE_PATH),
        readSetting<number | string>(LocalStorageKeys.STROKE_SIZE),
        readSetting<number | string>(LocalStorageKeys.ERASER_SIZE),
        readSetting<string[]>(LocalStorageKeys.COLOR_PALETTE),
        readSetting<typeof boardConfig>(LocalStorageKeys.BOARD_CONFIG),
        readSetting<{ chalkEffect: boolean; chalkAnimation: boolean }>(
          LocalStorageKeys.CHALK_EFFECT_AND_ANIMATION,
        ),
      ]);
      if (cancelled) return;
      if (path) setDefaultSavePath(path);
      if (Number(stroke) > 0) setStrokeSize(Number(stroke));
      if (Number(eraser) > 0) setEraserSize(Number(eraser));
      if (Array.isArray(palette) && palette.length > 0)
        setFavouriteColorsList(palette);
      if (board?.board) setBoardConfig(board);
      if (chalk) {
        setChalkEffect(chalk.chalkEffect);
        setChalkAnimation(chalk.chalkAnimation);
      }
      setSettingsLoaded(true);
    };

    loadSettings().catch((e) => console.error("Error loading settings", e));
    enqueue(async () => {
      try {
        await loadDrawing();
      } catch (e) {
        // Saving stays off here so a failed read can never overwrite good data
        console.error("Error loading drawing", e);
        if (!cancelled)
          Dialog.alert({
            title: "Saved drawings unavailable",
            message:
              "Your saved pages could not be opened, so changes will not be saved this time. Restart the app to try again.",
          });
      } finally {
        if (!cancelled) setLoading(false);
      }
    });

    return () => {
      cancelled = true;
    };
    // Runs once: setters and helpers are stable
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Android can kill a backgrounded app without warning, so save on the way out
  useEffect(() => {
    if (!persist) return;
    const flush = () => {
      if (document.visibilityState === "hidden") queue.current.then(saveNow);
    };
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", saveNow);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", saveNow);
    };
  }, [persist, saveNow]);

  useEffect(() => {
    if (!settingsLoaded) return;
    const timer = setTimeout(() => {
      const settings: [string, unknown][] = [
        [LocalStorageKeys.DEFAULT_SAVE_PATH, defaultSavePath],
        [LocalStorageKeys.STROKE_SIZE, strokeSize],
        [LocalStorageKeys.ERASER_SIZE, eraserSize],
        [LocalStorageKeys.COLOR_PALETTE, favouriteColorsList],
        [LocalStorageKeys.BOARD_CONFIG, boardConfig],
        [
          LocalStorageKeys.CHALK_EFFECT_AND_ANIMATION,
          { chalkEffect, chalkAnimation },
        ],
      ];
      Promise.all(
        settings.map(([key, value]) =>
          Preferences.set({ key, value: JSON.stringify(value) }),
        ),
      ).catch((e) => console.error("Error saving settings", e));
    }, 300);
    return () => clearTimeout(timer);
  }, [
    settingsLoaded,
    defaultSavePath,
    strokeSize,
    eraserSize,
    favouriteColorsList,
    boardConfig,
    chalkEffect,
    chalkAnimation,
  ]);

  const handleSizeChange: CanvasDataContextValue["handleSizeChange"] = (e) => {
    const size = Number(e.target.value);
    if (isEraser) setEraserSize(size * 10);
    else setStrokeSize(size);
  };

  const createPdf = async (bgColor: string, fileName: string) => {
    await queue.current; // Include a stroke that is still being recorded
    const pdf = new jsPDF("p", "mm", "a4");
    const pageWidth = 210;
    const pageHeight = 297;

    for (const [index, page] of docRef.current.pages.entries()) {
      if (index > 0) pdf.addPage();
      pdf.setFillColor(bgColor);
      pdf.rect(0, 0, pageWidth, pageHeight, "F");
      if (!page) continue;

      const image = await loadImage(page);
      const scale = Math.min(
        pageWidth / image.width,
        pageHeight / image.height,
      );
      const width = image.width * scale;
      const height = image.height * scale;
      pdf.addImage(
        image,
        "PNG",
        (pageWidth - width) / 2,
        (pageHeight - height) / 2,
        width,
        height,
        undefined,
        "FAST",
      );
    }
    await savePdf(pdf, fileName, defaultSavePath);
  };

  return (
    <CanvasDataContext.Provider
      value={{
        pages: doc.pages,
        currentPage: doc.currentPage,
        undoRedoStack: doc.stacks,
        isLoading,
        canvasRef,
        getCanvasContext,
        strokeSize,
        eraserSize,
        isEraser,
        toggleTool: () => setIsEraser((prev) => !prev),
        handleSizeChange,
        showPreview,
        setShowPreview,
        showMainMenu,
        setShowMainMenu,
        showImageMenu,
        setShowImageMenu,
        ...actions,
        exportToPDF: () =>
          openDialog(<SaveDialog saveFunction={createPdf} />, "Save the Pdf"),
      }}
    >
      {children}
    </CanvasDataContext.Provider>
  );
};

const useCanvasDataProvider = () => {
  const context = useContext(CanvasDataContext);
  if (!context) {
    throw new Error(
      "useCanvasDataProvider must be used within a CanvasDataProvider",
    );
  }
  return context;
};

export { useCanvasDataProvider, CanvasDataProvider };
