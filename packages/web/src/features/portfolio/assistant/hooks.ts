import { useAccountSession } from '@components/auth/AccountSessionProvider';
import { getLocale } from '@lib/i18n';
import type {
  AssistantPositionFocus,
  PortfolioAssistantFeedback,
  PortfolioAssistantFeedbackList,
  PortfolioAssistantMessage,
  PortfolioAssistantProgress,
  PortfolioAssistantStreamEvent,
  PortfolioSource,
  SubmitPortfolioAssistantFeedbackRequest,
} from '@oggregator/protocol';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  PortfolioAssistantApiError,
  attachPortfolioAssistantStream,
  cancelPortfolioAssistantRun,
  createPortfolioAssistantThread,
  deletePortfolioAssistantThread,
  fetchPortfolioAssistantAccess,
  fetchPortfolioAssistantFeedback,
  fetchPortfolioAssistantMemory,
  fetchPortfolioAssistantMessages,
  fetchPortfolioAssistantThreads,
  forgetPortfolioAssistantMemory,
  forgetPortfolioAssistantMemoryItem,
  streamPortfolioAssistantMessage,
  submitPortfolioAssistantFeedback,
} from './api';

export const PORTFOLIO_ASSISTANT_QKEY = {
  access: (accountId: string) =>
    ['account', accountId, 'portfolio', 'assistant', 'access'] as const,
  threads: (accountId: string, source: PortfolioSource, underlying: string | null) =>
    [
      'account',
      accountId,
      'portfolio',
      'assistant',
      'threads',
      source,
      underlying ?? 'all',
    ] as const,
  messages: (accountId: string, threadId: string) =>
    ['account', accountId, 'portfolio', 'assistant', 'messages', threadId] as const,
  memory: (accountId: string) =>
    ['account', accountId, 'portfolio', 'assistant', 'memory'] as const,
  feedback: (accountId: string, threadId: string) =>
    ['account', accountId, 'portfolio', 'assistant', 'feedback', threadId] as const,
};

export function usePortfolioAssistantAccess() {
  const session = useAccountSession();
  return useQuery({
    queryKey: PORTFOLIO_ASSISTANT_QKEY.access(session.accountId ?? 'unresolved'),
    queryFn: fetchPortfolioAssistantAccess,
    enabled: session.status === 'ready',
    staleTime: 30_000,
    retry: false,
  });
}

export interface PortfolioAssistantThreadState {
  threadId: string | null;
  isLoading: boolean;
  error: Error | null;
  startNewChat: () => Promise<void>;
}

export function usePortfolioAssistantThread(
  source: PortfolioSource,
  underlying: string | null,
  enabled = true,
): PortfolioAssistantThreadState {
  const session = useAccountSession();
  const queryClient = useQueryClient();
  const accountId = session.accountId ?? 'unresolved';
  const key = PORTFOLIO_ASSISTANT_QKEY.threads(accountId, source, underlying);
  const query = useQuery({
    queryKey: key,
    queryFn: async () => {
      const existing = await fetchPortfolioAssistantThreads(source, underlying);
      return existing.threads[0] ?? createPortfolioAssistantThread({ source, underlying });
    },
    enabled: enabled && session.status === 'ready',
    retry: false,
  });

  const startNewChat = useCallback(async () => {
    if (query.data?.threadId) await deletePortfolioAssistantThread(query.data.threadId);
    await queryClient.invalidateQueries({ queryKey: key });
  }, [key, query.data?.threadId, queryClient]);

  return {
    threadId: query.data?.threadId ?? null,
    isLoading: query.isLoading,
    error: query.error,
    startNewChat,
  };
}

export interface PortfolioAssistantConversationState {
  progress: PortfolioAssistantProgress | null;
  messages: PortfolioAssistantMessage[];
  isLoading: boolean;
  isStreaming: boolean;
  error: string | null;
  errorCode: string | null;
  sendMessage: (
    message: string,
    forwardDays: number,
    positionFocus?: AssistantPositionFocus,
  ) => Promise<void>;
  stop: () => void;
}

