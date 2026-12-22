/**
 * Headless voice helpers for Twiggy Genie (v2.5).
 * Supports Web Speech API (en-IN / hi-IN), MediaRecorder capture,
 * server-side Gemini audio transcription, and SpeechSynthesis playback.
 */

export type VoiceLocale = "en-IN" | "hi-IN";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

interface SpeechRecognitionInstanceLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionConstructorLike = new () => SpeechRecognitionInstanceLike;

interface VoiceWindow {
  SpeechRecognition?: SpeechRecognitionConstructorLike;
  webkitSpeechRecognition?: SpeechRecognitionConstructorLike;
  MediaRecorder?: typeof MediaRecorder;
}

function getSpeechRecognitionCtor(): SpeechRecognitionConstructorLike | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as VoiceWindow;
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechRecognitionSupported(): boolean {
  return getSpeechRecognitionCtor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export function isMediaRecorderSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as VoiceWindow).MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function"
  );
}

export interface VoiceListenerOptions {
  locale?: VoiceLocale;
  interimResults?: boolean;
  /** Keep restarting automatically on browser silence pauses until stop() is called explicitly (Gemini-style). */
  continuous?: boolean;
  onTranscript: (text: string, isFinal: boolean) => void;
  onError?: (errorCode: string) => void;
  onEnd?: () => void;
}

export interface VoiceListenerController {
  start: () => void;
  stop: () => void;
  abort: () => void;
  isListening: () => boolean;
}

export function formatVoiceTimer(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(s / 60);
  const secs = s % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function createVoiceListener(options: VoiceListenerOptions): VoiceListenerController {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    throw new Error("Web Speech Recognition is not supported in this browser.");
  }

  const keepAlive = options.continuous ?? true;
  let shouldKeepListening = false;
  let active = false;
  let restartTimer: number | null = null;
  let accumulatedFinal = "";
  let sessionFinal = "";
  let recognition: SpeechRecognitionInstanceLike | null = null;

  const clearRestart = () => {
    if (restartTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(restartTimer);
      restartTimer = null;
    }
  };

  const spawnInstance = () => {
    const inst = new Ctor();
    inst.lang = options.locale ?? "en-IN";
    inst.interimResults = options.interimResults ?? true;
    inst.continuous = keepAlive;
    inst.maxAlternatives = 1;
    sessionFinal = "";

    inst.onresult = (event: SpeechRecognitionEventLike) => {
      let finals = "";
      let interim = "";
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        const chunk = (result[0]?.transcript ?? "").trim();
        if (!chunk) continue;
        if (result.isFinal) {
          finals = finals ? `${finals} ${chunk}` : chunk;
        } else {
          interim = interim ? `${interim} ${chunk}` : chunk;
        }
      }
      sessionFinal = finals;
      const combined = [accumulatedFinal, sessionFinal, interim]
        .filter((part) => part && part.trim())
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (combined) {
        options.onTranscript(combined, !interim);
      }
    };

    inst.onerror = (event: SpeechRecognitionErrorEventLike) => {
      const code = event.error || "speech_error";
      // Ignore harmless pause timeouts when continuous mode is active — onend will seamlessly restart
      if (keepAlive && shouldKeepListening && (code === "no-speech" || code === "aborted")) {
        return;
      }
      if (code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture") {
        shouldKeepListening = false;
        active = false;
        clearRestart();
        options.onError?.(code);
        return;
      }
      options.onError?.(code);
    };

    inst.onend = () => {
      // Preserve finalized words from this browser recognition segment before auto-restarting
      if (sessionFinal) {
        accumulatedFinal = accumulatedFinal
          ? `${accumulatedFinal} ${sessionFinal}`.replace(/\s+/g, " ").trim()
          : sessionFinal;
        sessionFinal = "";
      }
      if (keepAlive && shouldKeepListening) {
        clearRestart();
        restartTimer = window.setTimeout(() => {
          if (!shouldKeepListening) return;
          try {
            spawnInstance();
            recognition?.start();
          } catch {
            // Try once more after short backoff if engine was still winding down
            restartTimer = window.setTimeout(() => {
              if (!shouldKeepListening) return;
              try {
                spawnInstance();
                recognition?.start();
              } catch {
                shouldKeepListening = false;
                active = false;
                options.onEnd?.();
              }
            }, 300);
          }
        }, 120);
        return;
      }
      active = false;
      options.onEnd?.();
    };

    recognition = inst;
  };

  return {
    start: () => {
      shouldKeepListening = true;
      active = true;
      accumulatedFinal = "";
      sessionFinal = "";
      clearRestart();
      spawnInstance();
      recognition?.start();
    },
    stop: () => {
      shouldKeepListening = false;
      active = false;
      clearRestart();
      try {
        recognition?.stop();
      } catch {
        // ignore if already stopped
      }
    },
    abort: () => {
      shouldKeepListening = false;
      active = false;
      clearRestart();
      try {
        recognition?.abort();
      } catch {
        // ignore if already stopped
      }
    },
    isListening: () => active,
  };
}

