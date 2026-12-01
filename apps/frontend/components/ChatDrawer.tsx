"use client";

import { memo, useCallback, useState, useEffect, useRef } from "react";
import { API_URL, ATHLETE_ID, fetcher } from "@/lib/api";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useChatDrawer } from "@/components/ChatContext";


interface Message {
  role: "user" | "assistant";
  content: string;
  attachmentName?: string;
  actionItems?: string[];
}

interface Attachment {
  type: "image" | "csv";
  name: string;
  data: string; // data URL for image, raw text for csv
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_CSV_BYTES = 500 * 1024;

const SUGGESTED = [
  "What did I do last week?",
  "How is my HRV trending?",
  "What's my workout today and why?",
];

// Only the newest messages are rendered up front; older ones load on demand.
// A long-running thread otherwise puts hundreds of markdown-rendered bubbles
// in the DOM, which makes the page slow to open and slow to type into.
const INITIAL_VISIBLE = 50;
const LOAD_MORE_STEP = 50;

// One chat bubble. Memoised so that typing in the input (which re-renders
// ChatDrawer on every keystroke) and streaming into the last message don't
// re-parse the markdown of every other message. `message` keeps its identity
// unless that message itself changed.
const MessageBubble = memo(function MessageBubble({
  message: m,
  loading,
  onFollowUp,
}: {
  message: Message;
  loading: boolean;
  onFollowUp: (item: string) => void;
}) {
  return (
    <div className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
      {m.role === "user" ? (
        <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-orange px-4 py-3 text-sm font-semibold text-white leading-relaxed">
          {m.attachmentName && (
            <div className="mb-1 flex items-center gap-1 text-xs font-medium text-white/80">
              <span>📎</span>
              <span>{m.attachmentName}</span>
            </div>
          )}
          {m.content}
        </div>
      ) : (
        <div className="max-w-[90%] rounded-2xl rounded-bl-sm bg-bg-assistant border border-border px-4 py-3 text-sm text-text overflow-x-auto">
          {m.content ? (
            <div className="prose-chat">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {m.content}
              </ReactMarkdown>
            </div>
          ) : (
            // Empty bubble — waiting for first chunk, status renders above
            <span className="inline-flex gap-2 items-center">
              <span className="w-2 h-2 rounded-full bg-teal animate-bounce [animation-delay:0ms]" />
              <span className="w-2 h-2 rounded-full bg-teal animate-bounce [animation-delay:150ms]" />
              <span className="w-2 h-2 rounded-full bg-teal animate-bounce [animation-delay:300ms]" />
            </span>
          )}
          {m.actionItems && m.actionItems.length > 0 && (
            <div className="mt-3 pt-3 border-t border-border flex flex-col gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-muted/70">
                Follow up
              </span>
              {m.actionItems.map((item, idx) => (
                <button
                  key={idx}
                  type="button"
                  disabled={loading}
                  onClick={() => onFollowUp(item)}
                  className="text-left text-xs font-medium text-teal hover:text-teal/80 hover:underline disabled:opacity-50"
                >
                  → {item}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export function ChatDrawer() {
  const { isOpen, close } = useChatDrawer();

  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  // Index of the first message that is rendered (older ones are collapsed).
  const [startIndex, setStartIndex] = useState(0);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [statusTexts, setStatusTexts] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Resolve the athlete's active thread (server-side — athlete_profiles.
  // active_chat_thread_id, see agents/chat/threads.ts) and hydrate its
  // history on mount, so a follow-up after a reload or from another
  // device continues the same conversation instead of silently starting a
  // new one. No thread list/switcher — "Clear context" below is the only
  // way to move to a different thread.
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(
          `${API_URL}/chat/threads/active?athleteId=${ATHLETE_ID}`,
        );
        if (!res.ok) throw new Error("could not resolve active thread");
        const data = (await res.json()) as {
          threadId: string;
          messages: { role: "user" | "assistant"; content: string }[];
        };
        setThreadId(data.threadId);
        setMessages(
          data.messages.map((m) => ({ role: m.role, content: m.content })),
        );
        setStartIndex(Math.max(0, data.messages.length - INITIAL_VISIBLE));
      } catch {
        // Leave threadId null — send()'s getOrCreateThread() falls back to
        // resolving it lazily if the athlete sends before this settles.
      }
    })();
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  // Focus input when drawer opens
  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 300);
    }
  }, [isOpen]);

  // Auto-resize textarea as content grows
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [input]);

  // Close on Escape
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [close]);

  // Falls back to resolving the active thread if the mount effect above
  // hasn't settled yet (e.g. the athlete types and hits send immediately).
  // Deliberately the same GET /active as the mount effect, not POST
  // /threads — that endpoint means "start a new thread" (Clear context).
  async function getOrCreateThread(): Promise<string> {
    if (threadId) return threadId;
    const res = await fetch(
      `${API_URL}/chat/threads/active?athleteId=${ATHLETE_ID}`,
    );
    if (!res.ok) throw new Error(`Could not resolve thread (${res.status})`);
    const data = await res.json();
    setThreadId(data.threadId);
    return data.threadId;
  }

  async function clearContext() {
    if (loading) return;
    try {
      const res = await fetch(`${API_URL}/chat/threads`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ athleteId: ATHLETE_ID }),
      });
      if (!res.ok) throw new Error(`Could not start thread (${res.status})`);
      const data = await res.json();
      setThreadId(data.threadId);
      setMessages([]);
      setStartIndex(0);
      setStatusTexts([]);
      setError(null);
    } catch {
      setError("Could not start a new conversation. Try again.");
    }
  }

  function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const isCsv =
      file.type === "text/csv" || file.name.toLowerCase().endsWith(".csv");
    const isImage = file.type.startsWith("image/");

    if (!isCsv && !isImage) {
      setError("Only images and CSV files are supported.");
      return;
    }
    if (isImage && file.size > MAX_IMAGE_BYTES) {
      setError("Image is too large (max 5MB).");
      return;
    }
    if (isCsv && file.size > MAX_CSV_BYTES) {
      setError("CSV is too large (max 500KB).");
      return;
    }

    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      setAttachment({
        type: isImage ? "image" : "csv",
        name: file.name,
        data: reader.result as string,
      });
    };
    reader.onerror = () => setError("Could not read the selected file.");
    if (isImage) reader.readAsDataURL(file);
    else reader.readAsText(file);
  }

  const sendSeq = useRef(0);

  async function send(overrideMessage?: string) {
    const messageText = (overrideMessage ?? input).trim();
    if ((!messageText && !attachment) || loading) return;
    const userMessage = messageText;
    const outgoingAttachment = attachment;
    // A later send supersedes this one: the server keeps the old stream open after `done` (notebook extraction),
    // and its late `finally` must not clear the newer send's loading state.
    const mySend = ++sendSeq.current;
    setInput("");
    setAttachment(null);
    setError(null);
    setMessages((prev) => [
      ...prev,
      {
        role: "user",
        content: userMessage,
        attachmentName: outgoingAttachment?.name,
      },
    ]);
    setLoading(true);

    // Add an empty assistant message that we'll fill in as chunks arrive
    setMessages((prev) => [...prev, { role: "assistant", content: "" }]);
    setStatusTexts([]);

    try {
      const tid = await getOrCreateThread();
      const res = await fetch(`${API_URL}/chat/threads/${tid}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: userMessage,
          attachment: outgoingAttachment ?? undefined,
        }),
      });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      if (!res.body) throw new Error("No response body");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          try {
            const event = JSON.parse(line.slice(6)) as {
              type: string;
              text?: string;
              message?: string;
              items?: string[];
            };
            if (event.type === "chunk" && event.text) {
              setStatusTexts([]);
              setMessages((prev) => {
                const updated = [...prev];
                updated[updated.length - 1] = {
                  ...updated[updated.length - 1],
                  role: "assistant",
                  content: updated[updated.length - 1].content + event.text!,
                };
                return updated;
              });
            } else if (event.type === "status" && event.text) {
              setStatusTexts((prev) => [...prev, event.text!]);
            } else if (event.type === "action_items" && event.items?.length) {
              setMessages((prev) => {
                const updated = [...prev];
                updated[updated.length - 1] = {
                  ...updated[updated.length - 1],
                  actionItems: event.items,
                };
                return updated;
              });
            } else if (event.type === "done") {
              // The reply is complete; the server may still be extracting notebook facts after this event.
              if (sendSeq.current === mySend) {
                setLoading(false);
                setStatusTexts([]);
              }
            } else if (event.type === "error") {
              throw new Error(event.message ?? "Agent error");
            }
          } catch {
            // ignore malformed SSE lines
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Something went wrong.";
      setError(msg);
      // Remove both the user message and the empty assistant message
      setMessages((prev) => prev.slice(0, -2));
      setInput(userMessage);
      setAttachment(outgoingAttachment);
    } finally {
      if (sendSeq.current === mySend) {
        setLoading(false);
        setStatusTexts([]);
      }
    }
  }

  // Stable identity for the memoised bubbles: always calls the latest send().
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });
  const onFollowUp = useCallback((item: string) => {
    void sendRef.current(item);
  }, []);

  return (
    <>
      {/* Backdrop */}
      <div
        aria-hidden="true"
        onClick={close}
        className={`fixed inset-0 z-40 bg-black/40 backdrop-blur-sm transition-opacity duration-300 ${
          isOpen
            ? "opacity-100 pointer-events-auto"
            : "opacity-0 pointer-events-none"
        }`}
      />

      {/* Drawer panel */}
      <div
        role="dialog"
        aria-label="Coach chat"
        className={`fixed top-14 right-0 bottom-0 z-50 w-full sm:w-[820px] flex flex-col bg-bg border-l border-border shadow-2xl transition-transform duration-300 ease-in-out ${
          isOpen ? "translate-x-0" : "translate-x-full"
        }`}
      >
        {/* Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4 min-h-0">
          {messages.length === 0 && (
            <div className="flex flex-col items-center justify-center h-full gap-4">
              <p className="text-base font-semibold text-teal">
                Ask your coach anything
              </p>
              <div className="flex flex-col gap-2 text-sm w-full">
                {SUGGESTED.map((q) => (
                  <button
                    key={q}
                    onClick={() => setInput(q)}
                    className="rounded-xl border border-border hover:bg-mint/40 px-4 py-2.5 text-text font-medium transition-colors text-left"
                  >
                    {q}
                  </button>
                ))}
              </div>
            </div>
          )}

          {startIndex > 0 && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() =>
                  setStartIndex((s) => Math.max(0, s - LOAD_MORE_STEP))
                }
                className="rounded-full border border-border px-4 py-1.5 text-xs font-medium text-muted hover:text-text hover:bg-border/40 transition-colors"
              >
                Show earlier messages ({startIndex} hidden)
              </button>
            </div>
          )}

          {messages.slice(startIndex).map((m, i) => (
            <MessageBubble
              key={startIndex + i}
              message={m}
              loading={loading}
              onFollowUp={onFollowUp}
            />
          ))}

          {statusTexts.length > 0 && (
            <div className="flex justify-start">
              <div className="flex flex-col gap-0.5 pl-1">
                {statusTexts.map((s, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-1.5 text-[11px] font-mono text-muted/70"
                  >
                    <span className="text-teal/60">›</span>
                    <span>{s}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        {/* Input */}
        <div className="shrink-0 px-4 py-3 border-t border-border bg-bg-card">
          {attachment && (
            <div className="mb-2 flex items-center gap-2 rounded-lg border border-border bg-bg px-3 py-1.5 text-xs font-medium text-text w-fit">
              <span>📎</span>
              <span className="truncate max-w-[240px]">{attachment.name}</span>
              <button
                type="button"
                onClick={() => setAttachment(null)}
                className="text-muted hover:text-text"
                aria-label="Remove attachment"
              >
                ×
              </button>
            </div>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
            className="flex gap-2 items-end"
          >
            <button
              type="button"
              onClick={close}
              className="w-9 h-9 flex items-center justify-center rounded-xl border border-border text-muted hover:text-text hover:bg-border/40 transition-colors shrink-0"
              aria-label="Close chat"
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
                <path
                  d="M1 1l12 12M13 1L1 13"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
            </button>
            <button
              type="button"
              onClick={clearContext}
              disabled={loading || messages.length === 0}
              className="w-9 h-9 flex items-center justify-center rounded-xl border border-border text-muted hover:text-text hover:bg-border/40 transition-colors shrink-0 disabled:opacity-50"
              aria-label="Clear context — start a new conversation"
              title="Clear context — start a new conversation"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                <path
                  d="M3 12a9 9 0 1 0 2.64-6.36M3 12V5m0 7h7"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*,.csv,text/csv"
              onChange={handleFileSelect}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={loading}
              className="w-9 h-9 flex items-center justify-center rounded-xl border border-border text-muted hover:text-text hover:bg-border/40 transition-colors shrink-0 disabled:opacity-50"
              aria-label="Attach a file"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                <path
                  d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <textarea
              ref={inputRef}
              rows={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder="Ask your coach…"
              disabled={loading}
              className="flex-1 rounded-xl bg-bg border border-border focus:border-teal focus:outline-none px-4 py-2.5 text-sm text-text placeholder:text-muted font-medium disabled:opacity-50 resize-none overflow-hidden leading-snug max-h-48"
            />
            <button
              type="submit"
              disabled={(!input.trim() && !attachment) || loading}
              className="rounded-xl bg-orange hover:bg-peach disabled:opacity-40 px-5 py-2 text-sm font-semibold text-white transition-colors"
            >
              Send
            </button>
          </form>
          {error && (
            <p className="mt-2 text-xs text-peach font-medium">{error}</p>
          )}
        </div>
      </div>
    </>
  );
}