export function usePortfolioAssistantConversation(
  threadId: string | null,
): PortfolioAssistantConversationState {
  const session = useAccountSession();
  const queryClient = useQueryClient();
  const accountId = session.accountId ?? 'unresolved';
  const key = PORTFOLIO_ASSISTANT_QKEY.messages(accountId, threadId ?? 'none');
  const query = useQuery({
    queryKey: key,
    queryFn: () => fetchPortfolioAssistantMessages(threadId!),
    enabled: threadId != null && session.status === 'ready',
    retry: false,
  });
  const [messages, setMessages] = useState<PortfolioAssistantMessage[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [progress, setProgress] = useState<PortfolioAssistantProgress | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const attachedMessageRef = useRef<string | null>(null);

  useEffect(() => {
    setMessages(query.data?.messages ?? []);
  }, [query.data?.messages, threadId]);

  // Leaving the page only detaches this view; the server keeps the reply running.
  useEffect(
    () => () => {
      attachedMessageRef.current = null;
      controllerRef.current?.abort();
    },
    [],
  );

  const onEvent = useCallback((event: PortfolioAssistantStreamEvent) => {
    if (event.type === 'progress') {
      setProgress(event.stage);
    } else if (event.type === 'message_started') {
      // A reattach replays the reply from its first delta, so drop the checkpointed text.
      setMessages((current) =>
        current.some((item) => item.messageId === event.assistantMessageId)
          ? current.map((item) =>
              item.messageId === event.assistantMessageId
                ? {
                    ...item,
                    content: '',
                    status: 'streaming',
                    evidence: event.evidence ?? null,
                    portfolioGeneratedAt: event.portfolioGeneratedAt,
                  }
                : item,
            )
          : [
              ...current,
              {
                messageId: event.assistantMessageId,
                role: 'assistant',
                content: '',
                status: 'streaming',
                portfolioGeneratedAt: event.portfolioGeneratedAt,
                createdAt: Date.now(),
                evidence: event.evidence ?? null,
              },
            ],
      );
    } else if (event.type === 'text_delta') {
      setMessages((current) =>
        current.map((item) =>
          item.messageId === event.assistantMessageId
            ? { ...item, content: item.content + event.delta }
            : item,
        ),
      );
    } else if (event.type === 'message_completed' || event.type === 'message_cancelled') {
      setMessages((current) =>
        current.map((item) =>
          item.messageId === event.assistantMessageId
            ? { ...item, status: event.type === 'message_completed' ? 'complete' : 'cancelled' }
            : item,
        ),
      );
    } else if (event.type === 'error') {
      setError(event.message);
      setErrorCode(event.code);
      setMessages((current) =>
        current.map((item) => (item.status === 'streaming' ? { ...item, status: 'failed' } : item)),
      );
    }
  }, []);

  const runStream = useCallback(
    async (open: (signal: AbortSignal) => Promise<void>) => {
      setError(null);
      setErrorCode(null);
      setIsStreaming(true);
      setProgress(null);
      const controller = new AbortController();
      controllerRef.current = controller;
      try {
        await open(controller.signal);
      } catch (caught) {
        const aborted = caught instanceof DOMException && caught.name === 'AbortError';
        const finished =
          caught instanceof PortfolioAssistantApiError && caught.code === 'run_not_found';
        if (!aborted && !finished) {
          setError(caught instanceof Error ? caught.message : 'Could not ask Hermes.');
          setErrorCode(
            caught instanceof PortfolioAssistantApiError
              ? caught.code
              : caught instanceof Error
                ? null
                : 'ask_failed',
          );
        }
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setIsStreaming(false);
          setProgress(null);
        }
        await queryClient.invalidateQueries({ queryKey: key });
      }
    },
    [key, queryClient],
  );

  const lastMessage = query.data?.messages.at(-1);
  const resumableMessageId =
    lastMessage?.role === 'assistant' && lastMessage.status === 'streaming'
      ? lastMessage.messageId
      : null;

  useEffect(() => {
    if (!threadId || !resumableMessageId || isStreaming) return;
    if (attachedMessageRef.current === resumableMessageId) return;
    attachedMessageRef.current = resumableMessageId;
    void runStream((signal) => attachPortfolioAssistantStream(threadId, signal, onEvent));
  }, [isStreaming, onEvent, resumableMessageId, runStream, threadId]);

  const sendMessage = useCallback(
    async (message: string, forwardDays: number, positionFocus?: AssistantPositionFocus) => {
      if (!threadId || isStreaming) return;
      const content = message.trim();
      if (!content) return;
      const clientMessageId = crypto.randomUUID();
      setMessages((current) => [
        ...current,
        {
          messageId: clientMessageId,
          role: 'user',
          content,
          status: 'complete',
          portfolioGeneratedAt: null,
          createdAt: Date.now(),
        },
      ]);
      await runStream((signal) =>
        streamPortfolioAssistantMessage(
          threadId,
          {
            clientMessageId,
            message: content,
            forwardDays,
            locale: getLocale(),
            ...(positionFocus ? { positionFocus } : {}),
          },
          signal,
          onEvent,
        ),
      );
    },
    [isStreaming, onEvent, runStream, threadId],
  );

  // The cancelled event arrives on the open stream; abort locally only if the server had no run.
  const stop = useCallback(() => {
    if (!threadId) return;
    void cancelPortfolioAssistantRun(threadId)
      .then((cancelled) => {
        if (!cancelled) controllerRef.current?.abort();
      })
      .catch(() => controllerRef.current?.abort());
  }, [threadId]);

  return {
    messages,
    isLoading: query.isLoading,
    isStreaming,
    progress,
    error,
    errorCode,
    sendMessage,
    stop,
  };
}

