import { describe, expect, it } from 'vitest';
import { lastId, mergeMessages, unreadCount } from './chat';
import { ApiError } from './api';
import { dropOff, finishedSeat, seatsEndedSince, withSeat } from './finished';
import {
  balanceWords,
  checkoutStatus,
  entryWords,
  periodStart,
  returnedPayment,
  signedTk,
  wholeTk,
} from './money';
import { heldOffer, minutesWords, rideKind, splitOpenRides } from './offers';
import {
  fitWithin,
  nextPaper,
  paperDetail,
  paperGroups,
  rejectedNews,
} from './papers';
import {
  areaInSentence,
  areaWords,
  distanceWords,
  kmWords,
  typedPoint,
} from './places';
import {
  invitable,
  inviteWords,
  isOfferOpen,
  matchWords,
  requestsToAnswer,
} from './sharing';
import { appealWords, strikeWords } from './strikes';
import { initials } from './rides';
import { joinRequest, offer, passenger, ride } from './testing';
import type {
  Appeal,
  ChatMessage,
  DropOff,
  JoinRequest,
  OpenRide,
  PaperItem,
  Passenger,
  Payment,
  RouteOffer,
  Strike,
} from './types';

describe('dispatch offers', () => {
  it('count down from the seconds left, whatever the phone clock says', () => {
    expect(heldOffer(null, offer(), 1_000_000)?.endsAt).toBe(1_012_000);
  });

  it('never jump back up when the same offer is read again', () => {
    const first = heldOffer(null, offer(), 0);
    const again = heldOffer(first, offer({ expiresInSeconds: 12 }), 800);
    expect(again?.endsAt).toBe(12_000);
  });

  it('are replaced by a new offer and cleared when there is none', () => {
    const first = heldOffer(null, offer(), 0);
    expect(heldOffer(first, offer({ offerId: 72 }), 5_000)?.endsAt).toBe(
      17_000,
    );
    expect(heldOffer(first, null, 5_000)).toBeNull();
    expect(heldOffer(first, offer({ expiresInSeconds: 0 }), 0)).toBeNull();
  });

  it('are told apart from the open list used when dispatch is off', () => {
    const open: OpenRide = {
      rideId: 9,
      vehicleType: 'CAR',
      isShared: false,
      seatsFree: 3,
      fareTk: 100,
      distanceKm: 1,
    };
    expect(splitOpenRides([open])).toEqual({ offer: null, list: [open] });
    expect(splitOpenRides([{ ...open, offer: offer() }])).toEqual({
      offer: offer(),
      list: [],
    });
  });

  it('show the pickup time in whole minutes', () => {
    expect(rideKind({ isShared: false, seatsFree: 0 })).toBe('Solo ride');
    expect(rideKind({ isShared: true, seatsFree: 1 })).toBe(
      'Shared ride · 1 seat left',
    );
    expect([10, 60, 170].map(minutesWords)).toEqual([
      '1 min',
      '1 min',
      '3 min',
    ]);
  });
});

describe('join requests', () => {
  const now = Date.parse('2026-12-23T10:00:05Z');

  it('are the riders waiting for this driver, most urgent first', () => {
    const later = joinRequest({ id: 41, expires_at: '2026-12-23T10:00:15Z' });
    const asked = requestsToAnswer(
      [
        later,
        joinRequest(),
        joinRequest({ id: 42, initiated_by: 'DRIVER' }),
        joinRequest({ id: 43, status: 'ACCEPTED' }),
        joinRequest({ id: 44, driver_id: 9 }),
        joinRequest({ id: 45, expires_at: '2026-12-23T10:00:05Z' }),
      ],
      5,
      now,
    );
    expect(asked.map((r) => r.id)).toEqual([40, 41]);
  });

  it('say what a match costs the driver', () => {
    expect(
      matchWords({
        added_minutes: 6,
        pickup_eta_minutes: 4,
        arrival_eta_minutes: 21,
        co_riders: 1,
        extra_stops: 2,
      }),
    ).toBe('Adds 6 min · pickup in 4 min · 2 more stops');
  });

  it('can go out only to riders who asked for this type of vehicle', () => {
    const open = (rideId: number, vehicleType: string): OpenRide => ({
      rideId,
      vehicleType,
      isShared: false,
      seatsFree: 1,
      fareTk: 1,
      distanceKm: 1,
    });
    const found = invitable(
      [open(1, 'CAR'), open(2, 'BIKE'), { ...open(3, 'CAR'), offer: offer() }],
      ride({ is_shared: true }),
    );
    expect(found.map((r) => r.rideId)).toEqual([1]);
  });
});

