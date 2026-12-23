'use client';

import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { lastId } from '@/lib/chat';
import { formatTime } from '@/lib/messages';
import { riderName } from '@/lib/rides';
import type { Passenger } from '@/lib/types';
import { useDriver } from './DriverProvider';
import { ErrorText } from './ui';

/** The API's limit for one message. */
const MAX_LENGTH = 500;

/** The chat with one rider. Neither side sees the other's phone number. */
export function ChatPanel({ passenger }: { passenger: Passenger }) {
  const { chats, clearNews } = useDriver();
  const { setOpenRider, markRead } = chats;
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const log = useRef<HTMLDivElement>(null);
  const riderId = passenger.rider_id;
  const name = riderName(passenger);
  const messages = chats.messagesOf(riderId);
  const newest = lastId(messages);

  useEffect(() => {
    setOpenRider(riderId);
    clearNews(); // "New message from …" is answered by opening the chat
    return () => setOpenRider(null);
  }, [riderId, setOpenRider, clearNews]);

  useEffect(() => {
    if (newest > 0) {
      markRead(riderId, newest);
    }
    log.current?.scrollTo({ top: log.current.scrollHeight });
  }, [riderId, newest, markRead]);

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = text.trim();
    if (!message) {
      return;
    }
    void run(async () => {
      await chats.send(riderId, message);
      setText('');
    });
  }

  return (
    <div className="chat">
      {messages.length === 0 ? (
        <p className="muted">No messages yet.</p>
      ) : (
        <div
          ref={log}
          className="log"
          role="log"
          aria-label={`Messages with ${name}`}
          tabIndex={0}
        >
          <ol>
            {messages.map((m) => (
              <li
                key={m.id}
                className={m.from === 'DRIVER' ? 'mine' : undefined}
              >
                <span className="sr-only">
                  {m.from === 'DRIVER' ? 'You' : name}:{' '}
                </span>
                {m.text}
                <time dateTime={m.sent_at}>{formatTime(m.sent_at)}</time>
              </li>
            ))}
          </ol>
        </div>
      )}
      {messages.some((m) => m.masked) && (
        <p className="muted">Phone numbers and emails are hidden in chats.</p>
      )}
      <form className="inline" onSubmit={send}>
        <input
          aria-label={`Message to ${name}`}
          placeholder={`Message ${name}`}
          autoComplete="off"
          maxLength={MAX_LENGTH}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" disabled={busy || !text.trim()}>
          Send
        </button>
      </form>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