export function usePortfolioAssistantMemory(enabled = true) {
  const session = useAccountSession();
  return useQuery({
    queryKey: PORTFOLIO_ASSISTANT_QKEY.memory(session.accountId ?? 'unresolved'),
    queryFn: fetchPortfolioAssistantMemory,
    enabled: enabled && session.status === 'ready',
    staleTime: 60_000,
    retry: false,
  });
}

/** `itemId` null forgets everything. */
export function useForgetPortfolioAssistantMemory() {
  const session = useAccountSession();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (itemId: string | null) =>
      itemId == null
        ? forgetPortfolioAssistantMemory()
        : forgetPortfolioAssistantMemoryItem(itemId),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: PORTFOLIO_ASSISTANT_QKEY.memory(session.accountId ?? 'unresolved'),
      }),
  });
}

/** The caller's votes in a thread, keyed by message id. */
export function usePortfolioAssistantFeedback(threadId: string | null) {
  const session = useAccountSession();
  const query = useQuery({
    queryKey: PORTFOLIO_ASSISTANT_QKEY.feedback(
      session.accountId ?? 'unresolved',
      threadId ?? 'none',
    ),
    queryFn: () => fetchPortfolioAssistantFeedback(threadId!),
    enabled: threadId != null && session.status === 'ready',
    staleTime: 60_000,
    retry: false,
  });
  const byMessage = new Map<string, PortfolioAssistantFeedback>();
  for (const item of query.data?.feedback ?? []) byMessage.set(item.messageId, item);
  return byMessage;
}

export function useSubmitPortfolioAssistantFeedback(threadId: string, messageId: string) {
  const session = useAccountSession();
  const queryClient = useQueryClient();
  const key = PORTFOLIO_ASSISTANT_QKEY.feedback(session.accountId ?? 'unresolved', threadId);
  return useMutation({
    mutationFn: (input: SubmitPortfolioAssistantFeedbackRequest) =>
      submitPortfolioAssistantFeedback(threadId, messageId, input),
    onSuccess: (saved) => {
      queryClient.setQueryData<PortfolioAssistantFeedbackList>(key, (current) => ({
        feedback: [
          ...(current?.feedback ?? []).filter((item) => item.messageId !== saved.messageId),
          saved,
        ],
      }));
    },
  });
}
