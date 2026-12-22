import { PointerEvent, useEffect, useRef } from "react";
import "./DrawingCanvas.scss";
import { Point } from "../../interfaces/main-canvas/DrawingTool";
import { chalkDusterTheme } from "../../game-theme/chalk-duster/chalk-duster-theme";
import { DrawerShell } from "../ui/DrawerShell";
import ColorPicker from "../color-picker/ColorPicker";
import { useColorPalette } from "../color-picker/ColorPalette";
import { useCanvasDataProvider } from "../../services/providers/CanvasDataProvider";
import BottomToolbar from "../bottom-toolbar/BottomToolbar";
import PagePreviewer from "../pages-previewer/PagePreviewer";
import MainMenu from "../main-menu/MainMenu";
import { useSettings } from "../../services/providers/SettingsProvider";
import { useAdsSettings } from "../../services/providers/AdsSettingsProvider";
import { useBackHandler } from "../../services/backButton";
import DemoInsertImage from "./DemoInsertImage";

const { pen, penStroke, specialEffect } = chalkDusterTheme;

// Sharper than this is not visible in a drawing but slows every snapshot
const MAX_PIXEL_RATIO = 2;

const DrawingCanvas = () => {
  const { chalkEffect, chalkAnimation, boardConfig } = useSettings();
  const { bannerHeight } = useAdsSettings();
  const { favouriteColorsList, index } = useColorPalette();
  const {
    pages,
    canDraw,
    commitCanvas,
    redrawPage,
    eraserSize,
    isEraser,
    getCanvasContext,
    strokeSize,
    canvasRef,
    showPreview,
    setShowPreview,
    showMainMenu,
    setShowMainMenu,
    isLoading,
    showImageMenu,
    setShowImageMenu,
  } = useCanvasDataProvider();

  useBackHandler(showImageMenu, () => setShowImageMenu(false));
  useBackHandler(showPreview, () => setShowPreview(false));
  useBackHandler(showMainMenu, () => setShowMainMenu(false));

  const boardRef = useRef<HTMLDivElement>(null);
  const toolCursorRef = useRef<HTMLDivElement>(null);
  const eraserCursorRef = useRef<HTMLDivElement>(null);
  const activePointer = useRef<number | null>(null);
  const lastPoint = useRef<Point>({ x: 0, y: 0 });

  const endStroke = () => {
    if (activePointer.current === null) return;
    activePointer.current = null;
    for (const cursor of [toolCursorRef.current, eraserCursorRef.current]) {
      if (cursor) cursor.style.display = "none";
    }
    commitCanvas();
  };

  // Match the canvas to the space available, including after rotation or split screen
  useEffect(() => {
    const board = boardRef.current;
    const canvas = canvasRef.current;
    if (!board || !canvas) return;

    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO);
      const width = Math.round(board.clientWidth * dpr);
      const height = Math.round(board.clientHeight * dpr);
      if (!width || !height) return;
      if (canvas.width === width && canvas.height === height) return;
      endStroke();
      canvas.width = width; // Resizing also clears the canvas
      canvas.height = height;
      canvas.getContext("2d")?.setTransform(dpr, 0, 0, dpr, 0, 0);
      redrawPage();
    };

    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(board);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canvasRef, redrawPage]);

  const drawSegment = (from: Point, to: Point) => {
    const ctx = getCanvasContext();
    if (!ctx) return;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.lineCap = penStroke.lineCap;
    if (isEraser) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.lineWidth = eraserSize;
      ctx.stroke();
    } else {
      ctx.strokeStyle = favouriteColorsList[index];
      ctx.lineWidth = strokeSize;
      ctx.stroke();
      if (chalkEffect)
        specialEffect(ctx, from.x, from.y, to.x, to.y, strokeSize);
    }
    ctx.restore();
  };

  // Moved directly rather than through state, so a stroke never re-renders the screen
  const moveCursor = (e: PointerEvent) => {
    const tool = toolCursorRef.current;
    if (tool && chalkAnimation) {
      tool.style.display = "block";
      tool.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
    }
    const eraser = eraserCursorRef.current;
    if (eraser && isEraser) {
      const offset = eraserSize / 2;
      eraser.style.display = "block";
      eraser.style.transform = `translate(${e.clientX - offset}px, ${e.clientY - offset}px)`;
    }
  };

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    // One finger draws; extra fingers and a resting palm are ignored
    if (activePointer.current !== null || e.button !== 0) return;
    if (isLoading || !canDraw()) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointer.current = e.pointerId;

    const rect = e.currentTarget.getBoundingClientRect();
    const point = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    drawSegment(point, { x: point.x + 0.1, y: point.y });
    lastPoint.current = point;
    moveCursor(e);
  };

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerId !== activePointer.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    // Browsers merge fast movement into one event; the merged points keep curves smooth
    const merged = e.nativeEvent.getCoalescedEvents?.() ?? [];
    for (const event of merged.length > 0 ? merged : [e.nativeEvent]) {
      const point = {
        x: event.clientX - rect.left,
        y: event.clientY - rect.top,
      };
      drawSegment(lastPoint.current, point);
      lastPoint.current = point;
    }
    moveCursor(e);
  };

  const handlePointerEnd = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.pointerId === activePointer.current) endStroke();
  };

  return (
    <div
      className="flex flex-col w-full h-screen relative overflow-hidden"
      style={{
        paddingTop: `calc(${bannerHeight}px + var(--safe-area-inset-top, env(safe-area-inset-top, 0px)))`,
      }}
    >
      {showPreview && (
        <div className="absolute inset-0 z-50">
          <PagePreviewer pages={pages} />
        </div>
      )}
      {showMainMenu && (
        <div className="absolute inset-0 z-50">
          <MainMenu />
        </div>
      )}
      {isLoading && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-black text-white text-2xl">
          Loading...
        </div>
      )}

      <DrawerShell
        height={450}
        children={undefined}
        menu={
          <div className="flex flex-col absolute p-2 items-center justify-center w-full h-fit z-10">
            <ColorPicker />
          </div>
        }
      />

      {/* The canvas stays mounted under every overlay */}
      <div
        className="flex-1 min-h-0 w-full"
        style={{
          boxShadow: "5px 5px 2px black",
          borderRadius: "8px",
          border: "8px solid #bc8c5c",
          background:
            boardConfig.type === "image"
              ? `url(${boardConfig.board})`
              : boardConfig.board,
        }}
      >
        <div ref={boardRef} className="relative w-full h-full overflow-hidden">
          <canvas
            id="myCanvas"
            ref={canvasRef}
            className="absolute inset-0 w-full h-full"
            style={{ touchAction: "none", cursor: "crosshair" }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
          />
          {showImageMenu && <DemoInsertImage />}
        </div>
      </div>

      <div
        ref={eraserCursorRef}
        className="fixed top-0 left-0 z-10 hidden border-2 border-white rounded-full pointer-events-none"
        style={{ width: eraserSize, height: eraserSize }}
      />
      <div
        ref={toolCursorRef}
        className="fixed top-0 left-0 z-10 hidden w-10 h-12 pointer-events-none select-none"
        style={{
          backgroundImage: `url(${isEraser ? "/assets/duster2.png" : pen})`,
          backgroundSize: "contain",
          backgroundRepeat: "no-repeat",
        }}
      />

      <div className="flex flex-col shrink-0 z-10 w-full">
        <BottomToolbar />
      </div>
    </div>
  );
};

export default DrawingCanvas;
