import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Loader2,
  MessageSquare,
  Plus,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/apiClient';
import type { MateConversation, MateMessage } from '../types/pingmate';
import { SafeMarkdown } from './SafeMarkdown';

const SUGGESTED_PROMPTS = [
  'What deadlines are coming up next based on my saved notices and tasks?',
  'Which subjects should I focus on first, and what records support that?',
  'Summarize my unacknowledged notices and what actions they require.',
  'How close am I to my target CGPA based on my recorded semesters?',
];

function MateChatSurface({
  compact = false,
  demoMode = false,
}: {
  compact?: boolean;
  demoMode?: boolean;
}) {
  const [conversations, setConversations] = useState<MateConversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [messages, setMessages] = useState<MateMessage[]>([]);
  const [input, setInput] = useState('');
  const [loadingInit, setLoadingInit] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const sendAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoadingInit(true);
    apiRequest<{ conversations: MateConversation[] }>('/api/mate/conversations', {
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!active) return;
        const convList = Array.isArray(res?.conversations) ? res.conversations : [];
        setConversations(convList);
        if (convList[0]) {
          setActiveConvId(convList[0].id);
          const msgRes = await apiRequest<{ messages: MateMessage[] }>(
            `/api/mate/conversations/${convList[0].id}/messages`,
            { signal: controller.signal },
          );
          if (active) {
            setMessages(Array.isArray(msgRes?.messages) ? msgRes.messages : []);
          }
        }
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (active) setError(err instanceof Error ? err.message : 'Unable to load Mate.');
      })
      .finally(() => {
        if (active) setLoadingInit(false);
      });

    return () => {
      active = false;
      controller.abort();
      sendAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, sending]);

  const selectConversation = async (id: number) => {
    setActiveConvId(id);
    setError(null);
    setLoadingInit(true);
    try {
      const msgRes = await apiRequest<{ messages: MateMessage[] }>(
        `/api/mate/conversations/${id}/messages`,
      );
      setMessages(Array.isArray(msgRes?.messages) ? msgRes.messages : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load conversation messages.');
    } finally {
      setLoadingInit(false);
    }
  };

  const handleNewChat = () => {
    sendAbortRef.current?.abort();
    setActiveConvId(null);
    setMessages([]);
    setError(null);
    setSending(false);
  };

  const sendMessage = async (textToSend: string) => {
    const clean = textToSend.trim();
    if (!clean || sending) return;
    setError(null);
    setSending(true);
    setInput('');

    const controller = new AbortController();
    sendAbortRef.current = controller;

    try {
      const res = await apiRequest<{
        conversationId: number;
        userMessage: MateMessage;
        assistantMessage: MateMessage;
      }>('/api/mate/chat', {
        method: 'POST',
        body: {
          conversationId: activeConvId ?? undefined,
          message: clean,
        },
        signal: controller.signal,
        timeoutMs: 55_000,
      });

      if (!res?.userMessage || !res?.assistantMessage) {
        throw new Error('Mate returned an incomplete response. Please try again.');
      }

      setMessages((prev) => [...prev, res.userMessage, res.assistantMessage]);

      if (!activeConvId && res.conversationId) {
        setActiveConvId(res.conversationId);
        void apiRequest<{ conversations: MateConversation[] }>('/api/mate/conversations')
          .then((convList) => {
            if (Array.isArray(convList?.conversations)) {
              setConversations(convList.conversations);
            }
          })
          .catch(() => {
            // Non-fatal sidebar refresh
          });
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(err instanceof Error ? err.message : 'Mate could not respond right now.');
      setInput(clean);
    } finally {
      setSending(false);
      if (sendAbortRef.current === controller) {
        sendAbortRef.current = null;
      }
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  return (
    <div
      className={`flex ${
        compact ? 'h-[500px]' : 'h-[620px]'
      } overflow-hidden rounded-xl border border-[#DCD8CA] bg-[#FCFBF7]`}
    >
      {!compact && (
        <aside className="hidden w-64 shrink-0 flex-col border-r border-[#E7E3D7] bg-[#F5F3EB]/60 p-4 md:flex">
          <button
            type="button"
            onClick={handleNewChat}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#879B83] px-3 py-2 text-xs font-semibold text-white hover:bg-[#758A71]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New conversation</span>
          </button>

          <div className="mt-4 flex-1 space-y-1 overflow-y-auto">
            {conversations.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => void selectConversation(c.id)}
                className={`block w-full truncate rounded-lg px-3 py-2 text-left text-xs ${
                  activeConvId === c.id
                    ? 'bg-[#FCFBF7] font-semibold text-[#181C19]'
                    : 'text-[#484F49] hover:bg-[#ECE9DD]'
                }`}
              >
                {c.title}
              </button>
            ))}
          </div>
        </aside>
      )}

      <div className="flex flex-1 flex-col">
        <div className="flex items-center justify-between border-b border-[#E7E3D7] px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Sparkles className="h-4 w-4 text-[#5D7559]" aria-hidden="true" />
            <span className="font-serif text-base font-medium text-[#181C19]">Mate</span>
            <span className="text-xs text-[#666D66]">
              {demoMode
                ? '· Rule-based Demo Assistant (Gemini AI paused; strictly DB-grounded)'
                : '· Grounded in your private records'}
            </span>
          </div>
          {compact && (
            <button
              type="button"
              onClick={handleNewChat}
              className="text-xs font-medium text-[#2F452D] hover:underline"
            >
              New chat
            </button>
          )}
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {loadingInit ? (
            <div className="flex items-center gap-2 text-sm text-[#666D66]">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Loading conversation...</span>
            </div>
          ) : messages.length === 0 ? (
            <div className="space-y-4 py-4">
              <p className="text-sm leading-relaxed text-[#484F49]">
                Ask me about your uploaded notices, upcoming deadlines, open tasks, grades, or
                which subjects need focus. I only reference records saved in your account.
              </p>
              <div className="grid grid-cols-1 gap-2">
                {SUGGESTED_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void sendMessage(prompt)}
                    className="rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-left text-xs text-[#181C19] transition-colors hover:bg-[#E5EBE3]/60"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                    msg.role === 'user'
                      ? 'whitespace-pre-wrap bg-[#879B83] text-white'
                      : 'border border-[#E7E3D7] bg-[#F5F3EB]/70 text-[#181C19]'
                  }`}
                >
                  {msg.role === 'assistant' ? (
                    <SafeMarkdown content={msg.content} />
                  ) : (
                    msg.content
                  )}
                </div>
              </div>
            ))
          )}

          {sending && (
            <div className="flex items-center gap-2 text-xs text-[#666D66]">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#5D7559]" aria-hidden="true" />
              <span>Mate is reviewing your records...</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-[#E2ABA4] bg-[#FDF1EF] p-3 text-xs text-[#6B1F17]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          <div ref={bottomRef} />
        </div>

        <form onSubmit={handleSubmit} className="flex items-center gap-2 border-t border-[#E7E3D7] p-4">
          <input
            type="text"
            value={input}
            disabled={sending}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask Mate about your notices, tasks, or grades..."
            className="flex-1 rounded-lg border border-[#DCD8CA] bg-[#F5F3EB]/60 px-3.5 py-2.5 text-sm text-[#181C19] focus:border-[#879B83] focus:bg-[#FCFBF7] focus:outline-none"
          />
          <button
            type="submit"
            disabled={sending || !input.trim()}
            aria-label="Send message to Mate"
            className="inline-flex items-center justify-center rounded-lg bg-[#F36F61] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#E25B4D] disabled:opacity-45"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      </div>
    </div>
  );
}

export function MatePage({ demoMode = false }: { demoMode?: boolean }) {
  return (
    <div className="space-y-6">
      <div className="space-y-1 border-b border-[#DCD8CA] pb-5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h1 className="font-serif text-3xl font-medium text-[#181C19]">Mate AI Companion</h1>
          {demoMode && (
            <span className="rounded border border-[#C8D4C5] bg-[#E5EBE3]/70 px-2.5 py-0.5 text-xs font-medium text-[#2F452D]">
              Rule-based Demo Mode (Gemini AI paused)
            </span>
          )}
        </div>
        <p className="text-sm text-[#484F49]">
          {demoMode
            ? 'Deterministic, database-grounded assistant referencing only your saved notices, tasks, and academic records'
            : 'Private, calm guidance grounded exclusively in your notices, tasks, and grades'}
        </p>
      </div>

      <MateChatSurface demoMode={demoMode} />
    </div>
  );
}

export function FloatingMateDrawer({ demoMode = false }: { demoMode?: boolean }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      {open && (
        <div className="fixed right-4 bottom-20 z-40 w-[min(420px,calc(100vw-2rem))] shadow-xl">
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close Mate chat"
              className="absolute top-2.5 right-2.5 z-10 rounded-lg border border-[#DCD8CA] bg-[#FCFBF7] p-1 text-[#484F49]"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
            <MateChatSurface compact demoMode={demoMode} />
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-label={open ? 'Close Mate assistant' : 'Open Mate assistant'}
        className="fixed right-5 bottom-5 z-40 inline-flex items-center gap-2 rounded-full bg-[#879B83] px-5 py-3 text-sm font-semibold text-white shadow-md transition-transform hover:scale-[1.02] hover:bg-[#758A71]"
      >
        <MessageSquare className="h-4 w-4" aria-hidden="true" />
        <span>Ask Mate</span>
      </button>
    </>
  );
}
