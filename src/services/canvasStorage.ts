import { DBSchema, IDBPDatabase, openDB } from "idb";
import { UndoRedoStack } from "../interfaces/main-canvas/DrawingTool";

export interface CanvasDocument {
  pages: string[]; // Image data URLs; "" is a blank page
  stacks: UndoRedoStack[];
  currentPage: number;
}

interface CanvasDB extends DBSchema {
  pages: { key: number; value: string };
  undoRedoStack: { key: number; value: UndoRedoStack };
  metadata: { key: string; value: number };
}

// Snapshots are large, so only the most recent undo steps survive a restart.
const PERSISTED_UNDO_STEPS = 5;

let dbPromise: Promise<IDBPDatabase<CanvasDB>> | null = null;

const getDB = () => {
  if (!dbPromise) {
    dbPromise = openDB<CanvasDB>("CanvasStorage", 1, {
      upgrade(db) {
        for (const store of ["pages", "undoRedoStack", "metadata"] as const) {
          if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
        }
      },
    });
    // Let the next call try again instead of caching the failure forever
    dbPromise.catch(() => {
      dbPromise = null;
    });
  }
  return dbPromise;
};

export const emptyStack = (): UndoRedoStack => ({
  undoStack: [],
  redoStack: [],
});

/** Repairs mismatched lengths and out-of-range indexes from older versions. */
export const normalizeDocument = (doc: CanvasDocument): CanvasDocument => {
  const pages = doc.pages.length > 0 ? doc.pages : [""];
  const lastIndex = pages.length - 1;
  const current = Number.isInteger(doc.currentPage) ? doc.currentPage : 0;
  return {
    pages,
    stacks: pages.map((_, i) => doc.stacks[i] ?? emptyStack()),
    currentPage: Math.min(Math.max(current, 0), lastIndex),
  };
};

export const loadDocument = async (): Promise<CanvasDocument | null> => {
  const db = await getDB();
  const tx = db.transaction(["pages", "undoRedoStack", "metadata"]);
  const pageCount = await tx.objectStore("metadata").get("pageCount");
  if (!pageCount) return null;

  const pages: string[] = [];
  const stacks: UndoRedoStack[] = [];
  for (let i = 0; i < pageCount; i++) {
    pages.push((await tx.objectStore("pages").get(i)) ?? "");
    stacks.push((await tx.objectStore("undoRedoStack").get(i)) ?? emptyStack());
  }
  const currentPage =
    (await tx.objectStore("metadata").get("currentPage")) ?? 0;
  return normalizeDocument({ pages, stacks, currentPage });
};

/** Writes only what changed since `previous`, in one all-or-nothing transaction. */
export const saveDocument = async (
  doc: CanvasDocument,
  previous: CanvasDocument | null,
) => {
  const db = await getDB();
  const tx = db.transaction(["pages", "undoRedoStack", "metadata"], "readwrite");
  const pages = tx.objectStore("pages");
  const stacks = tx.objectStore("undoRedoStack");
  const metadata = tx.objectStore("metadata");
  const writes: Promise<unknown>[] = [];

  doc.pages.forEach((page, i) => {
    if (previous?.pages[i] !== page) writes.push(pages.put(page, i));
    const stack = doc.stacks[i];
    if (previous?.stacks[i] !== stack) {
      writes.push(
        stacks.put(
          {
            undoStack: stack.undoStack.slice(-PERSISTED_UNDO_STEPS),
            redoStack: stack.redoStack.slice(-PERSISTED_UNDO_STEPS),
          },
          i,
        ),
      );
    }
  });

  const beyondLastPage = IDBKeyRange.lowerBound(doc.pages.length);
  writes.push(
    pages.delete(beyondLastPage),
    stacks.delete(beyondLastPage),
    metadata.put(doc.pages.length, "pageCount"),
    metadata.put(doc.currentPage, "currentPage"),
    tx.done,
  );
  await Promise.all(writes);
};