describe('invites', () => {
  it('say what the rider did, by name', () => {
    const invite = (status: JoinRequest['status']) =>
      joinRequest({
        initiated_by: 'DRIVER',
        rider_first_name: 'Nusrat',
        status,
      });
    expect(inviteWords(invite('PENDING'))).toBe('Waiting for Nusrat');
    expect(inviteWords(invite('ACCEPTED'))).toBe('Nusrat joined your ride');
    expect(inviteWords(invite('DECLINED'))).toBe('Nusrat said no');
    expect(inviteWords(invite('EXPIRED'))).toBe('Nusrat did not answer');
  });
});

describe('the open route offer', () => {
  it('counts until it ends', () => {
    const now = Date.parse('2026-12-23T10:00:00Z');
    const until = (expiresAt: string): RouteOffer => ({
      id: 12,
      vehicleType: 'CAR',
      toLat: 23.87,
      toLng: 90.4,
      seatsOffered: 2,
      status: 'OPEN',
      expiresAt,
    });
    expect(isOfferOpen(until('2026-12-23T10:30:00Z'), now)).toBe(true);
    expect(isOfferOpen(until('2026-12-23T09:59:00Z'), now)).toBe(false);
    expect(isOfferOpen(null, now)).toBe(false);
    expect(isOfferOpen(undefined, now)).toBe(false);
  });
});

describe('finished seats', () => {
  const answer: DropOff = {
    rideId: 10,
    rideStatus: 'COMPLETED',
    passengerId: 1,
    fareTk: 180,
    droppedAt: '2026-12-23T10:00:00Z',
    jamProtectionTk: 15,
    payment: {
      method: 'CASH',
      fareTk: 180,
      commissionTk: 27,
      paidByBkashTk: 0,
      creditUsedTk: 40,
      feesCollectedTk: 30,
      cashToCollectTk: 170,
      overpaidTk: 0,
    },
  };
  const now = Date.parse('2026-12-23T10:01:00Z');

  it('take the cash to collect from the API, not from the fare', () => {
    expect(
      finishedSeat(passenger({ rider_first_name: 'Nusrat' }), answer),
    ).toMatchObject({ rider: 'Nusrat', cashTk: 170, creditTk: 40, feesTk: 30 });
  });

  const dropped = (over: Partial<Passenger> = {}) =>
    passenger({
      status: 'DROPPED',
      fare_bdt: 180,
      dropped_at: '2026-12-23T10:00:00Z',
      payment: {
        cash_bdt: 170,
        bkash_bdt: 0,
        credit_used_bdt: 40,
        fees_bdt: 30,
      },
      ...over,
    });

  it('ask the ride itself when the answer to a drop-off got lost', async () => {
    const lost = () => Promise.reject(new ApiError(0, 'NETWORK', 'No answer'));
    const ridesWith = (seat: Passenger) => () =>
      Promise.resolve({ items: [ride({ passengers: [seat] })], total: 1 });

    const seat = await dropOff(
      { dropoff: lost, myRides: ridesWith(dropped()) },
      10,
      passenger(),
    );
    // The same card as with the answer; only the jam protection is not on the ride.
    expect(seat).toEqual({ ...finishedSeat(passenger(), answer), jamTk: 0 });

    await expect(
      dropOff(
        {
          dropoff: lost,
          myRides: ridesWith(passenger({ status: 'PICKED_UP' })),
        },
        10,
        passenger(),
      ),
    ).rejects.toThrow('No answer');
  });

  it('are the riders on board at a breakdown, not one who paid and left before it', () => {
    const shared = ride({
      passengers: [
        dropped({ id: 1, dropped_at: '2026-12-23T09:40:00Z' }),
        dropped({ id: 2, dropped_at: '2026-12-23T10:00:00Z' }),
        passenger({ id: 3, status: 'CANCELLED' }),
      ],
    });
    const seats = seatsEndedSince(shared, '2026-12-23T09:50:00Z');
    expect(seats.map((s) => s.passengerId)).toEqual([2]);
  });

  it('are kept once each, and not for ever', () => {
    const seat = finishedSeat(passenger(), answer);
    const old = { ...seat, passengerId: 2, droppedAt: '2026-12-22T10:00:00Z' };
    const seats = withSeat([seat, old], { ...seat, changeTk: 10 }, now);
    expect(seats).toEqual([{ ...seat, changeTk: 10 }]);
  });
});

