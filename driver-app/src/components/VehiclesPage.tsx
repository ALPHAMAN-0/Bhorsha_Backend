'use client';

import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { useAction } from '@/hooks/useAction';
import { useLoad } from '@/hooks/useLoad';
import { api } from '@/lib/client';
import { seatWords, vehicleWords } from '@/lib/rides';
import type { Vehicle, VehicleType } from '@/lib/types';
import { ConfirmButton, ErrorText, SubPage } from './ui';

const TYPES: VehicleType[] = ['CAR', 'CNG', 'BIKE'];
const PLATE_EXAMPLE = 'DHAKA METRO-GA 11-2345';

export function VehiclesPage() {
  const { data: vehicles, error, reload } = useLoad(api.vehicles);

  return (
    <SubPage title="Your vehicles">
      <ErrorText>{error}</ErrorText>
      {vehicles?.length === 0 && (
        <p>You have no vehicle yet. Add the one you drive.</p>
      )}
      {vehicles && vehicles.length > 0 && (
        <ul className="list">
          {vehicles.map((vehicle) => (
            <VehicleItem
              key={vehicle.id}
              vehicle={vehicle}
              onChanged={reload}
            />
          ))}
        </ul>
      )}
      {vehicles && <AddVehicle onAdded={reload} />}
    </SubPage>
  );
}

function VehicleItem({
  vehicle,
  onChanged,
}: {
  vehicle: Vehicle;
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const { busy, error, run } = useAction();

  function change(regNo: string) {
    void run(async () => {
      await api.changePlate(vehicle.id, regNo);
      await onChanged();
      setEditing(false);
    });
  }

  function remove() {
    void run(async () => {
      await api.removeVehicle(vehicle.id);
      await onChanged();
    });
  }

  return (
    <li>
      <div className="row">
        <strong>{vehicle.regNo}</strong>
        <span className="muted">
          {vehicleWords(vehicle.type)} · {seatWords(vehicle.seats)}
        </span>
      </div>
      {editing ? (
        <PlateForm
          initial={vehicle.regNo}
          submit="Save"
          busy={busy}
          onSubmit={change}
          onCancel={() => setEditing(false)}
        />
      ) : (
        <div className="buttons">
          <ConfirmButton
            question={`Remove ${vehicle.regNo}?`}
            yes="Yes, remove"
            no="No, keep"
            disabled={busy}
            onConfirm={remove}
          >
            Remove
          </ConfirmButton>
          <button
            type="button"
            className="secondary"
            onClick={() => setEditing(true)}
          >
            Change plate
          </button>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </li>
  );
}

function AddVehicle({ onAdded }: { onAdded: () => Promise<void> }) {
  const [type, setType] = useState<VehicleType>('CAR');
  const [added, setAdded] = useState(0);
  const { busy, error, run } = useAction();

  function add(regNo: string) {
    void run(async () => {
      await api.addVehicle(type, regNo);
      await onAdded();
      setAdded((n) => n + 1); // a new, empty form
    });
  }

  return (
    <section className="card">
      <h2>Add a vehicle</h2>
      <label>
        Type
        <select
          value={type}
          onChange={(e) => setType(e.target.value as VehicleType)}
        >
          {TYPES.map((value) => (
            <option key={value} value={value}>
              {vehicleWords(value)}
            </option>
          ))}
        </select>
      </label>
      <PlateForm key={added} submit="Add vehicle" busy={busy} onSubmit={add} />
      <ErrorText>{error}</ErrorText>
      {added > 0 && (
        <p role="status">
          Added. Now <Link href="/papers/">send its papers</Link>.
        </p>
      )}
    </section>
  );
}

function PlateForm({
  initial = '',
  submit,
  busy,
  onSubmit,
  onCancel,
}: {
  initial?: string;
  submit: string;
  busy: boolean;
  onSubmit: (regNo: string) => void;
  onCancel?: () => void;
}) {
  const [regNo, setRegNo] = useState(initial);

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit(regNo.trim());
  }

  return (
    <form className="stack" onSubmit={send}>
      <label>
        Number plate, in English
        <input
          required
          autoCapitalize="characters"
          placeholder={PLATE_EXAMPLE}
          value={regNo}
          onChange={(e) => setRegNo(e.target.value.toUpperCase())}
        />
      </label>
      <div className="buttons">
        {onCancel && (
          <button type="button" className="secondary" onClick={onCancel}>
            Go back
          </button>
        )}
        <button type="submit" disabled={busy}>
          {submit}
        </button>
      </div>
    </form>
  );
}
