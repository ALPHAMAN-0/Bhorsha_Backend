import type { ChatMessage } from './types';

/** Both sources (the socket and GET /rides/:id/chat) merged: oldest first, each message once. */
export function mergeMessages(
  known: ChatMessage[],
  more: ChatMessage[],
): ChatMessage[] {
  const byId = new Map([...known, ...more].map((m) => [m.id, m]));
  return byId.size === known.length
    ? known
    : [...byId.values()].sort((a, b) => a.id - b.id);
}

export function lastId(messages: ChatMessage[]): number {
  return messages.at(-1)?.id ?? 0;
}

/** Messages from the rider that the driver has not opened yet. */
export function unreadCount(messages: ChatMessage[], readUpTo: number): number {
  return messages.filter((m) => m.from === 'RIDER' && m.id > readUpTo).length;
}
