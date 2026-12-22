import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import DrawingCanvas from "../main-canvas/DrawingCanvas";
import {
  CanvasDataProvider,
  useCanvasDataProvider,
} from "../../services/providers/CanvasDataProvider";
import { chalkDusterTheme } from "../../game-theme/chalk-duster/chalk-duster-theme";
import {
  MdHome,
  MdPersonAdd,
  MdGroupAdd,
  MdPlayArrow,
  MdCheck,
  MdTimer,
  MdContentCopy,
  MdShare,
  MdDownload,
  MdReplay,
  MdShuffle,
} from "react-icons/md";
import { jsPDF } from "jspdf";
import { useAdsSettings } from "../../services/providers/AdsSettingsProvider";
import { AiOutlineLoading3Quarters } from "react-icons/ai";
import { Capacitor } from "@capacitor/core";
import { Dialog } from "@capacitor/dialog";
import { useSettings } from "../../services/providers/SettingsProvider";
import { formatTimestamp, savePdf } from "../../services/pdfFile";
import { useBackHandler } from "../../services/backButton";
import { shareText } from "../../services/shareText";

type PlayerId = "host" | "guest";
type Screen = "lobby" | "waiting" | "prompt" | "drawing" | "reveal";
type DurationChoice = 15 | 30 | 60 | null;

type RoomPlayer = { id: PlayerId; submitted: boolean; connected: boolean };
type RoomState = {
  roomId: string;
  status: "waiting" | "active" | "revealed";
  prompt: string;
  durationSeconds: number | null;
  startAt: number | null;
  players: RoomPlayer[];
};

type WireMessage =
  | { type: "submitted" }
  | { type: "drawing"; payload: string }
  | { type: "request-drawing" }
  | { type: "reveal" }
  | { type: "timer-sync"; startAt: number }
  | { type: "play-again"; roomId: string }
  | { type: "want-play-again" };

// Older Android WebViews reject http(s) addresses for WebSockets, so always use ws(s)
const SIGNAL_URL = (
  import.meta.env.VITE_SIGNAL_SERVER_URL ||
  "wss://signaling-server-8qvf.onrender.com"
).replace(/^http/, "ws");

const PLAY_STORE_URL =
  "https://play.google.com/store/apps/details?id=com.maniware.canvas";

// A sleeping server can take most of a minute to start
const CONNECT_TIMEOUT_MS = 60 * 1000;
const MAX_REJOIN_ATTEMPTS = 8;
const REJOIN_DELAY_MS = 1500;
// Connections started around the time Android suspends the app can hang for good
const REJOIN_TIMEOUT_MS = 8000;
const PONG_TIMEOUT_MS = 4000;
// Messages sent while a connection is dying are lost, so repeat them until answered
const RESEND_INTERVAL_MS = 2000;
const PLAY_AGAIN_INVITE_MS = 60 * 1000;

const formatTime = (ms: number) => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(total / 60)
    .toString()
    .padStart(2, "0");
  const seconds = (total % 60).toString().padStart(2, "0");
  return `${minutes}:${seconds}`;
};

// Peer messages over about 256 KB are dropped, so drawings are shrunk to fit
const MAX_DRAWING_CHARS = 180_000;

const encodeDrawing = (canvas: HTMLCanvasElement): string => {
  for (const maxSide of [1200, 900, 600, 400]) {
    const scale = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
    const copy = document.createElement("canvas");
    copy.width = Math.max(1, Math.round(canvas.width * scale));
    copy.height = Math.max(1, Math.round(canvas.height * scale));
    copy.getContext("2d")?.drawImage(canvas, 0, 0, copy.width, copy.height);
    const data = copy.toDataURL("image/webp", 0.8);
    if (data.length <= MAX_DRAWING_CHARS || maxSide === 400) return data;
  }
  return "";
};

const parseMessage = (data: unknown) => {
  try {
    return JSON.parse(String(data));
  } catch {
    return null;
  }
};

const whenOpen = (ws: WebSocket, callback: () => void) => {
  if (ws.readyState === WebSocket.OPEN) callback();
  else ws.addEventListener("open", callback, { once: true });
};

