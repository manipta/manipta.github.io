import { ChangeEvent, PointerEvent, useEffect, useRef, useState } from "react";
import { MdCheck, MdClose } from "react-icons/md";
import { Dialog } from "@capacitor/dialog";
import { useCanvasDataProvider } from "../../services/providers/CanvasDataProvider";
import { loadImage } from "./DrawingCanvasService";

const MIN_SIZE = 40;
const BUTTON_SPACE = 64;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(Math.max(min, max), value));

const DemoInsertImage = () => {
  const { setShowImageMenu, getCanvasContext, canvasRef, commitCanvas } =
    useCanvasDataProvider();
  const inputRef = useRef<HTMLInputElement>(null);
  const hasOpenedPicker = useRef(false);
  const gesture = useRef<{ mode: "move" | "resize"; x: number; y: number }>();
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [box, setBox] = useState({ x: 0, y: 0, width: 0, height: 0 });

  const close = () => setShowImageMenu(false);

  useEffect(() => {
    const input = inputRef.current;
    input?.addEventListener("cancel", close);
    if (!hasOpenedPicker.current) {
      hasOpenedPicker.current = true;
      input?.click();
    }
    return () => input?.removeEventListener("cancel", close);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The preview still shows the file, so release it only when the image goes away
  useEffect(() => {
    if (image) return () => URL.revokeObjectURL(image.src);
  }, [image]);

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    const canvas = canvasRef.current;
    if (!file || !canvas) return close();

    const url = URL.createObjectURL(file);
    try {
      const loaded = await loadImage(url);
      const { clientWidth, clientHeight } = canvas;
      const scale = Math.min(
        1,
        (clientWidth * 0.9) / loaded.naturalWidth,
        ((clientHeight - BUTTON_SPACE) * 0.9) / loaded.naturalHeight,
      );
      const width = loaded.naturalWidth * scale;
      const height = loaded.naturalHeight * scale;
      setBox({
        x: (clientWidth - width) / 2,
        y: Math.max(BUTTON_SPACE, (clientHeight - height) / 2),
        width,
        height,
      });
      setImage(loaded);
    } catch {
      URL.revokeObjectURL(url);
      close();
      Dialog.alert({
        title: "Image not supported",
        message: "This image could not be opened. Please try another one.",
      });
    }
  };

  const startGesture = (mode: "move" | "resize") => (e: PointerEvent) => {
    e.stopPropagation();
    if (gesture.current) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = { mode, x: e.clientX, y: e.clientY };
  };

  const moveGesture = (e: PointerEvent) => {
    e.stopPropagation();
    const canvas = canvasRef.current;
    const current = gesture.current;
    if (!current || !canvas) return;
    const dx = e.clientX - current.x;
    const dy = e.clientY - current.y;
    gesture.current = { ...current, x: e.clientX, y: e.clientY };

    setBox((prev) => {
      if (current.mode === "move") {
        return {
          ...prev,
          x: clamp(prev.x + dx, 0, canvas.clientWidth - prev.width),
          y: clamp(prev.y + dy, 0, canvas.clientHeight - prev.height),
        };
      }
      // Keep proportions, so the preview matches what is stamped
      const ratio = prev.height / prev.width;
      const maxWidth = Math.min(
        canvas.clientWidth - prev.x,
        (canvas.clientHeight - prev.y) / ratio,
      );
      const width = clamp(prev.width + dx, MIN_SIZE, maxWidth);
      return { ...prev, width, height: width * ratio };
    });
  };

  const endGesture = (e: PointerEvent) => {
    e.stopPropagation();
    gesture.current = undefined;
  };

  const stamp = () => {
    const ctx = getCanvasContext();
    if (image && ctx) {
      ctx.drawImage(image, box.x, box.y, box.width, box.height);
      commitCanvas();
    }
    close();
  };

  return (
    <div
      className="absolute inset-0 z-10"
      style={{ pointerEvents: image ? "auto" : "none" }}
    >
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleFile}
      />
      {image && (
        <>
          <div
            className="absolute rounded-md bg-white/5 cursor-move"
            style={{
              left: box.x,
              top: box.y,
              width: box.width,
              height: box.height,
              touchAction: "none",
              outline: "2px dashed rgba(255, 255, 255, 0.6)",
            }}
            onPointerDown={startGesture("move")}
            onPointerMove={moveGesture}
            onPointerUp={endGesture}
            onPointerCancel={endGesture}
          >
            <img
              src={image.src}
              alt=""
              draggable={false}
              className="w-full h-full pointer-events-none select-none"
            />
            <div
              className="absolute bottom-0 right-0 w-8 h-8 bg-[#3b82f6] rounded-full cursor-nwse-resize border-2 border-white shadow-lg"
              style={{ touchAction: "none" }}
              onPointerDown={startGesture("resize")}
              onPointerMove={moveGesture}
              onPointerUp={endGesture}
              onPointerCancel={endGesture}
            />
          </div>
          <div className="absolute top-2 right-2 flex gap-3">
            <button
              aria-label="Cancel image"
              className="flex items-center justify-center w-12 h-12 !p-0 !bg-gray-800/80 border border-white/30 !rounded-full text-white shadow-lg"
              onClick={close}
            >
              <MdClose size={28} />
            </button>
            <button
              aria-label="Place image"
              className="flex items-center justify-center w-12 h-12 !p-0 !bg-green-600 border border-green-300/50 !rounded-full text-white shadow-lg"
              onClick={stamp}
            >
              <MdCheck size={28} />
            </button>
          </div>
        </>
      )}
    </div>
  );
};

export default DemoInsertImage;
