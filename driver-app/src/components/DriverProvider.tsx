'use client';

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { type Chats, useChats } from '@/hooks/useChats';
import { useDriverSocket } from '@/hooks/useDriverSocket';
import { useDriverState } from '@/hooks/useDriverState';
import { type Heartbeat, useHeartbeat } from '@/hooks/useHeartbeat';
import { type JoinRequests, useJoinRequests } from '@/hooks/useJoinRequests';
import { useLoad } from '@/hooks/useLoad';
import { type Offers, useOffers } from '@/hooks/useOffers';
import { api } from '@/lib/client';
import { serverClock } from '@/lib/clock';
import { offerEndWords } from '@/lib/offers';
import { takesJoinRequests } from '@/lib/rides';
import { loadSession, type Session, SESSION_KEY } from '@/lib/session';
import { isOfferOpen } from '@/lib/sharing';
import type {
  DriverProfile,
  DriverStatus,
  OfferEnd,
  Place,
  Ride,
  RouteOffer,
} from '@/lib/types';

/** How often the API is asked, with the socket (which tells of changes) and without it. */
const STATE_MS = { live: 15_000, alone: 5_000 };
/** Not much slower with the socket: when dispatch is off, nothing tells of new rides. */
const OFFERS_MS = { live: 4_000, alone: 3_000 };
/** A rider who asks to join waits only 12 seconds for the answer. */
const JOINS_MS = { live: 6_000, alone: 3_000 };
const CHATS_MS = { live: 20_000, alone: 5_000 };

/** info goes away by itself; alert stays until the driver closes it. */
export type NoticeKind = 'info' | 'alert';
export interface Notice {
  text: string;
  kind: NoticeKind;
  at: number;
}

interface Driver {
  session: Session;
  /** null until the first answer. */
  profile: DriverProfile | null;
  ride: Ride | null;
  online: boolean;
  /** The API can't be reached, or it refuses to answer. */
  error: string | null;
  /** Reads the profile and the ride again. */
  refresh: () => Promise<void>;
  setStatus: (status: DriverStatus) => Promise<void>;
  heartbeat: Heartbeat;
  /** A page needs the location even while the driver is offline. Returns how to stop. */
  wantLocation: () => () => void;
  demoPlace: Place | null;
  setDemoPlace: (place: Place | null) => void;
  offers: Offers;
  joins: JoinRequests;
  /** The driver's open offer of seats; undefined until the API has answered. */
  routeOffer: RouteOffer | null | undefined;
  readRouteOffer: () => Promise<void>;
  chats: Chats;
  /** Counts the ride:handover hints: the list of broken-down rides nearby has changed. */
  handoverHints: number;
  notice: Notice | null;
  say: (text: string, kind?: NoticeKind) => void;
  /** Closes the message on the screen. */
  hush: () => void;
  /** The driver went on to the next thing, so info is out of date; an alert stays. */
  clearNews: () => void;
}

const DriverContext = createContext<Driver | null>(null);

/** What every page of the logged-in app shares. */
export function useDriver(): Driver {
  const driver = useContext(DriverContext);
  if (!driver) {
    throw new Error('useDriver needs a DriverProvider around it');
  }
  return driver;
}

/** Sends anyone who isn't logged in to the login page, in every tab at once. */
export function DriverProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);

  useEffect(() => {
    const saved = loadSession();
    if (!saved) {
      window.location.replace('/login/');
      return;
    }
    setSession(saved);

    function changedInAnotherTab(event: StorageEvent) {
      if (event.key !== SESSION_KEY && event.key !== null) {
        return;
      }
      const now = loadSession();
      if (!now) {
        window.location.replace('/login/');
      } else if (now.userId !== saved?.userId) {
        window.location.reload();
      }
    }
    window.addEventListener('storage', changedInAnotherTab);
    return () => window.removeEventListener('storage', changedInAnotherTab);
  }, []);

  return session ? (
    <LoggedIn session={session}>{children}</LoggedIn>
  ) : (
    <p className="shell muted">Loading…</p>
  );
}