export interface AudioRecorderController {
  start: () => Promise<void>;
  stop: () => Promise<Blob>;
  cancel: () => void;
  isRecording: () => boolean;
}

export function createAudioRecorder(): AudioRecorderController {
  if (!isMediaRecorderSupported()) {
    throw new Error("MediaRecorder audio capture is not supported in this browser.");
  }

  let stream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  let chunks: BlobPart[] = [];
  let recording = false;

  const cleanupStream = () => {
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      stream = null;
    }
  };

  const pickMimeType = (): string => {
    const candidates = [
      "audio/webm;codecs=opus",
      "audio/webm",
      "audio/ogg;codecs=opus",
      "audio/mp4",
    ];
    for (const mime of candidates) {
      if (typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(mime)) {
        return mime;
      }
    }
    return "";
  };

  return {
    start: async () => {
      if (recording) return;
      chunks = [];
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = pickMimeType();
      recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      };
      recorder.start();
      recording = true;
    },
    stop: () =>
      new Promise<Blob>((resolve, reject) => {
        if (!recorder || !recording) {
          cleanupStream();
          reject(new Error("Audio recorder is not active."));
          return;
        }
        const activeRecorder = recorder;
        activeRecorder.onstop = () => {
          const mimeType = activeRecorder.mimeType || "audio/webm";
          const blob = new Blob(chunks, { type: mimeType });
          chunks = [];
          recorder = null;
          recording = false;
          cleanupStream();
          resolve(blob);
        };
        activeRecorder.onerror = () => {
          chunks = [];
          recorder = null;
          recording = false;
          cleanupStream();
          reject(new Error("Audio recording failed."));
        };
        activeRecorder.stop();
      }),
    cancel: () => {
      if (recorder && recording) {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.stop();
      }
      chunks = [];
      recorder = null;
      recording = false;
      cleanupStream();
    },
    isRecording: () => recording,
  };
}

export interface TranscribeVoiceOptions {
  apiBaseUrl: string;
  token: string;
  locale?: VoiceLocale;
}

export interface VoiceTranscribeResult {
  transcript: string;
  locale: VoiceLocale;
  provider: string;
}

export async function transcribeVoiceAudio(
  blob: Blob,
  options: TranscribeVoiceOptions,
): Promise<VoiceTranscribeResult> {
  const base = options.apiBaseUrl.replace(/\/+$/, "");
  const form = new FormData();
  const ext = blob.type.includes("ogg")
    ? "ogg"
    : blob.type.includes("mp4")
      ? "mp4"
      : blob.type.includes("wav")
        ? "wav"
        : "webm";
  form.append("audio", blob, `voice.${ext}`);
  form.append("locale", options.locale ?? "en-IN");

  const resp = await fetch(`${base}/api/genie/voice-transcribe`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.token}`,
    },
    body: form,
  });

  if (!resp.ok) {
    const detail = await resp.text().catch(() => "");
    throw new Error(detail || `Voice transcription failed (${resp.status}).`);
  }
  return (await resp.json()) as VoiceTranscribeResult;
}

export interface SpeakTextOptions {
  lang?: VoiceLocale;
  rate?: number;
  onEnd?: () => void;
}

export function stopSpeaking(): void {
  if (!isSpeechSynthesisSupported()) return;
  window.speechSynthesis.cancel();
}

export function speakText(text: string, options: SpeakTextOptions = {}): void {
  if (!isSpeechSynthesisSupported()) return;
  const cleaned = text.trim();
  if (!cleaned) return;
  window.speechSynthesis.cancel();

  const utterance = new SpeechSynthesisUtterance(cleaned);
  utterance.lang = options.lang ?? "en-IN";
  utterance.rate = options.rate ?? 1.0;

  const voices = window.speechSynthesis.getVoices();
  const matched =
    voices.find((v) => v.lang.toLowerCase() === utterance.lang.toLowerCase()) ??
    voices.find((v) => v.lang.toLowerCase().startsWith(utterance.lang.slice(0, 2).toLowerCase()));
  if (matched) {
    utterance.voice = matched;
  }

  if (options.onEnd) {
    utterance.onend = () => options.onEnd?.();
    utterance.onerror = () => options.onEnd?.();
  }
  window.speechSynthesis.speak(utterance);
}