describe('ride chat', () => {
  const message = (id: number, from: 'RIDER' | 'DRIVER'): ChatMessage => ({
    id,
    ride_id: 10,
    rider_id: 3,
    from,
    sender_first_name: 'Nusrat',
    text: 'hi',
    masked: false,
    sent_at: '2026-12-23T10:00:00Z',
  });
  const [one, two, three] = [
    message(1, 'RIDER'),
    message(2, 'DRIVER'),
    message(3, 'RIDER'),
  ];

  it('merges the socket and the API: in order, each message once', () => {
    const merged = mergeMessages([one, three], [two, three]);
    expect(merged.map((m) => m.id)).toEqual([1, 2, 3]);
    expect(lastId(merged)).toBe(3);
  });

  it('keeps the same list when nothing is new', () => {
    const known = [one, two];
    expect(mergeMessages(known, [two])).toBe(known);
  });

  it("counts the rider's messages the driver has not seen", () => {
    expect(unreadCount([one, two, three], 0)).toBe(2);
    expect(unreadCount([one, two, three], 1)).toBe(1);
  });
});

describe('places', () => {
  it('names the area of a rough drop-off, or nothing far from Dhaka', () => {
    expect(areaWords({ lat: 23.79, lng: 90.4 })).toBe('Near Banani');
    expect(areaWords({ lat: 22.36, lng: 91.78 })).toBeNull();
    expect(areaInSentence({ lat: 23.79, lng: 90.4 })).toBe('near Banani');
    expect(areaInSentence({ lat: 22.36, lng: 91.78 })).toBeNull();
  });

  it('reads a typed location', () => {
    expect(typedPoint('23.78', ' 90.41 ')).toEqual({ lat: 23.78, lng: 90.41 });
    expect(typedPoint('', '90')).toBeNull();
    expect(typedPoint('91', '90')).toBeNull();
    expect(typedPoint('abc', '90')).toBeNull();
  });

  it('shows metres, then kilometres', () => {
    expect([250.4, 3160].map(distanceWords)).toEqual(['250 m', '3.2 km']);
    expect([0, 0.181, 9.481].map(kmWords)).toEqual(['0 m', '181 m', '9.5 km']);
  });
});

describe('papers', () => {
  const paper = (over: Partial<PaperItem> = {}): PaperItem => ({
    type: 'TAX_TOKEN',
    vehicle_id: 1,
    status: 'APPROVED',
    document_id: 5,
    review_note: null,
    ...over,
  });
  const document = {
    id: 5,
    file_name: 'tax.jpg',
    content_type: 'image/jpeg',
    uploaded_at: '2026-12-10T06:00:00Z',
    reviewed_at: '2026-12-12T06:00:00Z',
  };

  it('say when each was sent or checked', () => {
    expect(paperDetail(paper(), [document])).toBe('Checked 12 Dec');
    expect(paperDetail(paper({ status: 'REJECTED' }), [document])).toBe(
      'Checked 12 Dec',
    );
    expect(
      paperDetail(paper({ status: 'PENDING' }), [
        { ...document, reviewed_at: null },
      ]),
    ).toBe('Sent 10 Dec');
  });

  it('say so when one was not sent, and nothing when the file is not listed', () => {
    const missing = paper({ status: 'MISSING', document_id: null });
    expect(paperDetail(missing, [document])).toBe('Not sent yet');
    expect(paperDetail(paper(), [])).toBeNull();
  });

  it('ask first for a rejected one, then for a missing one', () => {
    const missing = paper({ status: 'MISSING', type: 'NATIONAL_ID' });
    const rejected = paper({ status: 'REJECTED' });
    expect(nextPaper([paper(), missing, rejected])).toBe(rejected);
    expect(nextPaper([paper(), missing])).toBe(missing);
    expect(nextPaper([paper(), paper({ status: 'PENDING' })])).toBeNull();
  });

  it('tell why one was rejected, or how many were', () => {
    const rejected = paper({ status: 'REJECTED', review_note: 'Blurry' });
    expect(rejectedNews([paper()])).toBeNull();
    expect(rejectedNews([paper(), rejected])).toEqual({
      title: 'Tax token rejected',
      text: 'Blurry',
    });
    expect(rejectedNews([paper({ status: 'REJECTED' })])?.text).toBe(
      'Send a clear new photo.',
    );
    expect(rejectedNews([rejected, rejected])?.title).toBe(
      '2 documents rejected',
    );
  });

  it("puts the driver's papers first, then each vehicle's under its plate", () => {
    const item = (vehicle_id: number | null) => ({
      type: 'TAX_TOKEN' as const,
      vehicle_id,
      status: 'MISSING' as const,
      document_id: null,
      review_note: null,
    });
    const groups = paperGroups(
      [item(null), item(1), item(8)],
      [{ id: 1, type: 'CAR', regNo: 'DHAKA METRO-GA 11-2345', seats: 3 }],
    );
    expect(groups.map((g) => g.title)).toEqual([
      'Your papers',
      'DHAKA METRO-GA 11-2345',
      'Vehicle 8',
    ]);
  });

  it('shrinks a big photo and never enlarges a small one', () => {
    expect(fitWithin(4000, 3000, 1600)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(800, 600, 1600)).toEqual({ width: 800, height: 600 });
  });
});