/** Lives in the layout, so the location, the socket and the offers go on from page to page. */
function LoggedIn({
  session,
  children,
}: {
  session: Session;
  children: ReactNode;
}) {
  const driverId = session.userId;
  const [notice, setNotice] = useState<Notice | null>(null);
  const [connected, setConnected] = useState(false);
  const [wanted, setWanted] = useState(0);
  const [demoPlace, setDemoPlace] = useState<Place | null>(null);
  const [handoverHints, setHandoverHints] = useState(0);
  const pace = connected ? 'live' : 'alone';

  const say = useCallback((text: string, kind: NoticeKind = 'info') => {
    setNotice({ text, kind, at: Date.now() });
  }, []);
  const hush = useCallback(() => setNotice(null), []);
  const clearNews = useCallback(
    () => setNotice((now) => (now?.kind === 'info' ? null : now)),
    [],
  );
  const wantLocation = useCallback(() => {
    setWanted((n) => n + 1);
    return () => setWanted((n) => n - 1);
  }, []);

  const tellNews = useCallback((text: string) => say(text, 'alert'), [say]);
  const { profile, ride, error, refresh, setStatus, sendLocation } =
    useDriverState(driverId, STATE_MS[pace], tellNews);
  const online = profile?.status === 'ONLINE';
  const working = online || ride !== null;

  const heartbeat = useHeartbeat({
    sending: working,
    onTrip: ride !== null,
    wanted: wanted > 0,
    demoPoint: demoPlace,
    send: sendLocation,
  });

  // The API offers rides to a driver whose location it has.
  const looking = online && !ride && heartbeat.lastSentAt !== null;
  const tellOfferEnd = useCallback(
    (reason: OfferEnd) => say(offerEndWords(reason)),
    [say],
  );
  const offers = useOffers(looking ? OFFERS_MS[pace] : null, tellOfferEnd);
  // The key: an offer that riders joined became a ride, and ends with it.
  const { data: offered, reload: readRouteOffer } = useLoad(
    async () => ({ offer: await api.myRouteOffer() }),
    { key: String(ride?.id) },
  );
  const routeOffer = offered?.offer;
  const joins = useJoinRequests(
    working,
    (ride !== null && takesJoinRequests(ride)) ||
      isOfferOpen(routeOffer, serverClock.now()),
    JOINS_MS[pace],
  );
  const chats = useChats(driverId, ride, CHATS_MS[pace]);

  const soon = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** One change often comes as a few hints together. */
  function refreshSoon() {
    clearTimeout(soon.current);
    soon.current = setTimeout(() => void refresh(), 200);
  }
  function readEverything() {
    void refresh();
    void readRouteOffer();
    void chats.sync();
    if (working) {
      void joins.poll();
    }
    if (looking) {
      void offers.poll();
    }
  }

  useDriverSocket(
    ride?.id ?? null,
    (up) => {
      setConnected(up);
      if (up) {
        readEverything(); // whatever happened while it was away
      }
    },
    {
      'ride:offer': offers.received,
      'ride:offer:withdrawn': (e) => offers.ended(e.offerId, e.reason),
      'ride:updated': refreshSoon,
      'ride:left': refreshSoon,
      'join:updated': () => void joins.poll(),
      'ride:handover': () => {
        setHandoverHints((n) => n + 1);
        say('Riders near you are stuck: their vehicle broke down.', 'alert');
      },
      'chat:message': (message) => {
        chats.received(message);
        if (message.from === 'RIDER' && !chats.isOpen(message)) {
          say(`New message from ${message.sender_first_name}.`);
        }
      },
    },
  );

  // Timers sleep while the phone shows another app: catch up on the way back.
  const catchUp = useRef(readEverything);
  useEffect(() => {
    catchUp.current = readEverything;
  });
  useEffect(() => {
    function shown() {
      if (document.visibilityState === 'visible') {
        catchUp.current();
      }
    }
    document.addEventListener('visibilitychange', shown);
    return () => {
      document.removeEventListener('visibilitychange', shown);
      clearTimeout(soon.current);
    };
  }, []);

  const driver: Driver = {
    session,
    profile,
    ride,
    online,
    error,
    refresh,
    setStatus,
    heartbeat,
    wantLocation,
    demoPlace,
    setDemoPlace,
    offers,
    joins,
    routeOffer,
    readRouteOffer,
    chats,
    handoverHints,
    notice,
    say,
    hush,
    clearNews,
  };
  return <DriverContext value={driver}>{children}</DriverContext>;
}
