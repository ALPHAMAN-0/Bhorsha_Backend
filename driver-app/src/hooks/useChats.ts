import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/lib/client';
import { lastId, mergeMessages, unreadCount } from '@/lib/chat';
import { livePassengers } from '@/lib/rides';
import type { ChatMessage, Ride } from '@/lib/types';
import { useInterval } from './useInterval';
import { useKept } from './useKept';

const threadKey = (rideId: number, riderId: number) => `${rideId}:${riderId}`;

/**
 * The chats with the riders of the running ride, one thread each. The socket brings messages at
 * once; every everyMs the API is asked for what it missed.
 */
export function useChats(driverId: number, ride: Ride | null, everyMs: number) {
  const [threads, setThreads] = useState<Record<string, ChatMessage[]>>({});
  const [read, setRead] = useKept<Record<string, number>>('chatRead', driverId);
  /** The thread on the screen: its messages need no notice. */
  const open = useRef<string | null>(null);
  const known = useRef(threads);

  useEffect(() => {
    known.current = threads;
  }, [threads]);

  const add = useCallback((key: string, messages: ChatMessage[]) => {
    setThreads((all) => {
      const merged = mergeMessages(all[key] ?? [], messages);
      return merged === all[key] ? all : { ...all, [key]: merged };
    });
  }, []);

  const rideId = ride?.id ?? null;
  const riders = ride
    ? livePassengers(ride)
        .map((p) => p.rider_id)
        .join()
    : '';
  const sync = useCallback(async () => {
    if (rideId === null || !riders) {
      return;
    }
    await Promise.all(
      riders.split(',').map(async (id) => {
        const riderId = Number(id);
        const key = threadKey(rideId, riderId);
        const after = lastId(known.current[key] ?? []);
        try {
          add(key, await api.messages(rideId, riderId, after));
        } catch {
          // The seat may have just closed; the next round asks again.
        }
      }),
    );
  }, [rideId, riders, add]);

  useEffect(() => {
    void sync();
  }, [sync]);
  useInterval(() => void sync(), rideId === null ? null : everyMs);

  const messagesOf = (riderId: number): ChatMessage[] =>
    rideId === null ? [] : (threads[threadKey(rideId, riderId)] ?? []);

  const unreadOf = (riderId: number): number =>
    rideId === null
      ? 0
      : unreadCount(
          messagesOf(riderId),
          read?.[threadKey(rideId, riderId)] ?? 0,
        );

  /** The driver has seen this thread. Only the running ride's marks are kept. */
  const markRead = useCallback(
    (riderId: number, messageId: number) => {
      if (rideId === null) {
        return;
      }
      setRead((marks) => {
        const mine = Object.entries(marks ?? {}).filter(([key]) =>
          key.startsWith(`${rideId}:`),
        );
        return {
          ...Object.fromEntries(mine),
          [threadKey(rideId, riderId)]: messageId,
        };
      });
    },
    [rideId, setRead],
  );

  const received = useCallback(
    (message: ChatMessage) =>
      add(threadKey(message.ride_id, message.rider_id), [message]),
    [add],
  );

  const send = useCallback(
    async (riderId: number, text: string) => {
      if (rideId !== null) {
        received(await api.sendMessage(rideId, riderId, text));
      }
    },
    [rideId, received],
  );

  const isOpen = (message: ChatMessage): boolean =>
    open.current === threadKey(message.ride_id, message.rider_id);
  const setOpenRider = useCallback(
    (riderId: number | null) => {
      open.current =
        rideId === null || riderId === null ? null : threadKey(rideId, riderId);
    },
    [rideId],
  );

  return {
    messagesOf,
    unreadOf,
    markRead,
    received,
    send,
    sync,
    isOpen,
    setOpenRider,
  };
}

export type Chats = ReturnType<typeof useChats>;