describe('the home page', () => {
  it('shows whole taka, short enough for a small box', () => {
    expect([0, 1240.4, 25999.5, -30].map(wholeTk)).toEqual([
      'Tk 0',
      'Tk 1,240',
      'Tk 26,000',
      '−Tk 30',
    ]);
  });

  it('says who owes whom', () => {
    expect(balanceWords(-120)).toEqual({ label: 'You owe', amountTk: 120 });
    expect(balanceWords(80)).toEqual({ label: 'We owe you', amountTk: 80 });
    expect(balanceWords(0)).toEqual({ label: 'You owe', amountTk: 0 });
  });

  it('makes initials from any name', () => {
    expect(
      ['Karim Hossain', ' karim ', 'Md. Abdul Karim', ''].map(initials),
    ).toEqual(['KH', 'K', 'MK', '']);
  });
});

describe('earnings', () => {
  // 01:30 on 24 Dec in Dhaka, still 23 Dec in UTC.
  const now = Date.parse('2026-12-23T19:30:00Z');

  it('count whole days in Dhaka', () => {
    expect(periodStart('today', now)).toEqual({
      from: '2026-12-23T18:00:00.000Z',
    });
    expect(periodStart('week', now)).toEqual({
      from: '2026-12-17T18:00:00.000Z',
    });
    expect(periodStart('all', now)).toEqual({});
  });

  it('name every entry and show its sign', () => {
    const entry = (kind: string) => ({
      id: 1,
      kind,
      account: 'DRIVER_DUES',
      amountTk: 1,
      createdAt: '',
    });
    expect(entryWords(entry('DUES_PAID'))).toBe('You paid Bhorsha');
    expect(entryWords(entry('NEW_KIND'))).toBe('new kind');
    expect([30, -12.5].map(signedTk)).toEqual(['+Tk 30.00', '−Tk 12.50']);
  });
});

describe('strikes', () => {
  const strike = (more: Partial<Strike> = {}): Strike => ({
    id: 4,
    reason: 'Asked for more than the fare',
    status: 'ACTIVE',
    issued_at: '2026-12-01T10:00:00Z',
    expires_at: '2027-03-01T10:00:00Z',
    appeal: null,
    ...more,
  });
  const appeal = (more: Partial<Appeal> = {}): Appeal => ({
    id: 2,
    status: 'PENDING',
    statement: 'The app showed that fare.',
    decision_reason: null,
    created_at: '2026-12-02T10:00:00Z',
    ...more,
  });

  it('say whether they still count', () => {
    const inDecember = Date.parse('2026-12-24T00:00:00Z');
    const nextApril = Date.parse('2027-04-01T00:00:00Z');
    expect(strikeWords(strike(), inDecember)).toMatch(/^Counts until 1 Mar/);
    expect(strikeWords(strike(), nextApril)).toBe('No longer counts.');
    for (const status of ['REVOKED', 'OVERTURNED'] as const) {
      expect(strikeWords(strike({ status }), inDecember)).toBe('Taken back.');
    }
  });

  it('tell what came of an appeal, and why', () => {
    expect(appealWords(appeal())).toMatch(/^You appealed on 2 Dec/);
    const decision_reason = 'The receipt shows the fare';
    expect(appealWords(appeal({ status: 'ACCEPTED', decision_reason }))).toBe(
      'Your appeal was accepted: The receipt shows the fare',
    );
    expect(appealWords(appeal({ status: 'REJECTED' }))).toBe(
      'Your appeal was turned down.',
    );
  });
});

describe('back from the checkout', () => {
  const payment = (id: number, providerRef: string): Payment => ({
    id,
    purpose: 'DRIVER_DUES',
    status: 'PENDING',
    amountTk: 520,
    checkoutUrl: null,
    providerRef,
    failureReason: null,
    expiresAt: '',
    createdAt: '',
  });

  it("finds the payment by the provider's id", () => {
    const payments = [payment(8, 'FAKE-b'), payment(7, 'FAKE-a')];
    expect(returnedPayment(payments, 'FAKE-a')?.id).toBe(7);
    expect(returnedPayment(payments, 'FAKE-x')).toBeNull();
    expect(returnedPayment(payments, null)).toBeNull();
  });

  it('passes on only a status the API knows', () => {
    expect(checkoutStatus('cancel')).toBe('cancel');
    expect(checkoutStatus('paid')).toBeUndefined();
    expect(checkoutStatus(null)).toBeUndefined();
  });
});