const DrawingRoom = () => {
  const navigate = useNavigate();
  const { canvasRef, resetDocument } = useCanvasDataProvider();
  const { showRewardedAd, setForceHideBanner } = useAdsSettings();
  const { defaultSavePath } = useSettings();

  const [isCreatingRoom, setIsCreatingRoom] = useState(false);
  const [isJoiningRoom, setIsJoiningRoom] = useState(false);
  const [isGeneratingPdf, setIsGeneratingPdf] = useState(false);

  const [screen, setScreen] = useState<Screen>("lobby");
  const [roomCodeInput, setRoomCodeInput] = useState("");
  const isSharingRef = useRef(false);
  const lastMessageAtRef = useRef(0);
  const [room, setRoom] = useState<RoomState | null>(null);
  const [playerId, setPlayerId] = useState<PlayerId | null>(null);
  const [error, setError] = useState("");
  const [localSubmitted, setLocalSubmitted] = useState(false);
  const [remoteSubmitted, setRemoteSubmitted] = useState(false);
  const [localDrawing, setLocalDrawing] = useState("");
  const [remoteDrawing, setRemoteDrawing] = useState("");
  const [timerRemainingMs, setTimerRemainingMs] = useState(0);
  const [timerExpired, setTimerExpired] = useState(false);
  const [durationChoice, setDurationChoice] = useState<DurationChoice>(60);
  const [copied, setCopied] = useState(false);

  const [localReady, setLocalReady] = useState(false);
  const [remoteReady, setRemoteReady] = useState(false);

  const [localWantPlayAgain, setLocalWantPlayAgain] = useState(false);
  const [remoteWantPlayAgain, setRemoteWantPlayAgain] = useState(false);
  const [isRoomClosed, setIsRoomClosed] = useState(false);
  const [countdown, setCountdown] = useState<number | null>(null);

  const screenRef = useRef(screen);
  screenRef.current = screen;

  const leaveRoom = async () => {
    if (roomRef.current && screen !== "reveal") {
      const { value } = await Dialog.confirm({
        title: "Leave room?",
        message: "This ends the game for both of you.",
        okButtonTitle: "Leave",
        cancelButtonTitle: "Stay",
      });
      if (!value) return;
    }
    navigate("/");
  };
  useBackHandler(true, leaveRoom);

  const socketRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const playerIdRef = useRef<PlayerId | null>(null);
  const roomRef = useRef<RoomState | null>(null);
  const localDrawingRef = useRef("");
  const intentionalDisconnectRef = useRef(false);
  const tokenRef = useRef<string | null>(null);
  const rejoinAttemptsRef = useRef(0);
  const connectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clockOffsetRef = useRef(0);
  const roomRequestPendingRef = useRef(false);
  const isRestartingRef = useRef(false);
  const inviteTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pendingCandidatesRef = useRef<RTCIceCandidateInit[]>([]);
  const submitRef = useRef<() => void>(() => {});
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const getPeerId = (id: PlayerId): PlayerId =>
    id === "host" ? "guest" : "host";

  const connectSignal = () => {
    const existing = socketRef.current;
    if (
      existing?.readyState === WebSocket.OPEN ||
      existing?.readyState === WebSocket.CONNECTING
    ) {
      return existing;
    }

    const ws = new WebSocket(SIGNAL_URL);

    ws.onopen = () => {
      if (connectTimerRef.current) clearTimeout(connectTimerRef.current);
      if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25000);
    };

    ws.onmessage = async (event) => {
      lastMessageAtRef.current = Date.now();
      const message = parseMessage(event.data);
      if (!message) return;

      if (message.type === "pong") {
        return;
      }

      // After Play Again, late messages about the previous room must not bring it back
      const isEntering =
        message.type === "room-created" || message.type === "room-joined";
      const messageRoomId = message.room?.roomId ?? message.roomId;
      if (
        !isEntering &&
        messageRoomId &&
        roomRef.current &&
        messageRoomId !== roomRef.current.roomId
      ) {
        return;
      }

      if (message.type === "error") {
        setError(message.error || "Unexpected server error");
        roomRequestPendingRef.current = false;
        setIsCreatingRoom(false);
        setIsJoiningRoom(false);
      }

      if (isEntering) {
        if (isRestartingRef.current && roomRef.current) {
          isRestartingRef.current = false;
          inviteToNewRoom(roomRef.current.roomId, message.room.roomId);
        }
        // Anything kept from the previous round could start or end this one
        resetLocalState();
        setError("");
        setIsCreatingRoom(false);
        setIsJoiningRoom(false);
        roomRequestPendingRef.current = false;
        tokenRef.current = message.token ?? null;
        setPlayerId(message.playerId);
        playerIdRef.current = message.playerId;
        setRoom(message.room);
        roomRef.current = message.room;
        setScreen("waiting");
      }

      if (message.type === "room-rejoined") {
        rejoinAttemptsRef.current = 0;
        setError("");
        setRoom(message.room);
        roomRef.current = message.room;
        if (isRestartingRef.current) executePlayAgain();

        if (message.room.status === "active") {
          const isStillWaiting =
            screenRef.current === "waiting" || screenRef.current === "prompt";
          if (isStillWaiting) {
            // The game started while this player was disconnected
            await resetDocument();
            setScreen("drawing");
          } else if (localDrawingRef.current) {
            const me = message.room.players.find(
              (p: RoomPlayer) => p.id === message.playerId,
            );
            if (me && !me.submitted) {
              sendSignalEvent({
                type: "submitted",
                roomId: message.room.roomId,
                playerId: message.playerId,
              });
            }
          }
        }
      }

      if (message.type === "room-updated") {
        setRoom(message.room);
        roomRef.current = message.room;
        const currentPlayerId = playerIdRef.current;
        if (currentPlayerId && message.room.players.length === 2) {
          const remote = message.room.players.find(
            (p: RoomPlayer) => p.id !== currentPlayerId,
          );
          if (remote) setRemoteSubmitted(remote.submitted);
        }
      }

      if (message.type === "game-started") {
        setRoom(message.room);
        roomRef.current = message.room;
        setTimerExpired(false);
        setLocalSubmitted(false);
        setRemoteSubmitted(false);
        setLocalDrawing("");
        localDrawingRef.current = "";
        setRemoteDrawing("");
        // The two phones and the server rarely agree on the time
        clockOffsetRef.current = message.room.startAt - Date.now();
        await resetDocument();
        // Skip prompt screen and jump straight to drawing to prevent timer mismatch
        setScreen("drawing");
        const currentPlayerId = playerIdRef.current;
        if (currentPlayerId)
          await maybeCreateAndSendOffer(message.room, currentPlayerId);
      }

      if (message.type === "signal") {
        if (message.signal?.type === "player-ready") {
          setRemoteReady(true);
        } else if (message.signal?.type === "timer-choice") {
          setDurationChoice(message.signal.duration);
        } else if (message.signal?.type === "peer-message") {
          handlePeerMessage(message.signal.message);
        } else {
          await handleSignal(message.signal);
        }
      }
      if (message.type === "force-reveal") {
        submitRef.current();
        setScreen("reveal");
      }
      if (message.type === "peer-disconnected")
        closeRoom("Friend disconnected. Room closed.");
      if (message.type === "room-expired") closeRoom("Room expired.");
      if (message.type === "rejoin-failed")
        closeRoom("Connection lost. Please start a new room.");
    };

    ws.onclose = () => {
      if (socketRef.current === ws && pingIntervalRef.current) {
        clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }

      // Don't reconnect if we intentionally disconnected (unmount, leave, etc.)
      if (intentionalDisconnectRef.current) return;

      // Only reconnect if we were in a room
      const activeRoom = roomRef.current;
      if (!activeRoom) return;

      if (socketRef.current !== ws) return; // Already replaced
      socketRef.current = null;

      // Reconnect after a short delay
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = setTimeout(rejoinRoom, REJOIN_DELAY_MS);
    };

    socketRef.current = ws;
    return ws;
  };

  /** Leaves a room that no longer exists, but keeps finished drawings on screen. */
  const closeRoom = (reason: string) => {
    tokenRef.current = null;
    roomRef.current = null;
    rejoinAttemptsRef.current = 0;
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    isRestartingRef.current = false;
    if (screenRef.current === "reveal") {
      setLocalWantPlayAgain(false);
      setRemoteWantPlayAgain(false);
      setIsRoomClosed(true);
      setError(reason);
      return;
    }
    resetLocalState();
    setRoom(null);
    setPlayerId(null);
    setScreen("lobby");
    setError(reason);
  };

  /** Abandons the current connection without waiting for it to close. */
  const dropSocket = () => {
    const ws = socketRef.current;
    socketRef.current = null; // Makes its close handler a no-op
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
    if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
    pingIntervalRef.current = null;
    ws?.close();
  };

  const rejoinRoom = () => {
    const activeRoom = roomRef.current;
    if (!activeRoom || intentionalDisconnectRef.current) return;
    if (
      !tokenRef.current ||
      rejoinAttemptsRef.current >= MAX_REJOIN_ATTEMPTS
    ) {
      closeRoom("Connection lost. Please start a new room.");
      return;
    }
    // Being offline in the background must not use up the attempts
    if (document.visibilityState === "visible") rejoinAttemptsRef.current++;
    setError("Reconnecting...");
    const ws = connectSignal();
    setTimeout(() => {
      if (socketRef.current === ws && ws.readyState === WebSocket.CONNECTING) {
        dropSocket();
        rejoinRoom();
      }
    }, REJOIN_TIMEOUT_MS);
    whenOpen(ws, () =>
      ws.send(
        JSON.stringify({
          type: "rejoin-room",
          roomId: activeRoom.roomId,
          token: tokenRef.current,
        }),
      ),
    );
  };

  /** Sends a request once connected, or reports failure instead of loading forever. */
  const requestRoom = (payload: { type: string; roomId?: string }) => {
    setError("");
    roomRequestPendingRef.current = true;
    const ws = connectSignal();
    if (connectTimerRef.current) clearTimeout(connectTimerRef.current);
    if (ws.readyState !== WebSocket.OPEN) {
      connectTimerRef.current = setTimeout(() => ws.close(), CONNECT_TIMEOUT_MS);
    }
    ws.addEventListener(
      "close",
      () => {
        if (!roomRequestPendingRef.current || intentionalDisconnectRef.current)
          return;
        roomRequestPendingRef.current = false;
        setIsCreatingRoom(false);
        setIsJoiningRoom(false);
        setError(
          "Could not reach the server. Check your internet and try again.",
        );
      },
      { once: true },
    );
    whenOpen(ws, () => ws.send(JSON.stringify(payload)));
  };

  const sendSignalEvent = (payload: unknown) => {
    if (!socketRef.current || socketRef.current.readyState !== WebSocket.OPEN)
      return;
    socketRef.current.send(JSON.stringify(payload));
  };

  const relayPeerMessage = (
    message: WireMessage,
    roomId = roomRef.current?.roomId,
  ) => {
    const from = playerIdRef.current;
    if (!roomId || !from) return;
    sendSignalEvent({
      type: "signal",
      roomId,
      from,
      to: getPeerId(from),
      signal: { type: "peer-message", message },
    });
  };

  const sendPeerMessage = (message: WireMessage) => {
    if (dataChannelRef.current?.readyState === "open") {
      dataChannelRef.current.send(JSON.stringify(message));
      return;
    }
    // Some mobile networks block direct connections, so go through the server instead
    relayPeerMessage(message);
  };

  const handlePeerMessage = (message: WireMessage) => {
    if (message.type === "submitted") setRemoteSubmitted(true);
    if (message.type === "drawing") setRemoteDrawing(message.payload);
    if (message.type === "request-drawing" && localDrawingRef.current) {
      sendPeerMessage({ type: "drawing", payload: localDrawingRef.current });
    }
    if (message.type === "reveal") setScreen("reveal");
    if (message.type === "timer-sync") {
      setRoom((prev) => (prev ? { ...prev, startAt: message.startAt } : prev));
    }
    if (message.type === "want-play-again" && screenRef.current === "reveal") {
      setRemoteWantPlayAgain(true);
    }
    if (message.type === "play-again") {
      // The invite repeats until it is answered
      const isAnswered =
        roomRequestPendingRef.current ||
        roomRef.current?.roomId === message.roomId;
      if (isAnswered) return;
      // Guest automatically joins the new room created by host
      setRoomCodeInput(message.roomId);
      requestRoom({ type: "join-room", roomId: message.roomId });
    }
  };

  const attachDataChannel = (channel: RTCDataChannel) => {
    dataChannelRef.current = channel;
    channel.onmessage = (event) => {
      if (dataChannelRef.current !== channel) return; // From the previous round
      const message: WireMessage | null = parseMessage(event.data);
      if (message) handlePeerMessage(message);
    };
    channel.onopen = () => {
      if (dataChannelRef.current !== channel) return;
      if (roomRef.current?.startAt)
        sendPeerMessage({
          type: "timer-sync",
          startAt: roomRef.current.startAt,
        });
      if (localDrawingRef.current)
        sendPeerMessage({ type: "drawing", payload: localDrawingRef.current });
    };
  };

  const createPeerIfNeeded = (
    nextRoom: RoomState,
    currentPlayerId: PlayerId,
  ) => {
    if (pcRef.current) return pcRef.current;
    const currentPeerId = getPeerId(currentPlayerId);

    const pc = new RTCPeerConnection({
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });
    pcRef.current = pc;

    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      sendSignalEvent({
        type: "signal",
        roomId: nextRoom.roomId,
        from: currentPlayerId,
        to: currentPeerId,
        signal: { type: "candidate", candidate: event.candidate },
      });
    };

    pc.ondatachannel = (event) => attachDataChannel(event.channel);
    return pc;
  };

  const maybeCreateAndSendOffer = async (
    nextRoom: RoomState,
    currentPlayerId: PlayerId,
  ) => {
    const pc = createPeerIfNeeded(nextRoom, currentPlayerId);
    const currentPeerId = getPeerId(currentPlayerId);
    if (currentPlayerId === "host" && !pc.localDescription) {
      const channel = pc.createDataChannel("drawing-room");
      attachDataChannel(channel);

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendSignalEvent({
        type: "signal",
        roomId: nextRoom.roomId,
        from: currentPlayerId,
        to: currentPeerId,
        signal: { type: "offer", sdp: offer.sdp },
      });
    }
  };

  const handleSignal = async (signal: any) => {
    const currentRoom = roomRef.current;
    const currentPlayerId = playerIdRef.current;
    if (!currentRoom || !currentPlayerId) return;
    const currentPeerId = getPeerId(currentPlayerId);
    const pc = createPeerIfNeeded(currentRoom, currentPlayerId);

    const addPendingCandidates = async () => {
      const candidates = pendingCandidatesRef.current;
      pendingCandidatesRef.current = [];
      for (const candidate of candidates) {
        await pc.addIceCandidate(candidate).catch(() => {});
      }
    };

    if (signal.type === "offer") {
      await pc.setRemoteDescription({ type: "offer", sdp: signal.sdp });
      await addPendingCandidates();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      sendSignalEvent({
        type: "signal",
        roomId: currentRoom.roomId,
        from: currentPlayerId,
        to: currentPeerId,
        signal: { type: "answer", sdp: answer.sdp },
      });
      return;
    }

    if (signal.type === "answer") {
      await pc.setRemoteDescription({ type: "answer", sdp: signal.sdp });
      await addPendingCandidates();
      return;
    }

    if (signal.type === "candidate" && signal.candidate) {
      // Candidates often arrive before the description they belong to
      if (!pc.remoteDescription) {
        pendingCandidatesRef.current.push(signal.candidate);
        return;
      }
      try {
        await pc.addIceCandidate(signal.candidate);
      } catch {
        // ignore late candidates
      }
    }
  };

  const createRoom = async () => {
    try {
      const { value } = await Dialog.confirm({
        title: "Create Room",
        message: "Watch a short ad to create a room and unlock hosting?",
        okButtonTitle: "Watch Ad",
        cancelButtonTitle: "Cancel",
      });

      if (!value) {
        return;
      }
    } catch (err) {
      console.error("Dialog error", err);
    }

    setIsCreatingRoom(true);

    // Proactively connect to signaling server in background while user watches the ad
    connectSignal();

    const adSuccess = await showRewardedAd();
    if (intentionalDisconnectRef.current) return;

    if (adSuccess) {
      requestRoom({ type: "create-room" });
    } else {
      setIsCreatingRoom(false);
    }
  };

  const joinRoom = () => {
    const code = roomCodeInput.trim().toUpperCase();
    if (!code) return setError("Enter a room code");

    setIsJoiningRoom(true);
    requestRoom({ type: "join-room", roomId: code });
  };

  const sendReady = () => {
    if (!room || !playerId) return;
    sendSignalEvent({
      type: "signal",
      roomId: room.roomId,
      from: playerId,
      to: getPeerId(playerId),
      signal: { type: "player-ready" },
    });
  };

  const handleReadyClick = () => {
    if (!room || !playerId) return;
    setLocalReady(true);
    sendReady();
  };

  const resetLocalState = () => {
    setLocalReady(false);
    setRemoteReady(false);
    setLocalSubmitted(false);
    setRemoteSubmitted(false);
    setLocalWantPlayAgain(false);
    setRemoteWantPlayAgain(false);
    setLocalDrawing("");
    setRemoteDrawing("");
    setIsRoomClosed(false);
    setTimerExpired(false);
    setCountdown(null);
    localDrawingRef.current = "";
    dataChannelRef.current = null;
    pendingCandidatesRef.current = [];
    const pc = pcRef.current;
    if (pc) {
      pcRef.current = null;
      pc.onicecandidate = null;
      // Let the last direct message leave first
      setTimeout(() => pc.close(), 200);
    }
  };

  const handlePlayAgainClick = () => {
    setLocalWantPlayAgain(true);
    sendPeerMessage({ type: "want-play-again" });
  };

  useEffect(() => {
    if (localWantPlayAgain && remoteWantPlayAgain && playerId === "host") {
      executePlayAgain();
    }
  }, [localWantPlayAgain, remoteWantPlayAgain, playerId]);

  // The friend may be offline for a moment, so keep asking until they answer
  useEffect(() => {
    if (!localWantPlayAgain || screen !== "reveal") return;
    const timer = setInterval(
      () => relayPeerMessage({ type: "want-play-again" }),
      RESEND_INTERVAL_MS,
    );
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localWantPlayAgain, screen]);

  /** Creates the next room. If the connection drops first, it runs again on return. */
  const executePlayAgain = () => {
    isRestartingRef.current = true;
    const ws = connectSignal();
    whenOpen(ws, () => ws.send(JSON.stringify({ type: "create-room" })));
  };

  /** Repeats the new room code in the old room until the friend has moved over. */
  const inviteToNewRoom = (oldRoomId: string, newRoomId: string) => {
    const invite: WireMessage = { type: "play-again", roomId: newRoomId };
    sendPeerMessage(invite);

    const startedAt = Date.now();
    if (inviteTimerRef.current) clearInterval(inviteTimerRef.current);
    const timer = setInterval(() => {
      const current = roomRef.current;
      const isDone =
        current?.roomId !== newRoomId ||
        current.players.length === 2 ||
        Date.now() - startedAt > PLAY_AGAIN_INVITE_MS;
      if (isDone) clearInterval(timer);
      else relayPeerMessage(invite, oldRoomId);
    }, RESEND_INTERVAL_MS);
    inviteTimerRef.current = timer;
  };

  const returnToLobby = () => {
    resetLocalState();
    setRoom(null);
    setPlayerId(null);
    setError("");
    setScreen("lobby");
  };

  const addImageToPdf = (
    doc: jsPDF,
    dataUrl: string,
    x: number,
    y: number,
    maxWidth: number,
    maxHeight: number,
  ): Promise<void> => {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const ratio = Math.min(maxWidth / img.width, maxHeight / img.height);
        const finalW = img.width * ratio;
        const finalH = img.height * ratio;
        const finalX = x + (maxWidth - finalW) / 2;
        const finalY = y + (maxHeight - finalH) / 2;
        // Drawings arrive as WebP, which PDFs cannot hold
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        canvas.getContext("2d")?.drawImage(img, 0, 0);
        doc.addImage(canvas.toDataURL("image/png"), "PNG", finalX, finalY, finalW, finalH);
        resolve();
      };
      img.onerror = () => resolve(); // Still export the other drawing
      img.src = dataUrl;
    });
  };

  const createPdf = async () => {
    if (!room) return;

    if (Capacitor.isNativePlatform()) {
      const { value } = await Dialog.confirm({
        title: "Export PDF",
        message: "Watch a short ad to export the board as a PDF?",
        okButtonTitle: "Watch Ad",
        cancelButtonTitle: "Cancel",
      });
      if (!value) return;
    }

    if (!(await showRewardedAd())) return;

    const doc = new jsPDF({ orientation: "landscape" });

    // Blackboard style background
    doc.setFillColor(30, 30, 30);
    doc.rect(0, 0, 297, 210, "F");

    doc.setTextColor(253, 224, 71); // Yellow
    doc.setFontSize(24);
    doc.text(`Prompt: ${room.prompt}`, 148.5, 20, { align: "center" });

    doc.setTextColor(147, 197, 253); // Blue-ish
    doc.setFontSize(16);
    doc.text("Your Drawing", 75, 40, { align: "center" });

    doc.setTextColor(249, 168, 212); // Pink-ish
    doc.text("Friend's Drawing", 222, 40, { align: "center" });

    if (localDrawing) await addImageToPdf(doc, localDrawing, 10, 45, 130, 150);
    if (remoteDrawing)
      await addImageToPdf(doc, remoteDrawing, 157, 45, 130, 150);

    const fileName = `canvas-${room.roomId}-${formatTimestamp()}`;

    await savePdf(doc, fileName, defaultSavePath);
  };

  const downloadPDF = async () => {
    if (isGeneratingPdf) return;
    setIsGeneratingPdf(true);
    try {
      await createPdf();
    } catch (error) {
      console.error("Export failed", error);
      await Dialog.alert({
        title: "Export failed",
        message: "The PDF could not be created. Please try again.",
      });
    } finally {
      setIsGeneratingPdf(false);
    }
  };

  const startGame = () => {
    if (!room || playerId !== "host") return;
    sendSignalEvent({
      type: "start-game",
      roomId: room.roomId,
      durationSeconds: durationChoice,
    });
  };

  // Both ready → show countdown prompt screen
  useEffect(() => {
    if (
      localReady &&
      remoteReady &&
      room?.status === "waiting" &&
      screen === "waiting"
    ) {
      setCountdown(3);
      setScreen("prompt");
    }
  }, [localReady, remoteReady, room?.status, screen]);

  // Countdown timer on prompt screen: 3 → 2 → 1 → start
  useEffect(() => {
    if (screen !== "prompt" || countdown === null) return;
    if (countdown <= 0) {
      setCountdown(null);
      if (playerId === "host") startGame();
      return;
    }
    const timer = setTimeout(
      () => setCountdown((c) => (c !== null ? c - 1 : null)),
      1000,
    );
    return () => clearTimeout(timer);
  }, [screen, countdown, playerId]);

  // Keep saying "ready", and as host "start", until the server confirms the game began
  const isStarting = screen === "prompt" && countdown === null;
  useEffect(() => {
    if (!localReady || room?.status !== "waiting") return;
    const timer = setInterval(() => {
      sendReady();
      if (isStarting) startGame();
    }, RESEND_INTERVAL_MS);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localReady, isStarting, room?.roomId, room?.status, playerId, durationChoice]);

  const copyRoomCode = async () => {
    if (!room) return;
    try {
      await navigator.clipboard.writeText(room.roomId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Could not copy room code on this device.");
    }
  };

  const shareInvite = async () => {
    if (!room || isSharingRef.current) return;
    isSharingRef.current = true;
    const result = await shareText(
      "Draw with Friend",
      `Let's draw together! Open Canvas, tap Draw with Friend and enter room code ${room.roomId}\n\nGet the app: ${PLAY_STORE_URL}`,
    );
    isSharingRef.current = false;

    if (result === "copied") {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else if (result === "failed") {
      setError(`Could not share. Send your friend this code: ${room.roomId}`);
    }
  };

  const changePrompt = () => {
    if (!room) return;
    const ws = socketRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "change-prompt", roomId: room.roomId }));
    }
  };

  const submitDrawing = () => {
    if (!room || !playerId || localSubmitted) return;

    const payload = canvasRef.current ? encodeDrawing(canvasRef.current) : "";
    setLocalDrawing(payload);
    localDrawingRef.current = payload;
    setLocalSubmitted(true);

    sendSignalEvent({ type: "submitted", roomId: room.roomId, playerId });
    sendPeerMessage({ type: "submitted" });
    sendPeerMessage({ type: "drawing", payload });

    if (remoteSubmitted) {
      sendPeerMessage({ type: "reveal" });
      setScreen("reveal");
    } else {
      setScreen("waiting");
    }
  };

  submitRef.current = submitDrawing;

  useEffect(() => {
    playerIdRef.current = playerId;
  }, [playerId]);

  useEffect(() => {
    roomRef.current = room;
  }, [room]);

  useEffect(() => {
    if (!room?.startAt || room.durationSeconds === null) return;

    const tick = () => {
      // A last tick can run after moving to the next room, and must not end that round
      if (roomRef.current?.startAt !== room.startAt) return;
      const endAt = room.startAt! + room.durationSeconds! * 1000;
      const remaining = endAt - (Date.now() + clockOffsetRef.current);
      setTimerRemainingMs(remaining);
      if (remaining <= 0) {
        clearInterval(interval);
        setTimerExpired(true);
      }
    };

    const interval = setInterval(tick, 250);
    tick();
    return () => clearInterval(interval);
  }, [room?.startAt, room?.durationSeconds]);

  useEffect(() => {
    if (!timerExpired || localSubmitted) return;
    submitDrawing();
  }, [timerExpired, localSubmitted]);

  useEffect(() => {
    if ((localSubmitted && remoteSubmitted) || timerExpired)
      setScreen("reveal");
  }, [localSubmitted, remoteSubmitted, timerExpired]);

  useEffect(() => {
    if (screen === "reveal" && !remoteDrawing) {
      sendPeerMessage({ type: "request-drawing" });
      const interval = setInterval(() => {
        if (!remoteDrawing) sendPeerMessage({ type: "request-drawing" });
      }, 2000);
      return () => clearInterval(interval);
    }
  }, [screen, remoteDrawing]);

  useEffect(() => {
    localDrawingRef.current = localDrawing;
  }, [localDrawing]);

  useEffect(() => {
    intentionalDisconnectRef.current = false; // StrictMode mounts twice in development
    // Warm up the signaling server on mount
    const warmupUrl = SIGNAL_URL.replace(/^ws/, "http");
    fetch(warmupUrl, { mode: "no-cors" }).catch(() => {});

    return () => {
      intentionalDisconnectRef.current = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (connectTimerRef.current) clearTimeout(connectTimerRef.current);
      if (pingIntervalRef.current) clearInterval(pingIntervalRef.current);
      if (inviteTimerRef.current) clearInterval(inviteTimerRef.current);
      if (roomRef.current) {
        // Tell the friend now instead of after the reconnect grace period
        sendSignalEvent({
          type: "leave-room",
          roomId: roomRef.current.roomId,
        });
      }
      socketRef.current?.close();
      pcRef.current?.close();
    };
  }, []);

  // Proactively reconnect when returning from another app (e.g. after sharing room code)
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState !== "visible") return;
      if (intentionalDisconnectRef.current) return;
      if (!roomRef.current) return;

      rejoinAttemptsRef.current = 0;
      const reconnect = () => {
        dropSocket();
        rejoinRoom();
      };

      const ws = socketRef.current;
      if (ws?.readyState !== WebSocket.OPEN) {
        reconnect();
        return;
      }

      // The connection may have died while suspended without the app noticing
      const askedAt = Date.now();
      ws.send(JSON.stringify({ type: "ping" }));
      setTimeout(() => {
        if (socketRef.current === ws && lastMessageAtRef.current < askedAt) {
          reconnect();
        }
      }, PONG_TIMEOUT_MS);
    };

    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  useEffect(() => {
    setForceHideBanner(true);
    return () => setForceHideBanner(false);
  }, [setForceHideBanner]);

  const playersJoined = room?.players.length || 0;
  const canStart = playersJoined === 2 && room?.status === "waiting";
  const timerLabel =
    room?.durationSeconds === null ? "No limit" : formatTime(timerRemainingMs);
  const showCanvas =
    screen === "drawing" ||
    (screen === "waiting" && room?.status === "active") ||
    screen === "reveal";
  const showRoomPanel =
    screen === "lobby" ||
    (screen === "waiting" && room?.status === "waiting") ||
    screen === "prompt" ||
    screen === "reveal" ||
    (screen === "waiting" && room?.status === "active");

  return (
    <div className="relative min-h-screen bg-black">
      {showCanvas && <DrawingCanvas />}

      {showRoomPanel && (
        <div
          className={`${
            showCanvas
              ? "fixed inset-0 z-[80] bg-black/80 backdrop-blur-sm"
              : "min-h-screen bg-black"
          } p-3 sm:p-8 overflow-y-auto overflow-x-hidden flex flex-col`}
        >
          <div
            className="w-full max-w-3xl my-auto mx-auto shrink-0 rounded-xl shadow-[10px_10px_15px_rgba(0,0,0,0.8)] relative overflow-hidden"
            style={{
              background: `url(${chalkDusterTheme.board})`,
              border: "8px solid #bc8c5c",
              minHeight: "50vh",
            }}
          >
            <div className="absolute inset-0 bg-black/20 pointer-events-none"></div>
            <div className="relative z-10 p-4 sm:p-8 text-white font-sans">
              {/* Header */}
              <div className="flex items-center justify-between mb-6 sm:mb-8 border-b border-white/20 pb-3 sm:pb-4">
                <h1
                  className="text-2xl sm:text-4xl font-bold tracking-wider"
                  style={{
                    fontFamily: "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                    color: "#f8f9fa",
                    textShadow: "2px 2px 4px rgba(0,0,0,0.8)",
                  }}
                >
                  Draw with Friend
                </h1>
                <button
                  className="flex items-center gap-1 sm:gap-2 px-3 sm:px-4 py-2 rounded-lg bg-red-500/20 text-red-300 hover:bg-red-500/40 hover:text-white transition-colors font-semibold text-sm sm:text-base"
                  onClick={leaveRoom}
                >
                  <MdHome size={20} />
                  <span className="hidden sm:inline">Exit</span>
                </button>
              </div>

              {error && (
                <div className="mb-4 sm:mb-6 p-3 sm:p-4 bg-red-900/50 border border-red-500/50 rounded-lg text-red-200 text-sm sm:text-base">
                  {error}
                </div>
              )}

              {/* Lobby Screen */}
              {screen === "lobby" && (
                <div className="space-y-6">
                  <div className="grid gap-4 sm:gap-6 sm:grid-cols-2">
                    <button
                      className="group flex flex-col items-center gap-2 sm:gap-3 px-4 sm:px-6 py-6 sm:py-8 rounded-xl bg-blue-600/20 border-2 border-blue-400/50 hover:border-blue-400 hover:bg-blue-600/30 transition-all transform hover:-translate-y-1 disabled:opacity-50 disabled:cursor-not-allowed"
                      onClick={createRoom}
                      disabled={isCreatingRoom}
                    >
                      <div className="p-3 sm:p-4 bg-blue-500/20 rounded-full group-hover:scale-110 transition-transform flex items-center justify-center">
                        {isCreatingRoom ? (
                          <AiOutlineLoading3Quarters size={32} className="text-blue-400 sm:w-10 sm:h-10 animate-spin" />
                        ) : (
                          <MdPersonAdd
                            size={32}
                            className="text-blue-400 sm:w-10 sm:h-10"
                          />
                        )}
                      </div>
                      <span className="text-lg sm:text-xl font-bold text-blue-100">
                        {isCreatingRoom
                          ? "Creating..."
                          : "Create Room"}
                      </span>
                      {!isCreatingRoom && (
                        <span className="text-xs text-blue-300/70 font-medium">
                          Watch a short ad to unlock hosting
                        </span>
                      )}
                    </button>

                    <div className="flex flex-col items-center gap-2 sm:gap-3 px-4 sm:px-6 py-4 sm:py-6 rounded-xl bg-emerald-600/20 border-2 border-emerald-400/50">
                      <div className="p-2 sm:p-3 bg-emerald-500/20 rounded-full">
                        <MdGroupAdd
                          size={24}
                          className="text-emerald-400 sm:w-8 sm:h-8"
                        />
                      </div>
                      <span className="text-base sm:text-lg font-bold text-emerald-100">
                        Join Existing Room
                      </span>
                      <div className="w-full mt-1 sm:mt-2 flex flex-col gap-2">
                        <input
                          className="w-full border-2 border-emerald-500/30 bg-black/40 text-white rounded-lg px-3 py-2 sm:px-4 sm:py-3 text-center text-lg sm:text-xl font-bold tracking-widest uppercase placeholder-gray-500 focus:outline-none focus:border-emerald-400 transition-colors"
                          placeholder="ROOM CODE"
                          value={roomCodeInput}
                          onChange={(e) =>
                            setRoomCodeInput(e.target.value.toUpperCase())
                          }
                        />
                        <button
                          className="w-full px-3 py-2 sm:px-4 sm:py-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition-colors shadow-lg shadow-emerald-900/50 text-sm sm:text-base disabled:opacity-50 flex justify-center items-center gap-2"
                          onClick={joinRoom}
                          disabled={isJoiningRoom || roomCodeInput.trim().length === 0}
                        >
                          {isJoiningRoom && <AiOutlineLoading3Quarters className="animate-spin" />}
                          {isJoiningRoom ? "Joining..." : "Join Game"}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Room Info Bar */}
              {room && screen !== "lobby" && (
                <div className="mb-6 sm:mb-8 flex flex-col sm:flex-row gap-3 sm:gap-4 items-center justify-between bg-black/40 p-3 sm:p-4 rounded-xl border border-white/10">
                  <div className="flex items-center gap-2 sm:gap-3 w-full sm:w-auto justify-between sm:justify-start">
                    <span className="text-gray-400 uppercase tracking-widest text-xs sm:text-sm font-bold hidden sm:inline-block">
                      Room Code
                    </span>
                    <div className="flex items-center bg-black/50 border border-yellow-400/30 rounded-lg overflow-hidden shadow-inner flex-1 sm:flex-none">
                      <span className="text-xl sm:text-2xl font-mono font-bold text-yellow-400 tracking-wider px-3 py-1 sm:px-4 sm:py-2 text-center flex-1">
                        {room.roomId}
                      </span>
                      <div className="flex border-l border-yellow-400/20">
                        <button
                          className="p-2 sm:p-3 bg-blue-600/20 hover:bg-blue-600/40 text-blue-300 hover:text-blue-100 transition-colors"
                          onClick={copyRoomCode}
                          title="Copy Room Code"
                        >
                          {copied ? (
                            <MdCheck
                              size={18}
                              className="text-green-400 sm:w-5 sm:h-5"
                            />
                          ) : (
                            <MdContentCopy
                              size={18}
                              className="sm:w-5 sm:h-5"
                            />
                          )}
                        </button>
                        <button
                          className="p-2 sm:p-3 bg-indigo-600/20 hover:bg-indigo-600/40 text-indigo-300 hover:text-indigo-100 transition-colors border-l border-yellow-400/20"
                          onClick={shareInvite}
                          title="Share Room Code"
                        >
                          <MdShare size={18} className="sm:w-5 sm:h-5" />
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="flex gap-4 sm:gap-4 w-full sm:w-auto justify-center sm:justify-end">
                    <div className="flex items-center gap-2">
                      <div
                        className={`w-2 h-2 sm:w-3 sm:h-3 rounded-full ${
                          room.players.some((p) => p.id === "host")
                            ? "bg-green-400 shadow-[0_0_10px_#4ade80]"
                            : "bg-gray-600"
                        }`}
                      ></div>
                      <span className="text-sm sm:text-base text-gray-300 font-semibold">
                        Host
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <div
                        className={`w-2 h-2 sm:w-3 sm:h-3 rounded-full ${
                          room.players.some((p) => p.id === "guest")
                            ? "bg-blue-400 shadow-[0_0_10px_#60a5fa]"
                            : "bg-gray-600"
                        }`}
                      ></div>
                      <span className="text-sm sm:text-base text-gray-300 font-semibold">
                        Guest
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Waiting Room Screen / Ready Check */}
              {screen === "waiting" && room?.status === "waiting" && (
                <div className="animate-fade-in">
                  <div className="space-y-6">
                    {playersJoined === 2 ? (
                      <>
                        <div className="animate-fade-in">
                          <div className="text-center space-y-4 mb-8">
                            <p className="text-sm sm:text-base text-gray-400 uppercase tracking-widest font-bold">
                              The Prompt Is
                            </p>
                            <div className="flex flex-col items-center gap-3">
                              <h2
                                className="text-3xl sm:text-5xl font-bold text-yellow-300"
                                style={{
                                  fontFamily:
                                    "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                                  textShadow: "0 0 15px rgba(253,224,71,0.3)",
                                }}
                              >
                                {room.prompt}
                              </h2>
                              {playerId === "host" && (
                                <button
                                  onClick={changePrompt}
                                  className="flex items-center gap-2 px-3 py-1.5 sm:px-4 sm:py-2 bg-yellow-500/20 hover:bg-yellow-500/30 text-yellow-300 rounded-lg transition-colors border border-yellow-500/30 text-sm sm:text-base font-semibold"
                                >
                                  <MdShuffle size={18} />
                                  Change Prompt
                                </button>
                              )}
                            </div>
                          </div>

                          {playerId === "host" ? (
                            <div className="flex flex-col items-center gap-4 border-t border-white/10 pt-6">
                              <p className="text-sm sm:text-base text-gray-400 text-center">
                                Set Timer Duration
                              </p>
                              <div className="flex flex-wrap justify-center gap-2 sm:gap-3">
                                {[
                                  { label: "15s", value: 15 as DurationChoice },
                                  { label: "30s", value: 30 as DurationChoice },
                                  { label: "1m", value: 60 as DurationChoice },
                                  {
                                    label: "No timer",
                                    value: null as DurationChoice,
                                  },
                                ].map((opt) => (
                                  <button
                                    key={opt.label}
                                    onClick={() => {
                                      setDurationChoice(opt.value);
                                      if (playerId && room) {
                                        sendSignalEvent({
                                          type: "signal",
                                          roomId: room.roomId,
                                          from: playerId,
                                          to: getPeerId(playerId),
                                          signal: { type: "timer-choice", duration: opt.value }
                                        });
                                      }
                                    }}
                                    className={`flex items-center gap-1 sm:gap-2 px-3 sm:px-5 py-2 sm:py-3 rounded-xl border-2 transition-all font-bold text-sm sm:text-base ${
                                      durationChoice === opt.value
                                        ? "bg-blue-600/30 border-blue-400 text-blue-100 shadow-[0_0_15px_rgba(96,165,250,0.3)]"
                                        : "bg-black/40 border-gray-600 text-gray-400 hover:border-gray-400 hover:text-gray-200"
                                    }`}
                                  >
                                    <MdTimer
                                      size={18}
                                      className="sm:w-5 sm:h-5"
                                    />
                                    {opt.label}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <div className="border-t border-white/10 pt-6 text-center">
                              <p className="text-gray-400">
                                Waiting for host to set the timer...
                              </p>
                              {durationChoice !== null && (
                                <p className="text-blue-300 font-bold mt-2">
                                  Timer: {durationChoice} seconds
                                </p>
                              )}
                            </div>
                          )}

                          <div className="flex justify-center mt-6 sm:mt-8">
                            <button
                              className={`flex items-center justify-center w-full sm:w-auto gap-2 px-6 sm:px-8 py-3 sm:py-4 rounded-xl font-bold text-lg sm:text-xl transition-all shadow-lg transform hover:-translate-y-1 ${
                                localReady
                                  ? "bg-gray-600 text-gray-300 cursor-default shadow-none hover:translate-y-0"
                                  : "bg-gradient-to-r from-emerald-600 to-green-600 hover:from-emerald-500 hover:to-green-500 text-white shadow-emerald-900/50"
                              } disabled:opacity-50 disabled:transform-none disabled:shadow-none disabled:cursor-not-allowed`}
                              onClick={handleReadyClick}
                              disabled={!canStart || localReady}
                            >
                              {localReady ? (
                                <MdCheck size={24} className="sm:w-7 sm:h-7" />
                              ) : (
                                <MdPlayArrow
                                  size={24}
                                  className="sm:w-7 sm:h-7"
                                />
                              )}
                              {localReady
                                ? "Ready! Waiting for friend..."
                                : "I'm Ready To Draw!"}
                            </button>
                          </div>
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-col items-center justify-center py-12 space-y-4">
                        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-blue-400"></div>
                        <p
                          className="text-xl text-blue-200 font-semibold"
                          style={{
                            fontFamily:
                              "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                          }}
                        >
                          Waiting for friend to join...
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Get Ready Countdown Screen */}
              {screen === "prompt" && room && (
                <div className="animate-fade-in flex flex-col items-center justify-center py-8 sm:py-12 space-y-6">
                  <p className="text-sm sm:text-base text-gray-400 uppercase tracking-widest font-bold">
                    Your prompt is
                  </p>
                  <h2
                    className="text-3xl sm:text-5xl font-bold text-yellow-300 text-center px-4"
                    style={{
                      fontFamily:
                        "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                      textShadow: "0 0 20px rgba(253,224,71,0.4)",
                    }}
                  >
                    {room.prompt}
                  </h2>

                  <div className="flex flex-col items-center gap-3 mt-4">
                    {countdown !== null && countdown > 0 ? (
                      <>
                        <div
                          key={countdown}
                          className="text-7xl sm:text-9xl font-black text-white animate-bounce"
                          style={{
                            fontFamily:
                              "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                            textShadow: "0 0 30px rgba(255,255,255,0.3)",
                          }}
                        >
                          {countdown}
                        </div>
                        <p className="text-lg text-gray-400 font-semibold">
                          Get ready to draw...
                        </p>
                      </>
                    ) : (
                      <div
                        className="text-5xl sm:text-7xl font-black text-emerald-400"
                        style={{
                          fontFamily:
                            "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                          textShadow: "0 0 30px rgba(52,211,153,0.5)",
                          animation: "pulse 0.5s ease-in-out",
                        }}
                      >
                        DRAW!
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Waiting for opponent to submit */}
              {screen === "waiting" && room?.status === "active" && (
                <div className="text-center py-8 sm:py-12 space-y-4 sm:space-y-6 animate-fade-in">
                  <div className="inline-flex items-center justify-center p-3 sm:p-4 bg-emerald-500/20 rounded-full mb-2 sm:mb-4">
                    <MdCheck
                      size={36}
                      className="text-emerald-400 sm:w-12 sm:h-12"
                    />
                  </div>
                  <h2
                    className="text-2xl sm:text-3xl font-bold text-emerald-300"
                    style={{
                      fontFamily:
                        "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                    }}
                  >
                    Drawing Submitted!
                  </h2>
                  <p className="text-lg sm:text-xl text-gray-300">
                    Waiting for friend to finish...
                  </p>
                </div>
              )}

              {/* Reveal Screen */}
              {screen === "reveal" && room && (
                <div className="animate-fade-in flex flex-col h-full">
                  <div className="text-center mb-4 sm:mb-6">
                    <p className="text-xs sm:text-sm text-gray-400 uppercase tracking-widest font-bold mb-1">
                      The Prompt was
                    </p>
                    <h2
                      className="text-2xl sm:text-3xl font-bold text-yellow-300"
                      style={{
                        fontFamily:
                          "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                      }}
                    >
                      {room.prompt}
                    </h2>
                  </div>

                  <div className="flex flex-col sm:grid sm:grid-cols-2 gap-4 sm:gap-8 flex-1">
                    <div className="flex flex-col space-y-2">
                      <div className="flex items-center justify-between">
                        <h3
                          className="text-lg sm:text-xl font-bold text-blue-300"
                          style={{
                            fontFamily:
                              "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                          }}
                        >
                          Your Drawing
                        </h3>
                      </div>
                      <div className="flex-1 bg-black/50 rounded-xl border-2 border-white/10 overflow-hidden relative shadow-lg min-h-[200px] sm:min-h-[250px]">
                        {localDrawing ? (
                          <img
                            src={localDrawing}
                            alt="yours"
                            className="absolute inset-0 w-full h-full object-contain"
                          />
                        ) : (
                          <div className="absolute inset-0 flex items-center justify-center text-gray-500 text-sm">
                            No drawing submitted
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-col space-y-2">
                      <div className="flex items-center justify-between">
                        <h3
                          className="text-lg sm:text-xl font-bold text-pink-300"
                          style={{
                            fontFamily:
                              "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                          }}
                        >
                          Friend's Drawing
                        </h3>
                      </div>
                      <div className="flex-1 bg-black/50 rounded-xl border-2 border-white/10 overflow-hidden relative shadow-lg min-h-[200px] sm:min-h-[250px]">
                        {remoteDrawing ? (
                          <img
                            src={remoteDrawing}
                            alt="friend"
                            className="absolute inset-0 w-full h-full object-contain"
                          />
                        ) : (
                          <div className="absolute inset-0 flex flex-col gap-2 items-center justify-center text-gray-500 text-sm">
                            <div className="animate-spin rounded-full h-6 w-6 border-t-2 border-b-2 border-gray-600"></div>
                            <span>Waiting for drawing...</span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="mt-6 flex flex-wrap justify-center gap-4 relative">
                    <button
                      onClick={downloadPDF}
                      disabled={isGeneratingPdf}
                      className="flex items-center gap-2 px-6 py-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-bold transition-all shadow-lg disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {isGeneratingPdf ? <AiOutlineLoading3Quarters size={20} className="animate-spin" /> : <MdDownload size={20} />}
                      {isGeneratingPdf ? "Generating..." : "Save PDF"}
                    </button>

                    {isRoomClosed ? (
                      <button
                        onClick={returnToLobby}
                        className="flex items-center gap-2 px-6 py-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition-all shadow-lg"
                      >
                        <MdReplay size={20} />
                        New Room
                      </button>
                    ) : (
                      <button
                        onClick={handlePlayAgainClick}
                        disabled={localWantPlayAgain}
                        className={`flex items-center gap-2 px-6 py-3 rounded-lg font-bold transition-all shadow-lg ${
                          localWantPlayAgain
                            ? "bg-emerald-900 text-emerald-300 cursor-default shadow-none"
                            : "bg-emerald-600 hover:bg-emerald-500 text-white"
                        }`}
                      >
                        {localWantPlayAgain ? (
                          <MdCheck size={20} />
                        ) : (
                          <MdReplay size={20} />
                        )}
                        {localWantPlayAgain
                          ? "Waiting for friend..."
                          : "Play Again"}
                      </button>
                    )}

                    {remoteWantPlayAgain && (
                      <div className="absolute -top-12 left-1/2 -translate-x-1/2 whitespace-nowrap bg-indigo-600/90 text-white px-4 py-2 rounded-lg font-bold shadow-lg animate-bounce text-sm sm:text-base border border-indigo-400/50">
                        Friend wants to play again!
                        <div className="absolute -bottom-2 left-1/2 -translate-x-1/2 border-4 border-transparent border-t-indigo-600/90"></div>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Mini HUD during drawing (Optimized for space) */}
      {screen === "drawing" && room && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-[85] flex flex-row items-center gap-3 sm:gap-6 bg-gray-900/90 backdrop-blur-md border border-gray-700/50 text-white rounded-full shadow-lg px-4 py-2 w-11/12 sm:w-auto max-w-lg justify-between sm:justify-center">
          <div className="flex flex-col overflow-hidden text-center sm:text-left">
            <span className="text-[10px] text-gray-400 uppercase tracking-widest font-bold leading-none">
              Prompt
            </span>
            <span
              className="text-xs sm:text-sm font-bold text-yellow-300 break-words line-clamp-2 max-w-[150px] sm:max-w-[250px]"
              style={{
                fontFamily: "'Comic Sans MS', 'Chalkboard SE', sans-serif",
                lineHeight: "1.2",
              }}
            >
              {room.prompt}
            </span>
          </div>

          <div className="flex items-center gap-3 sm:gap-6">
            {room.durationSeconds !== null && (
              <div className="flex items-center gap-1.5 bg-black/30 px-2 py-1 rounded-md border border-white/10">
                <MdTimer
                  size={16}
                  className={
                    timerRemainingMs < 10000
                      ? "text-red-400 animate-pulse"
                      : "text-gray-400"
                  }
                />
                <span
                  className={`text-sm sm:text-base font-mono font-bold ${
                    timerRemainingMs < 10000
                      ? "text-red-400 animate-pulse"
                      : "text-white"
                  }`}
                >
                  {timerLabel}
                </span>
              </div>
            )}

            <button
              className="px-3 py-1.5 sm:px-4 sm:py-2 rounded-full bg-indigo-600 hover:bg-indigo-500 font-bold text-xs sm:text-sm transition-colors disabled:opacity-40 disabled:cursor-not-allowed shadow-md whitespace-nowrap"
              onClick={submitDrawing}
              disabled={localSubmitted}
            >
              {localSubmitted ? "Sent" : "Done"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

// The room gets its own in-memory canvas, so a round never overwrites Solo pages
const TwoPlayerDrawingRoom = () => (
  <CanvasDataProvider persist={false}>
    <DrawingRoom />
  </CanvasDataProvider>
);

export default TwoPlayerDrawingRoom;
